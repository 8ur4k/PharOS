// The temperatures of the computer: a map that shows every part in its place, green up to the temperature that is expected of it and red when it is much too hot,
// and below it the same parts as a list. On Macs with a T2 chip they come from system/fans/pharos-fans.c, which also lets
// every part be kept colder than usual, never warmer; elsewhere from the sensors of the kernel. Only what a computer
// really tells is shown, and the map only where models.js knows the inside of it.
import Cairo from 'cairo';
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
const COLDEST = 20;                 // that may be chosen
const TALL = 190;                   // of a face of the map; WIDE: of all of them together
const WIDE = 500;
const CASE = 11;                    // how round its corners are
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
// keeps its own direction between words that run the other way
const apart = words => `\u2068${words}\u2069`;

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

// how much too hot a part is: 0 up to the temperature expected of it, 1 where the fans are at full speed. That somebody
// wants it colder than usual does not count, so red always means that it is really hot.
const excess = (now, {most, way}) => Math.min(1, Math.max(0, (now - most) / way));

const COLOURS = [[0, 62, 196, 120], [0.35, 246, 205, 70], [0.65, 250, 140, 50], [1, 255, 52, 48]];

// red, green and blue between 0 and 1
function colour(heat) {
    const next = Math.max(1, COLOURS.findIndex(([at]) => heat <= at)), [from, ...one] = COLOURS[next - 1], [to, ...two] = COLOURS[next];
    return one.map((value, n) => (value + (two[n] - value) * (heat - from) / (to - from)) / 255);
}

// ---- the picture, drawn with cairo; a box is x, y, width, height
function outline(cr, [x, y, width, height], round) {
    const right = Math.PI / 2;
    cr.newSubPath();
    [[x + width - round, y + round], [x + width - round, y + height - round], [x + round, y + height - round], [x + round, y + round]]
        .forEach(([cx, cy], n) => cr.arc(cx, cy, round, (n - 1) * right, n * right));
    cr.closePath();
}

// from top to bottom between two colours
function fade(cr, [, y,, height], top, bottom) {
    const pattern = new Cairo.LinearGradient(0, y, 0, y + height);
    pattern.addColorStopRGBA(0, ...top);
    pattern.addColorStopRGBA(1, ...bottom);
    cr.setSource(pattern);
}

const SHAPES = {
    box(cr, box) {
        outline(cr, box, 4);
        fade(cr, box, [0, 0, 0, 0.34], [0, 0, 0, 0.2]);
        cr.fillPreserve();
        cr.setSourceRGBA(1, 1, 1, 0.09);
        cr.stroke();
    },
    keys(cr, [x, y, width, height]) {
        const rows = 6, columns = 14, gap = 1.6, wide = (width + gap) / columns, high = (height + gap) / rows;
        for (let row = 0; row < rows; row++) {
            for (let column = 0; column < columns; column++) {
                // the space bar
                if (row === rows - 1 && column > 4 && column < 9)
                    continue;
                const long = row === rows - 1 && column === 4 ? 5 : 1;
                outline(cr, [x + column * wide, y + row * high, long * wide - gap, high - gap], 1.6);
            }
        }
        cr.setSourceRGBA(0, 0, 0, 0.42);
        cr.fill();
    },
    fan(cr, box) {
        const [x, y, width, height] = box, radius = Math.min(width, height) / 2, blades = 26;
        cr.save();
        cr.translate(x + width / 2, y + height / 2);
        cr.arc(0, 0, radius, 0, 2 * Math.PI);
        fade(cr, [0, -radius, 0, 2 * radius], [0.05, 0.04, 0.08, 0.85], [0.12, 0.1, 0.17, 0.85]);
        cr.fillPreserve();
        cr.setSourceRGBA(1, 1, 1, 0.2);
        cr.stroke();
        cr.setSourceRGBA(1, 1, 1, 0.17);
        for (let n = 0; n < blades; n++) {
            cr.rotate(2 * Math.PI / blades);
            cr.moveTo(0, -0.4 * radius);
            cr.curveTo(0.1 * radius, -0.6 * radius, 0.1 * radius, -0.75 * radius, 0.02 * radius, -0.9 * radius);
        }
        cr.stroke();
        cr.arc(0, 0, 0.32 * radius, 0, 2 * Math.PI);
        fade(cr, [0, -0.3 * radius, 0, 0.6 * radius], [0.36, 0.32, 0.44, 1], [0.2, 0.17, 0.26, 1]);
        cr.fill();
        cr.restore();
    },
};

// the light around something that is too hot
function glow(cr, [x, y, width, height], heat) {
    const reach = 16 + 10 * heat, light = new Cairo.RadialGradient(0, 0, 0, 0, 0, 1);
    light.addColorStopRGBA(0, ...colour(heat), 0.85 * heat);
    light.addColorStopRGBA(0.5, ...colour(heat), 0.4 * heat);
    light.addColorStopRGBA(1, ...colour(heat), 0);
    cr.save();
    cr.translate(x + width / 2, y + height / 2);
    cr.scale(width / 2 + reach, height / 2 + reach);
    cr.setSource(light);
    cr.arc(0, 0, 1, 0, 2 * Math.PI);
    cr.fill();
    cr.restore();
}

