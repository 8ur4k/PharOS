// The temperatures of the computer: a map that shows every part in its place, green while it is cold and red when it is hot,
// and below it the same parts as a list. On Macs with a T2 chip they come from system/fans/pharos-fans.c, which also lets
// every part be kept colder than usual, never warmer; elsewhere from the sensors of the kernel. Only what a computer
// really tells is shown, and the map only where models.js knows the inside of it.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';

import {DOOR, automaticSwitch, hasFans} from './fans.js';
import {listen} from './link.js';
import {wrap} from './livemenu.js';
import {facesOf} from './models.js';

Gio._promisify(Gio.File.prototype, 'load_contents_async');

const NAMES = {
    processor: () => _('Processor'), graphics: () => _('Graphics'), heatsink: () => _('Heat Sink'), top: () => _('Case Above the Keyboard'),
    bottom: () => _('Underside'), palm: () => _('Palm Rest'), battery: () => _('Battery'), memory: () => _('Memory'), storage: () => _('Storage'),
    board: () => _('Logic Board'), power: () => _('Voltage Regulators'), thunderbolt: () => _('Thunderbolt Ports'), wireless: () => _('Wi-Fi'), speakers: () => _('Speakers'),
};
const FACES = {top: () => _('Upper Side'), bottom: () => _('Underside'), front: () => _('Front')};
const TRACKPAD = 'Ts2S';
const COLDEST = 20, COLD = 25;      // that may be chosen, that is quite green
const TALL = 190;                   // of a face of the map; WIDE: of all of them together
const WIDE = 500;
const SENSORS = '/sys/class/hwmon', MODEL = '/sys/class/dmi/id/product_name';
// what the kernel calls the sensor of a part, up to where it is usually warm, and how many degrees further it is too hot
const CHIPS = [
    [/^(coretemp|k10temp|cpu_thermal)$/, 'processor', 75, 25], [/^(amdgpu|radeon|nouveau)$/, 'graphics', 75, 25],
    [/^(nvme|drivetemp)$/, 'storage', 60, 20], [/^(spd5118|jc42)$/, 'memory', 60, 25],
    [/^(iwlwifi|mt79|ath1)/, 'wireless', 65, 25], [/^(BAT|macsmc_battery)/, 'battery', 40, 10],
];
const {CENTER} = Clutter.ActorAlign;
const {VERTICAL} = Clutter.Orientation;
const degrees = value => `${value}°`;

const read = path => {
    try {
        return new TextDecoder().decode(GLib.file_get_contents(path)[1]).trim();
    } catch {
        return '';      // a sensor may be asleep, and not every computer tells its model
    }
};

// the sensors of the kernel: [file, part, usual, way]
function sensors() {
    const found = [];
    try {
        const all = Gio.File.new_for_path(SENSORS).enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
        for (const info of all) {
            const folder = `${SENSORS}/${info.get_name()}`, name = read(`${folder}/name`), chip = CHIPS.find(([is]) => is.test(name));
            if (chip && Number(read(`${folder}/temp1_input`)) > 0)
                found.push([Gio.File.new_for_path(`${folder}/temp1_input`), ...chip.slice(1)]);
        }
    } catch {
        // a computer without any
    }
    return found;
}

let known;
export const hasHeat = () => hasFans() || (known ??= sensors().length > 0);

// asks the sensors of the kernel once a second as long as "actor" lives
function watch(actor, tell) {
    const stop = new Gio.Cancellable(), all = sensors();
    let timer = 0;
    const look = async () => {
        const parts = new Map();
        await Promise.all(all.map(async ([file, id, most, way]) => {
            try {
                const [text] = await file.load_contents_async(stop), now = Math.round(Number(new TextDecoder().decode(text)) / 1000);
                if (now > 0)
                    parts.set(id, [Math.max(now, parts.get(id)?.[0] ?? 0), most, most, way]);
            } catch {
                // asleep, or the page is closed
            }
        }));
        if (stop.is_cancelled())
            return;
        parts.forEach((values, id) => tell(id, ...values));
        timer = GLib.timeout_add_seconds_once(GLib.PRIORITY_DEFAULT, 1, look);
    };
    look();
    actor.connect('destroy', () => {
        stop.cancel();
        if (timer)
            GLib.source_remove(timer);
    });
}

