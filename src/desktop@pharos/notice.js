// A card of our own that comes in below the menu bar: a clip has been saved, a computer wants to connect.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {wrapped} from './controls.js';
import {EASE, rtl} from './util.js';

const {CENTER} = Clutter.ActorAlign;
const STAYS = 9000;     // ms

export class Notice {
    // sign: the name of its icon; style: what colours it
    constructor(sign, style) {
        this._sign = sign;
        this._style = style;
    }

    // keys: [words, action, whether it is the main one]; the action gets the button. busy: with a line that fills.
    // stays: until somebody answers. closed: what the cross at the corner does besides
    show({title, text = '', busy = false, keys = [], stays = busy, closed = () => {}}) {
        const there = this._card;
        this.hide(true);
        const card = this._card = new St.BoxLayout({style_class: 'pharos-notice', orientation: Clutter.Orientation.VERTICAL, reactive: true, track_hover: true});
        const top = new St.BoxLayout({style_class: 'pharos-notice-top'}), words = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: true, y_align: CENTER});
        words.add_child(wrapped(title, 'pharos-pill-name'));
        if (text)
            words.add_child(wrapped(text, 'pharos-pill-state'));
        top.add_child(new St.Icon({icon_name: this._sign, style_class: `pharos-notice-sign ${this._style}`, y_align: CENTER}));
        top.add_child(words);
        const close = new St.Button({icon_name: 'window-close-symbolic', accessible_name: _('Close'), can_focus: true, style_class: 'pharos-control-corner', y_align: Clutter.ActorAlign.START});
        close.connect('clicked', () => {
            this.hide();
            closed();
        });
        top.add_child(close);
        card.add_child(top);
        if (busy) {
            const line = new St.Bin({style_class: 'pharos-notice-progress', x_expand: true});
            this._bar = new St.Widget({style_class: 'pharos-notice-done', width: 0, x_expand: true, x_align: Clutter.ActorAlign.START});
            line.set_child(this._bar);
            card.add_child(line);
        }
        if (keys.length) {
            const row = new St.BoxLayout({style_class: 'pharos-notice-keys'});
            for (const [label, action, main] of keys) {
                const key = new St.Button({label, can_focus: true, style_class: `pharos-control-key ${main ? 'pharos-notice-main' : ''}`});
                key.connect('clicked', () => action(key));
                row.add_child(key);
            }
            card.add_child(row);
        }
        Main.layoutManager.addTopChrome(card);

        const {primaryMonitor: at} = Main.layoutManager, {_banner: banner, _bannerBin: bin} = Main.messageTray, [, , width] = card.get_preferred_size();
        const gap = 10 * St.ThemeContext.get_for_stage(global.stage).scale_factor, off = (width + gap) * (rtl() ? -1 : 1);
        card.set_position(rtl() ? at.x + gap : at.x + at.width - width - gap, at.y + Main.panel.height + gap + (banner ? bin.height : 0));
        if (!there) {
            card.set({translation_x: off, opacity: 0});
            card.ease({translation_x: 0, opacity: 255, duration: 260, mode: EASE});
        }
        if (stays)
            return;
        const wait = () => this._rest(card.hover ? 0 : STAYS);
        card.connect('notify::hover', wait);
        wait();
    }

    // how much is done, 0 to 1
    set progress(part) {
        if (this._bar)
            this._bar.width = Math.round(this._bar.get_parent().width * part);
    }

    _rest(ms) {
        if (this._timer)
            GLib.source_remove(this._timer);
        this._timer = ms && GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, ms, () => {
            this._timer = 0;
            this.hide();
        });
    }

    hide(now = false) {
        const card = this._card;
        this._rest(0);
        this._card = this._bar = null;
        if (now)
            card?.destroy();
        else
            card?.ease({translation_x: (card.width + 20) * (rtl() ? -1 : 1), opacity: 0, duration: 220, mode: EASE, onComplete: () => card.destroy()});
    }
}