function part(cr, box, round, heat) {
    const paint = colour(heat), [x, y, width] = box;
    outline(cr, box, round);
    fade(cr, box, [...paint.map(value => value + (1 - value) * 0.18), 0.95], [...paint.map(value => value * 0.68), 0.95]);
    cr.fillPreserve();
    cr.setSourceRGBA(0, 0, 0, 0.4);
    cr.stroke();
    // light from above
    cr.moveTo(x + round, y + 1);
    cr.lineTo(x + width - round, y + 1);
    cr.setSourceRGBA(1, 1, 1, 0.4);
    cr.stroke();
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
            ? `${apart(over.names === TRACKPAD ? _('Trackpad') : NAMES[at.id]())}  ·  ${apart(degrees(at.now))}  ·  ${apart(_('Expected: up to %s').format(apart(degrees(at.part.most))))}`
            : _('Point at a part to see what it is and how warm it is.');
    };
    for (const {face, frame, plain, parts: places} of faces) {
        const [width, height] = size(frame), k = tall / height;
        const box = ([x1, y1, x2, y2]) => [(x1 - frame[0]) * k, (y1 - frame[1]) * k, (x2 - x1) * k, (y2 - y1) * k];
        const picture = new St.Widget({layout_manager: new Clutter.FixedLayout(), style_class: 'pharos-heat-face', x_align: CENTER});
        const canvas = new St.DrawingArea({width: width * k * scale, height: tall * scale}), own = [];
        picture.add_child(canvas);
        for (const [names, ...corners] of places) {
            // the case itself lies below everything
            const [x, y, wide, high] = box(corners), whole = corners.every((corner, n) => corner === frame[n]), round = whole ? CASE : Math.min(4, wide / 4, high / 4);
            const spot = new St.Widget({
                style_class: whole ? '' : 'pharos-heat-spot', style: `border-radius: ${round}px;`, reactive: true, track_hover: true, visible: false,
                width: wide * scale, height: high * scale,
            });
            spot.set_position(x * scale, y * scale);
            Object.assign(spot, {names, whole, round, box: [x, y, wide, high], canvas});
            spot.connect('notify::hover', () => {
                if (spot.hover)
                    over = spot;
                else if (over === spot)
                    over = null;
                tell();
            });
            picture.add_child(spot);
            own.push(spot);
        }
        spots.push(...own);
        canvas.connect('repaint', () => {
            const cr = canvas.get_context(), body = [0, 0, width * k, tall], seen = own.filter(spot => spot.visible), inside = seen.filter(spot => !spot.whole);
            cr.scale(scale, scale);
            cr.setLineWidth(1);
            outline(cr, body, CASE);
            cr.clip();
            fade(cr, body, [0.29, 0.26, 0.36, 1], [0.15, 0.13, 0.2, 1]);
            cr.paint();
            for (const {heat} of seen.filter(spot => spot.whole)) {
                cr.setSourceRGBA(...colour(heat), 0.16 + 0.4 * heat);
                cr.paint();
            }
            plain.forEach(([kind, ...corners]) => SHAPES[kind](cr, box(corners)));
            inside.filter(spot => spot.heat).forEach(spot => glow(cr, spot.box, spot.heat));
            inside.forEach(spot => part(cr, spot.box, spot.round, spot.heat));
            // the edge of the case
            outline(cr, [0.5, 0.5, width * k - 1, tall - 1], CASE);
            cr.setSourceRGBA(1, 1, 1, 0.24);
            cr.stroke();
            cr.$dispose();
        });
        const side = new St.BoxLayout({orientation: VERTICAL});
        side.add_child(picture);
        side.add_child(new St.Label({text: FACES[face](), style_class: 'pharos-pill-state', x_align: CENTER}));
        row.add_child(side);
    }
    all.add_child(row);
    all.add_child(words);
    tell();
    return [all, () => {
        const changed = new Set();
        for (const spot of spots) {
            const at = state(spot.names), heat = at ? excess(at.now, at.part) : 0;
            if (spot.visible === !!at && spot.heat === heat)
                continue;
            Object.assign(spot, {visible: !!at, heat});
            changed.add(spot.canvas);
        }
        changed.forEach(canvas => canvas.queue_repaint());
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
        // red here as on the map: really hot, not a degree too much
        part.label[excess(part.now, part) > 0.5 ? 'add_style_class_name' : 'remove_style_class_name']('pharos-fan-low');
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
    };
    say = listen(DOOR, end, {targets: on => turn(on === '1'), part: heard});
    sway = automaticSwitch(end, on => {
        turn(on);
        say(`targets ${on ? 'auto' : 'own'}`);
    });
}
