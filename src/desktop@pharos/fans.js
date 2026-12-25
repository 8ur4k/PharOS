// The fans in the control centre, on Macs where system/fans/pharos-fans.c steers them. Automatic follows the heat; with
// it off the speed is chosen by hand, and a red line keeps telling, second by second, what the heat asks for.
import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';

import {listen, reachable} from './link.js';
import {wrap} from './livemenu.js';

export const DOOR = '/run/pharos-fans/socket';
const {CENTER} = Clutter.ActorAlign;

export const hasFans = () => reachable(DOOR);

// the switch "Automatic" with its name; it answers only once the program has spoken
export function automaticSwitch(line, turned) {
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
