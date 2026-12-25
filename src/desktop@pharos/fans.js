// The fans and temperatures in the control centre, on Macs where system/fans/pharos-fans.c steers the fans. Automatic
// follows the heat; with it off the speed is chosen by hand, and a red line keeps telling, second by second, what the
// heat asks for. Behind the temperatures is a page that lets every part be kept colder than usual, never warmer.
import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';

import {listen, reachable} from './link.js';
import {wrap} from './livemenu.js';

const DOOR = '/run/pharos-fans/socket';
const {CENTER} = Clutter.ActorAlign;

export const hasFans = () => reachable(DOOR);

// the switch "Automatic" with its name; it answers only once the program has spoken
function automaticSwitch(line, turned) {
    const sway = new PopupMenu.Switch(true), button = new St.Button({child: sway, can_focus: true, reactive: false, accessible_name: _('Automatic'), y_align: CENTER});
    sway.reactive = false;       // else it turns by itself and the button never hears of it
    button.connect('clicked', () => turned(!sway.state));
    line.add_child(new St.Label({text: _('Automatic'), style_class: 'pharos-pill-state', y_align: CENTER}));
    line.add_child(button);
    return on => {
        sway.state = on;
        button.reactive = true;
    };
}

// a slider with a red line, and red all the way up to it while the handle is below
const FanSlider = GObject.registerClass(class PharosFanSlider extends Slider {
    // -1: no line
    need(value) {
        if (this._needed === value)
            return;
        this._needed = value;
        this.queue_repaint();
    }

    vfunc_repaint() {
        super.vfunc_repaint();
        if (!(this._needed >= 0))
            return;
        const cr = this.get_context(), [width, height] = this.get_surface_size(), radius = this._handleRadius;
        const rtl = this.get_text_direction() === Clutter.TextDirection.RTL;
        const place = value => {
            const x = radius + (width - 2 * radius) * value;
            return rtl ? width - x : x;
        };
        const line = place(this._needed), edge = place(this.value) + (rtl ? -radius : radius);
        cr.setSourceColor(this.get_theme_node().get_color('-pharos-needed-color'));
        if (rtl ? line < edge : line > edge)
            cr.rectangle(Math.min(line, edge), (height - this._barLevelHeight) / 2, Math.abs(line - edge), this._barLevelHeight);
        cr.rectangle(line - 1.5, height / 2 - radius, 3, 2 * radius);
        cr.fill();
        cr.$dispose();
    }
});

// sign: a picture of a fan
export function fanCard(sign) {
    const card = new St.BoxLayout({style_class: 'pharos-card', orientation: Clutter.Orientation.VERTICAL, x_expand: true});
    const top = new St.BoxLayout({style_class: 'pharos-fan-top'}), line = new St.BoxLayout({style_class: 'pharos-level-line'});
    const title = wrap(new St.Label({text: _('Fan Speed'), style_class: 'pharos-pill-name', x_expand: true, y_align: CENTER}));
    const slider = new FanSlider(0), percent = new St.Label({style_class: 'pharos-fan-percent', y_align: CENTER});
    slider.accessible_name = _('Fan Speed');
    top.add_child(title);
    sign.set({style_class: 'popup-menu-icon', y_align: CENTER});
    for (const part of [sign, slider, percent])
        line.add_child(part);
    card.add_child(top);
    card.add_child(line);

    let automatic = null, needed = 0, quiet = false, waiting = false, said = -1;

    const show = () => {
        const speed = Math.round(slider.value * 100), low = !automatic && speed < needed;
        slider.need(automatic ? -1 : needed / 100);
        percent.text = _('%d%%').format(speed);
        percent[low ? 'add_style_class_name' : 'remove_style_class_name']('pharos-fan-low');
    };
    const turn = on => {
        automatic = on;
        sway(on);
        slider.set({reactive: !on, can_focus: !on, opacity: on ? 150 : 255});
    };
    const say = listen(DOOR, card, {
        fan(first, now, need) {
            const on = first === '1';
            needed = Number(need);
            // what was said before the switch was turned is older than the switch
            waiting &&= on !== automatic;
            if (!waiting) {
                // by hand, the slider is ahead of what comes back
                if (on || automatic === null) {
                    quiet = true;
                    slider.value = now / 100;
                    quiet = false;
                }
                if (automatic !== on)
                    turn(on);
            }
            show();
        },
    }, () => card.hide());
    const sway = automaticSwitch(top, on => {
        waiting = true;
        turn(on);
        said = Math.round(slider.value * 100);
        say(on ? 'speed auto' : `speed ${said}`);
        show();
    });
    slider.set({reactive: false, can_focus: false});
    slider.connect('notify::value', () => {
        const speed = Math.round(slider.value * 100);
        if (quiet || speed === said)
            return;
        said = speed;
        say(`speed ${speed}`);
        show();
    });
    return card;
}

