// The sound mixer of the menu bar: a volume, a microphone level and devices for each app that has sound open.
// The work is done by sound/sound.lua inside WirePlumber; its metadata "pharos-sound" is read and written here,
// and only while the menu is open.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';

import {findApp} from './util.js';

const TOOL = ['pw-metadata', '-n', 'pharos-sound'];
const LINE = /^update: id:0 key:'(.+?)' value:'(.*)' type:'.*'$/;
const MOST = 3;
const SIDES = {out: 'audio.sink', in: 'audio.source'};
const {CENTER} = Clutter.ActorAlign;

Gio._promisify(Gio.DataInputStream.prototype, 'read_line_async');
Gio._promisify(Gio.Subprocess.prototype, 'wait_async');

// the app with this id in the mixer: the name of its desktop file, its program, or the name it gives itself
function appOf(id, name) {
    const small = id.toLowerCase(), say = name.toLowerCase();
    const info = findApp(`${id}.desktop`) ? null : Shell.AppSystem.get_default().get_installed().find(i => {
        const program = i.get_executable()?.split('/').pop().toLowerCase();
        return i.should_show() && (program === small || i.get_display_name().toLowerCase() === say);
    });
    return findApp(info?.get_id() ?? `${id}.desktop`);
}

class Board {
    constructor(changed) {
        this._changed = changed;
        this.apps = {};
        this._tool = Gio.Subprocess.new([...TOOL, '-m'], Gio.SubprocessFlags.STDOUT_PIPE);
        this._stop = new Gio.Cancellable();
        this._read(new Gio.DataInputStream({base_stream: this._tool.get_stdout_pipe()})).catch(e =>
            !e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED) && logError(e, 'PharOS'));
    }

    async _read(lines) {
        for (;;) {
            const [line] = await lines.read_line_async(0, this._stop);
            if (line === null)
                return;
            const [, key, value] = LINE.exec(new TextDecoder().decode(line)) ?? [];
            // what comes back of our own writing is older than what is being chosen now
            if (key && !(key === 'apps' && this._busy)) {
                this[key] = JSON.parse(value);
                this._changed(key);
            }
        }
    }

    wish(id, side) {
        return this.apps[id]?.[side] ?? {};
    }

    set(id, name, side, values) {
        const app = this.apps[id] ??= {name};
        app[side] = {...app[side], ...values};
        this._write().catch(e => logError(e, 'PharOS'));
    }

    // one after the other, so a slider that is being moved does not start more than the computer can follow
    async _write() {
        this._more = true;
        if (this._busy)
            return;
        this._busy = true;
        while (this._more) {
            this._more = false;
            await Gio.Subprocess.new([...TOOL, '0', 'apps', JSON.stringify(this.apps), 'Spa:String:JSON'], Gio.SubprocessFlags.STDOUT_SILENCE).wait_async(null);
        }
        this._busy = false;
    }

    // connected devices in the order of Settings
    devices(side) {
        return (this[SIDES[side]] ?? []).filter(d => this.here?.includes(d.name));
    }

    close() {
        this._stop.cancel();
        this._tool.force_exit();
    }
}

const icon = (name, style = 'popup-menu-icon') => new St.Icon({icon_name: name, style_class: style, y_align: CENTER});

export class Mixer {
    fill(menu) {
        this._menu = menu;
        this._rows = new Map();
        this._open = null;       // the app whose devices are shown
        menu.actor.add_style_class_name('pharos-mixer');
        menu.heading(_('Sound Mixer'));
        this._list = new PopupMenu.PopupMenuSection();
        const scroll = new St.ScrollView({child: this._list.actor, style_class: 'pharos-mixer-list', hscrollbar_policy: St.PolicyType.NEVER, overlay_scrollbars: true});
        const box = new PopupMenu.PopupMenuSection();
        box.actor.add_child(scroll);
        menu.addMenuItem(box);
        menu.settings(_('Sound Settings…'), 'sound');
        this._board = new Board(key => key === 'streams' ? this._apps() : this._sync());
        const id = menu.connect('open-state-changed', (_m, open) => {
            if (open)
                return;
            menu.disconnect(id);
            this._board.close();
            this._board = null;
        });
    }

    _apps() {
        const streams = this._board.streams, key = streams.map(s => `${s.id} ${'in' in s}`).join('\n');
        if (key === this._key && this._rows.size)
            return;
        this._key = key;
        this._list.removeAll();
        this._rows.clear();
        if (!streams.length)
            this._list.addMenuItem(new PopupMenu.PopupMenuItem(_('No apps are using sound'), {reactive: false, style_class: 'pharos-status-note'}));
        for (const stream of streams)
            this._app(stream);
        this._unfold(this._open);
        this._sync();
    }

    // the devices of one app at a time
    _unfold(id) {
        this._open = id;
        for (const row of this._rows.values()) {
            const open = row.id === id;
            row.more.set({checked: open, icon_name: open ? 'pan-down-symbolic' : 'pan-end-symbolic'});
            row.devices.actor.visible = open;
        }
    }