// green, yellow, red; yellow is about where a part is usually warm
function colour(now, {most, way}) {
    const heat = Math.min(1, Math.max(0, (now - COLD) / (most + way - COLD)));
    return [40 + 200 * Math.min(1, 2 * heat), 45 + 150 * Math.min(1, 2 - 2 * heat), 60].map(Math.round).join(',');
}

// parts: what is known of each, by its id. Returns the picture and what paints it anew.
function heatMap(faces, parts) {
    const all = new St.BoxLayout({orientation: VERTICAL, style_class: 'pharos-heat'}), row = new St.BoxLayout({style_class: 'pharos-heat-faces', x_align: CENTER});
    const words = wrap(new St.Label({style_class: 'pharos-heat-words', x_expand: true})), spots = [];
    const size = ([x1, y1, x2, y2]) => [x2 - x1, y2 - y1];
    const wide = faces.reduce((sum, {frame}) => sum + size(frame)[0] / size(frame)[1], 0);
    const tall = Math.min(TALL, WIDE / wide), scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    let over = null;
    // what a place has to say now, or nothing
    const state = names => {
        for (const [id, part] of parts) {
            if (names === id)
                return {id, part, now: part.now};
            const values = names.split(' ').map(name => part.sensors[name]).filter(value => value);
            if (values.length)
                return {id, part, now: Math.max(...values)};
        }
        return null;
    };
    const tell = () => {
        const at = over && state(over.names);
        words.text = at
            ? `${over.names === TRACKPAD ? _('Trackpad') : NAMES[at.id]()}  ·  ${degrees(at.now)}  ·  ${_('Expected: up to %s').format(degrees(at.part.goal))}`
            : _('Point at a part to see what it is and how warm it is.');
    };
    for (const {face, frame, plain, parts: places} of faces) {
        const [width, height] = size(frame), k = tall / height;
        const picture = new St.Widget({layout_manager: new Clutter.FixedLayout(), style_class: 'pharos-heat-face', x_align: CENTER, width: width * k * scale, height: tall * scale});
        const put = ([x1, y1, x2, y2], style_class, round) => {
            const spot = new St.Widget({style_class, width: (x2 - x1) * k * scale, height: (y2 - y1) * k * scale});
            spot.set_position((x1 - frame[0]) * k * scale, (y1 - frame[1]) * k * scale);
            spot.radius = Math.min(round, (x2 - x1) * k / 2, (y2 - y1) * k / 2);
            spot.style = `border-radius: ${spot.radius}px;`;
            picture.add_child(spot);
            return spot;
        };
        const place = ([names, ...corners], style_class, round) => {
            const spot = put(corners, style_class, round);
            Object.assign(spot, {names, reactive: true, track_hover: true, visible: false});
            spot.connect('notify::hover', () => {
                if (spot.hover)
                    over = spot;
                else if (over === spot)
                    over = null;
                tell();
            });
            spots.push(spot);
        };
        // the case itself lies below everything
        const whole = ([, ...corners]) => corners.every((corner, n) => corner === frame[n]);
        places.filter(whole).forEach(part => place(part, 'pharos-heat-whole', 10));
        plain.forEach(([x1, y1, x2, y2, round]) => put([x1, y1, x2, y2], 'pharos-heat-plain', round));
        places.filter(part => !whole(part)).forEach(part => place(part, 'pharos-heat-spot', 3));
        const side = new St.BoxLayout({orientation: VERTICAL});
        side.add_child(picture);
        side.add_child(new St.Label({text: FACES[face](), style_class: 'pharos-pill-state', x_align: CENTER}));
        row.add_child(side);
    }
    all.add_child(row);
    all.add_child(words);
    tell();
    return [all, () => {
        for (const spot of spots) {
            const at = state(spot.names);
            spot.visible = !!at;
            const paint = at && colour(at.now, at.part);
            if (paint && paint !== spot.paint) {
                spot.paint = paint;
                spot.style = `border-radius: ${spot.radius}px; background-color: rgb(${paint});`;
            }
        }
        tell();
    }];
}