const NAMES = {
    processor: () => _('Processor'), graphics: () => _('Graphics'), heatsink: () => _('Heat Sink'), top: () => _('Case Above the Keyboard'),
    bottom: () => _('Underside'), palm: () => _('Palm Rest'), battery: () => _('Battery'), memory: () => _('Memory'), storage: () => _('Storage'),
    board: () => _('Logic Board'), power: () => _('Voltage Regulators'), thunderbolt: () => _('Thunderbolt Ports'), wireless: () => _('Wi-Fi'), speakers: () => _('Speakers'),
};
const SHOWN = ['processor', 'graphics', 'heatsink', 'top'];
const COLDEST = 20;
const degrees = value => `${value}°`;
const warm = (label, now, target) => {
    label.text = degrees(now);
    label[now > target ? 'add_style_class_name' : 'remove_style_class_name']('pharos-fan-low');
};

// the four that matter most; pressing it opens the page with all of them
export function heatCard(open) {
    const line = new St.BoxLayout({x_expand: true, style_class: 'pharos-heat'}), cells = {};
    const card = new St.Button({child: line, style_class: 'pharos-card', x_expand: true, can_focus: true, accessible_name: _('Temperatures')});
    for (const id of SHOWN) {
        const cell = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: true, visible: false});
        const label = new St.Label({style_class: 'pharos-heat-now', x_align: CENTER});
        cell.add_child(label);
        cell.add_child(new St.Label({text: id === 'top' ? _('Case') : NAMES[id](), style_class: 'pharos-pill-state', x_align: CENTER}));
        line.add_child(cell);
        cells[id] = {cell, label};
    }
    card.connect('clicked', open);
    listen(DOOR, card, {
        part(id, now) {
            if (!cells[id])
                return;
            cells[id].label.text = degrees(now);
            cells[id].cell.show();
        },
    }, () => card.hide());
    return card;
}

// all parts with the temperature each is kept at
export function heatPage(menu) {
    const end = new St.BoxLayout({style_class: 'pharos-fan-top'}), list = new PopupMenu.PopupMenuSection(), rows = new Map();
    menu.heading(_('Temperatures'), end);
    menu.note(_('The fans turn faster when a part gets warmer than the temperature set here. It can be colder than usual, not warmer.'), true);
    menu.addMenuItem(list);
    let automatic = true;
    const show = row => {
        const target = automatic ? row.most : Math.round(row.slider.value * (row.most - COLDEST)) + COLDEST;
        warm(row.label, row.now, target);
        row.goal.text = degrees(target);
        row.slider.set({reactive: !automatic, can_focus: !automatic, opacity: automatic ? 150 : 255});
        return target;
    };
    const put = (row, target) => {
        row.quiet = true;
        row.slider.value = (target - COLDEST) / (row.most - COLDEST);
        row.quiet = false;
        show(row);
    };
    const add = (id, most) => {
        const item = new PopupMenu.PopupBaseMenuItem({activate: false, hover: false, can_focus: false, style_class: 'pharos-mixer-app'});
        const body = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: true}), top = new St.BoxLayout(), line = new St.BoxLayout({style_class: 'pharos-mixer-line'});
        const row = {
            most, target: most, slider: new Slider(1), label: new St.Label({style_class: 'pharos-heat-value', y_align: CENTER}),
            goal: new St.Label({style_class: 'pharos-mixer-percent', y_align: CENTER}),
        };
        row.slider.set({x_expand: true, accessible_name: NAMES[id]()});
        row.slider.connect('notify::value', () => {
            if (row.quiet)
                return;
            const target = show(row);
            if (target !== row.target)
                say(`target ${id} ${row.target = target}`);
        });
        top.add_child(new St.Label({text: NAMES[id](), style_class: 'pharos-mixer-name', x_expand: true}));
        top.add_child(row.label);
        line.add_child(row.slider);
        line.add_child(row.goal);
        body.add_child(top);
        body.add_child(line);
        item.add_child(body);
        const order = Object.keys(NAMES);
        list.addMenuItem(item, [...rows.keys()].filter(other => order.indexOf(other) < order.indexOf(id)).length);
        rows.set(id, row);
        return row;
    };
    const turn = on => {
        automatic = on;
        sway(on);
        rows.forEach(row => put(row, on ? row.most : row.target));
    };
    const say = listen(DOOR, end, {
        targets: on => turn(on === '1'),
        part(id, now, target, most) {
            const fresh = !rows.has(id), row = rows.get(id) ?? add(id, Number(most));
            row.now = Number(now);
            if (fresh) {
                row.target = Number(target);
                put(row, automatic ? row.most : row.target);
            }
            show(row);
        },
    });
    const sway = automaticSwitch(end, on => {
        turn(on);
        say(`targets ${on ? 'auto' : 'own'}`);
    });
}