    _app({id, name, ...has}) {
        const app = id === 'event' ? null : appOf(id, name), label = id === 'event' ? _('System Sounds') : app?.get_name() ?? name;
        const picture = app?.create_icon_texture(28) ?? icon('audio-x-generic-symbolic', 'pharos-mixer-sign');
        const row = {id, label, sides: []}, sides = ['out', 'in'].filter(s => s in has);
        const head = new PopupMenu.PopupBaseMenuItem({activate: false, hover: false, can_focus: false, style_class: 'pharos-mixer-app'});
        const body = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: true});
        const more = row.more = new St.Button({style_class: 'pharos-mixer-more', y_align: CENTER, can_focus: true, toggle_mode: true, accessible_name: _('Devices')});
        body.add_child(new St.Label({text: label, style_class: 'pharos-mixer-name'}));
        for (const side of sides)
            body.add_child(this._level(row, side));
        picture.y_align = CENTER;
        for (const part of [picture, body, more])
            head.add_child(part);
        this._list.addMenuItem(head);
        row.devices = new PopupMenu.PopupMenuSection();
        this._list.addMenuItem(row.devices);
        more.connect('clicked', () => this._unfold(more.checked ? id : null));
        this._rows.set(id, row);
    }

    _level(row, side) {
        const line = new St.BoxLayout({style_class: 'pharos-mixer-line'}), slider = new Slider(1);
        const mute = new St.Button({style_class: 'pharos-mixer-mute', can_focus: true, accessible_name: _('Mute'), child: icon('audio-volume-high-symbolic')});
        const percent = new St.Label({style_class: 'pharos-mixer-percent', y_align: CENTER});
        slider.maximum_value = MOST;
        slider.addMark(1);
        slider.accessible_name = `${row.label} ${side === 'out' ? _('Sound') : _('Microphone')}`;
        slider.x_expand = true;
        const put = values => {
            this._board.set(row.id, row.label, side, values);
            this._sync();
        };
        const part = {side, slider, mute, percent};
        slider.connect('drag-begin', () => (part.held = true));
        slider.connect('drag-end', () => {
            part.held = false;
            this._sync();
        });
        slider.connect('notify::value', () => {
            if (part.quiet)
                return;
            // 100% is easy to hit
            const v = Math.abs(slider.value - 1) < 0.06 ? 1 : Math.round(slider.value * 100) / 100;
            put({volume: v, muted: false});
        });
        mute.connect('clicked', () => put({muted: !this._board.wish(row.id, side).muted}));
        for (const child of [mute, slider, percent])
            line.add_child(child);
        row.sides.push(part);
        return line;
    }

    // what the board says, into the rows that are there
    _sync() {
        if (!this._board)
            return;
        for (const row of this._rows.values()) {
            for (const part of row.sides) {
                const {volume = 1, muted = false} = this._board.wish(row.id, part.side), {side, slider, mute, percent} = part;
                if (!part.held) {
                    part.quiet = true;
                    slider.value = muted ? 0 : volume;
                    part.quiet = false;
                }
                mute.child.icon_name = side === 'in'
                    ? `microphone-sensitivity-${muted || !volume ? 'muted' : 'high'}-symbolic`
                    : `audio-volume-${muted || !volume ? 'muted' : volume > 1 ? 'overamplified' : volume > 0.5 ? 'high' : 'low'}-symbolic`;
                percent.text = muted ? _('Muted') : _('%d%%').format(Math.round(volume * 100));
                percent[volume > 1 && !muted ? 'add_style_class_name' : 'remove_style_class_name']('pharos-mixer-loud');
            }
            this._devices(row);
        }
    }

    _devices(row) {
        const {devices: menu} = row, key = JSON.stringify(row.sides.map(({side}) => [this._board.devices(side), this._board.wish(row.id, side).device]));
        if (key === row.key)
            return;
        row.key = key;
        menu.removeAll();
        for (const {side} of row.sides) {
            const now = this._board.wish(row.id, side).device ?? null, list = this._board.devices(side);
            menu.addMenuItem(new PopupMenu.PopupMenuItem(side === 'out' ? _('Output') : _('Input'), {reactive: false, style_class: 'pharos-status-note pharos-mixer-side'}));
            for (const {name, text} of [{name: null, text: _('Automatic')}, ...list]) {
                const item = new PopupMenu.PopupMenuItem(text, {style_class: 'pharos-mixer-device'});
                item.label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
                // a device that is away keeps its app; until it is back the sound goes the usual way
                const on = name === now || (!name && !list.some(d => d.name === now));
                item.setOrnament(on ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE);
                // the menu stays open
                item.activate = () => {
                    this._board.set(row.id, row.label, side, {device: name ?? undefined});
                    this._sync();
                };
                menu.addMenuItem(item);
            }
        }
    }
}
