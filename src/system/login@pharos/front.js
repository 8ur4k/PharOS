// What stands on the left of the lighthouse: the clock, and who logs in.
import Clutter from 'gi://Clutter';
import Gettext from 'gettext';
import GLib from 'gi://GLib';
import GnomeDesktop from 'gi://GnomeDesktop';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {UserWidget} from 'resource:///org/gnome/shell/ui/userWidget.js';

const _ = text => Gettext.dgettext('pharos-desktop', text);

const COLUMN = 0.225, TOP = 0.40, GAP = 0.035;

// where the middle of the column is, where the clock ends and where the rest begins
export const places = m => ({
    x: Math.round(m.width * COLUMN), clock: Math.round(m.height * (TOP - GAP)), top: Math.round(m.height * TOP),
});

export function Clock() {
    const box = new St.BoxLayout({style_class: 'pharos-clock', orientation: Clutter.Orientation.VERTICAL});
    const date = new St.Label({style_class: 'pharos-date', x_align: Clutter.ActorAlign.CENTER});
    const time = new St.Label({style_class: 'pharos-time', x_align: Clutter.ActorAlign.CENTER});
    box.add_child(date);
    box.add_child(time);
    const wall = new GnomeDesktop.WallClock({time_only: true});
    const tick = () => {
        time.text = wall.clock.trim();
        date.text = GLib.DateTime.new_now_local().format(Shell.util_translate_time_string('%A %B %-d'));
    };
    const id = wall.connect('notify::clock', tick);
    tick();
    box.connect('destroy', () => wall.disconnect(id));
    return box;
}

// the clock in a box of its own, for screens that do not place it themselves
export function clockBox(m) {
    const {x, clock} = places(m);
    const bin = new St.Bin({x: m.x, y: m.y, width: x * 2, height: clock, child: Clock()});
    bin.child.set({x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.END, x_expand: true, y_expand: true});
    return bin;
}

// all of a monitor, with the clock in its place
export function Front(m) {
    const front = new St.Widget({style_class: 'pharos', layout_manager: new Clutter.FixedLayout(), width: m.width, height: m.height});
    sizeUp(front, m);
    front.add_child(clockBox({x: 0, y: 0, width: m.width, height: m.height}));
    return front;
}

// low screens get smaller letters, so that everything stays above the clouds
export function sizeUp(actor, m) {
    if (m.height / St.ThemeContext.get_for_stage(global.stage).scale_factor < 900)
        actor.add_style_class_name('pharos-low');
    else
        actor.remove_style_class_name('pharos-low');
}

// Somebody who needs no password: the picture, the name and a button. others: leads to the other people.
export function Card(user, enter, others = null) {
    const box = new St.BoxLayout({style_class: 'pharos-card', orientation: Clutter.Orientation.VERTICAL, reactive: true});
    global.focus_manager.add_group(box);        // Tab and the arrows walk through the buttons
    const button = (style_class, label, act) => {
        const b = new St.Button({style_class, label, can_focus: true, x_align: Clutter.ActorAlign.CENTER});
        b.connect('clicked', act);
        box.add_child(b);
        return b;
    };
    box.add_child(new UserWidget(user, Clutter.Orientation.VERTICAL));
    box.button = button('pharos-enter', _('Log In'), enter);
    if (others)
        button('pharos-others', Gettext.dgettext('gnome-shell', 'Switch User…'), others);
    return box;
}
