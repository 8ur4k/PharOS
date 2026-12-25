// The fans in the control centre, on Macs where system/fans/pharos-fans.c steers them. Automatic follows the heat; with
// it off the speed is chosen by hand, and a red line keeps telling, second by second, what the heat asks for.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';

const DOOR = '/run/pharos-fans/socket';
const {CENTER} = Clutter.ActorAlign;

Gio._promisify(Gio.DataInputStream.prototype, 'read_line_async');
Gio._promisify(Gio.SocketClient.prototype, 'connect_async');

export const hasFans = () => GLib.file_test(DOOR, GLib.FileTest.EXISTS);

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
    const title = new St.Label({text: _('Fan Speed'), style_class: 'pharos-pill-name', x_expand: true, y_align: CENTER});
    title.clutter_text.set({line_wrap: true, line_wrap_mode: Pango.WrapMode.WORD_CHAR, ellipsize: Pango.EllipsizeMode.NONE});
    const sway = new PopupMenu.Switch(true), slider = new FanSlider(0), percent = new St.Label({style_class: 'pharos-fan-percent', y_align: CENTER});
    sway.reactive = false;       // else it turns by itself and the button never hears of it
    const button = new St.Button({child: sway, can_focus: true, accessible_name: _('Automatic'), y_align: CENTER});
    slider.accessible_name = _('Fan Speed');
    for (const part of [title, new St.Label({text: _('Automatic'), style_class: 'pharos-pill-state', y_align: CENTER}), button])
        top.add_child(part);
    sign.set({style_class: 'popup-menu-icon', y_align: CENTER});
    for (const part of [sign, slider, percent])
        line.add_child(part);
    card.add_child(top);
    card.add_child(line);

    const stop = new Gio.Cancellable();
    const say = words => link.get_socket().send_with_blocking(new TextEncoder().encode(`${words}\n`), false, null);
    let link, automatic = null, needed = 0, quiet = false, waiting = false;

    const show = () => {
        const speed = Math.round(slider.value * 100), low = !automatic && speed < needed;
        slider.need(automatic ? -1 : needed / 100);
        percent.text = _('%d%%').format(speed);
        percent[low ? 'add_style_class_name' : 'remove_style_class_name']('pharos-fan-low');
    };
    const turn = on => {
        automatic = on;
        sway.state = on;
        slider.set({reactive: !on, can_focus: !on, opacity: on ? 150 : 255});
    };
    const read = async () => {
        link = await new Gio.SocketClient().connect_async(new Gio.UnixSocketAddress({path: DOOR}), stop);
        const lines = new Gio.DataInputStream({base_stream: link.get_input_stream()});
        for (;;) {
            const [text] = await lines.read_line_async(0, stop);
            // the fans went back to the Mac
            if (text === null) {
                card.hide();
                return;
            }
            const [on, now, need] = new TextDecoder().decode(text).split(' ').map(Number);
            needed = need;
            // what was said before the switch was turned is older than the switch
            waiting &&= !!on !== automatic;
            if (!waiting) {
                // by hand, the slider is ahead of what comes back
                if (on || automatic === null) {
                    quiet = true;
                    slider.value = now / 100;
                    quiet = false;
                }
                if (automatic !== !!on)
                    turn(!!on);
                button.reactive = true;
            }
            show();
        }
    };
    slider.set({reactive: false, can_focus: false});
    button.reactive = false;     // until the first words have come
    read().catch(e => !e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED) && logError(e, 'PharOS')).finally(() => link?.close(null));

    let said = -1;
    slider.connect('notify::value', () => {
        const speed = Math.round(slider.value * 100);
        if (quiet || speed === said)
            return;
        said = speed;
        say(`speed ${speed}`);
        show();
    });
    button.connect('clicked', () => {
        waiting = true;
        turn(!automatic);
        said = Math.round(slider.value * 100);
        say(automatic ? 'auto' : `speed ${said}`);
        show();
    });
    card.connect('destroy', () => stop.cancel());
    return card;
}