// the map and all parts; where our program steers the fans, with the temperature each is kept at
export function heatPage(menu) {
    const steered = hasFans(), end = new St.BoxLayout({style_class: 'pharos-fan-top'}), parts = new Map();
    const list = new St.BoxLayout({orientation: VERTICAL, style_class: 'pharos-heat-list', x_expand: true});
    menu.box.add_style_class_name('pharos-heat-page');
    menu.heading(_('Temperatures'), end);
    const faces = facesOf(read(MODEL));
    let paint = () => {};
    const put = actor => {
        const item = new PopupMenu.PopupBaseMenuItem({activate: false, hover: false, can_focus: false, style_class: 'pharos-mixer-app'});
        item.add_child(actor);
        menu.addMenuItem(item);
    };
    if (faces) {
        const [picture, again] = heatMap(faces, parts);
        paint = again;
        picture.x_expand = true;
        put(picture);
    } else {
        menu.note(_('The model of this computer is not known, so there is no heat map.'), true);
    }
    if (steered)
        menu.note(_('The fans turn faster when a part gets warmer than the temperature set here. It can be colder than usual, not warmer.'), true);
    put(list);

    let automatic = true, say, sway;
    const show = part => {
        part.goal = automatic ? part.most : Math.round(part.slider.value * (part.most - COLDEST)) + COLDEST;
        part.label.text = degrees(part.now);
        part.label[part.now > part.goal ? 'add_style_class_name' : 'remove_style_class_name']('pharos-fan-low');
        if (part.slider) {
            part.words.text = degrees(part.goal);
            part.slider.set({reactive: !automatic, can_focus: !automatic, opacity: automatic ? 150 : 255});
        }
    };
    const set = part => {
        if (part.slider) {
            part.quiet = true;
            part.slider.value = ((automatic ? part.most : part.target) - COLDEST) / (part.most - COLDEST);
            part.quiet = false;
        }
        show(part);
    };
    const add = id => {
        const body = new St.BoxLayout({orientation: VERTICAL, x_expand: true}), top = new St.BoxLayout({style_class: 'pharos-mixer-line'});
        const part = {body, label: new St.Label({style_class: 'pharos-heat-value', y_align: CENTER})};
        top.add_child(wrap(new St.Label({text: NAMES[id](), style_class: 'pharos-mixer-name', x_expand: true})));
        top.add_child(part.label);
        body.add_child(top);
        if (steered) {
            const line = new St.BoxLayout({style_class: 'pharos-mixer-line'});
            part.slider = new Slider(1);
            part.words = new St.Label({style_class: 'pharos-mixer-percent', y_align: CENTER});
            part.slider.set({x_expand: true, accessible_name: NAMES[id]()});
            part.slider.connect('notify::value', () => {
                if (part.quiet)
                    return;
                show(part);
                if (part.goal !== part.target)
                    say(`target ${id} ${part.target = part.goal}`);
            });
            line.add_child(part.slider);
            line.add_child(part.words);
            body.add_child(line);
        }
        parts.set(id, part);
        // two beside each other, always in the same order
        list.get_children().forEach(row => row.remove_all_children());
        list.destroy_all_children();
        const bodies = Object.keys(NAMES).filter(name => parts.has(name)).map(name => parts.get(name).body);
        while (bodies.length) {
            const row = new St.BoxLayout({style_class: 'pharos-heat-row'});
            row.layout_manager.homogeneous = true;
            row.add_child(bodies.shift());
            row.add_child(bodies.shift() ?? new St.Widget());
            list.add_child(row);
        }
        return part;
    };
    const heard = (id, now, target, most, way, ...named) => {
        const fresh = !parts.has(id), part = parts.get(id) ?? add(id);
        Object.assign(part, {now: Number(now), most: Number(most), way: Number(way)});
        part.sensors = Object.fromEntries(named.map(word => word.split('=')).map(([name, value]) => [name, Number(value)]));
        if (fresh) {
            part.target = Number(target);
            set(part);
        } else {
            show(part);
        }
        paint();
    };
    if (!steered) {
        watch(end, heard);
        return;
    }
    const turn = on => {
        automatic = on;
        sway(on);
        parts.forEach(set);
        paint();
    };
    say = listen(DOOR, end, {targets: on => turn(on === '1'), part: heard});
    sway = automaticSwitch(end, on => {
        turn(on);
        say(`targets ${on ? 'auto' : 'own'}`);
    });
}
