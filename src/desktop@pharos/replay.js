// Replay Buffer on the desktop: its sign in the menu bar, there only while the screen is being recorded, its shortcuts,
// and what appears when a clip is saved. The recording itself is done by system/replay.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {wrapped} from './controls.js';
import {EASE, Signals, findApp, openUri, openWith, rtl} from './util.js';

const {CENTER} = Clutter.ActorAlign;
const NAME = 'org.pharos.Replay', EDITOR = 'org.pharos.VideoEditor.desktop';
const MINUTES = [1, 3, 5, 10, 15, 30, 60];      // what a clip can be shortened to
const KEYS = Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW | Shell.ActionMode.POPUP;
const STAYS = 9000;     // ms

const SCHEMA = 'org.gnome.shell.extensions.pharos.replay';

const two = n => String(n).padStart(2, '0');
const clock = s => s < 3600 ? `${Math.floor(s / 60)}:${two(s % 60)}` : `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
const length = s => s < 60 ? _('%d sec').format(s) : _('%d min').format(Math.round(s / 60));

export class Replay {
    // button(name, child, fill): makes a button of the menu bar
    constructor(button, keys, shortcuts) {
        this._settings = new Gio.Settings({schema_id: SCHEMA});
        this._keys = shortcuts;
        this._signals = new Signals();
        this._button = button('Replay Buffer', new St.Icon({icon_name: 'pharos-replay-symbolic', style_class: 'system-status-icon'}), menu => this._menu(menu));
        this._button.container.hide();
        Main.panel.addToStatusArea('pharosReplay', this._button, 0, 'right');
        for (const [key, act] of [['replay-save', () => this.save()], ['replay-toggle', () => this._toggle()]])
            Main.wm.addKeybinding(key, keys, Meta.KeyBindingFlags.IGNORE_AUTOREPEAT, KEYS, act);

        Gio.DBusProxy.new_for_bus(Gio.BusType.SESSION, Gio.DBusProxyFlags.DO_NOT_AUTO_START, null, NAME, '/org/pharos/Replay', NAME, null, (_o, result) => {
            const proxy = Gio.DBusProxy.new_for_bus_finish(result);
            if (!this._signals)
                return;
            this._proxy = proxy;
            this._signals.on(proxy, 'g-properties-changed', () => this._sync());
            this._signals.on(proxy, 'notify::g-name-owner', () => this._sync());
            this._signals.on(proxy, 'g-signal', (_p, _from, signal, args) => this[{Saving: '_saving', Saved: '_saved', Failed: '_unsaved'}[signal]](...args.deepUnpack()));
            this._sync();
        });
        this._signals.on(this._settings, 'changed::enabled', () => this._start());
        // the editor closes its window and writes on; how far it is stands here
        this._editor = Gio.DBus.session.signal_subscribe(null, 'org.pharos.VideoEditor', null, '/org/pharos/VideoEditor', null, 0,
            (_b, from, _p, _i, signal, args) => this[`_${signal.toLowerCase()}`](from, ...args.deepUnpack()));
        // the desktop comes first
        this._later = GLib.timeout_add_once(GLib.PRIORITY_LOW, Main.layoutManager._startingUp ? 6000 : 0, () => {
            this._later = 0;
            this._start();
        });
    }

    _start() {
        if (this._settings.get_boolean('enabled'))
            Gio.DBus.session.call('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'StartServiceByName', new GLib.Variant('(su)', [NAME, 0]), null, 0, -1, null, null);
    }

    _is(name) {
        return this._proxy?.g_name_owner ? this._proxy.get_cached_property(name)?.unpack() : null;
    }

    _sync() {
        const state = this._is('State'), {_remoteAccess: sign} = Main.panel.statusArea.quickSettings;
        this._button.container.visible = state === 'recording';
        // GNOME has a sign of its own for any recording; ours says it already
        if (sign && !this._sign) {
            this._sign = sign;
            sign._isRecording = () => sign._handles.size > Main.screenshotUI.screencast_in_progress + ['starting', 'recording', 'locked'].includes(this._is('State'));
        }
        sign?._sync();
        if (state !== this._state && this._state === 'recording') {
            if (state === 'full')
                this._show({title: _('Replay Buffer Is Paused'), text: _('Not enough free space on the disk')});
            else if (state === 'failed')
                this._show({title: _('Replay Buffer Is Paused'), text: _('The screen can’t be recorded at the moment')});
        }
        this._state = state;
        if (this._bar && this._path)
            this._bar.width = Math.round(this._bar.get_parent().width * (this._is('Progress') ?? 0));
    }

    _toggle() {
        const on = !this._settings.get_boolean('enabled');
        this._settings.set_boolean('enabled', on);
        Main.osdWindowManager.showAll(new Gio.ThemedIcon({name: 'pharos-replay-symbolic'}), `Replay Buffer: ${on ? _('On') : _('Off')}`);
    }

    save() {
        if (this._is('State'))
            this._proxy.call('Save', null, 0, -1, null, null);
        else
            this._show({title: _('Replay Buffer Is Off'), buttons: [[_('Turn On'), () => this._settings.set_boolean('enabled', true)]]});
    }

    // ---- its menu
    _menu(menu) {
        const held = this._is('Seconds') ?? 0;
        menu.heading('Replay Buffer', new St.Label({text: `${clock(held)} / ${clock(this._settings.get_uint('length'))}`, style_class: 'pharos-status-value'}));
        menu.item(_('Save Clip'), this._keys.hint('pharos', 'replay-save'), () => this.save(), held > 0);
        const clips = this._clips();
        if (clips.length) {
            menu.rule();
            menu.heading(_('Recent Clips'));
            for (const {file, name} of clips.slice(0, 5))
                menu.item(name, null, () => this._edit(file));
            menu.item(_('Open Folder'), null, () => openUri(clips[0].file.get_parent().get_uri()));
        }
        menu.rule();
        menu.item(_('Turn Off Replay Buffer'), this._keys.hint('pharos', 'replay-toggle'), () => this._settings.set_boolean('enabled', false));
        menu.settings(_('Replay Buffer Settings…'), 'privacy', 'replay-buffer');
    }

    _clips() {
        const videos = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_VIDEOS) ?? GLib.get_home_dir();
        const folder = Gio.File.new_for_path(this._settings.get_string('folder') || `${videos}/Replay Buffer`), clips = [];
        try {
            for (const info of folder.enumerate_children('standard::name,time::modified', Gio.FileQueryInfoFlags.NONE, null)) {
                const name = info.get_name();
                if (/^[^.].*\.(mp4|mov)$/i.test(name))
                    clips.push({file: folder.get_child(name), name: name.slice(0, -4), time: info.get_attribute_uint64('time::modified')});
            }
        } catch {
            // no clip has been saved yet
        }
        return clips.sort((a, b) => b.time - a.time);
    }

    _edit(file) {
        openWith(findApp(EDITOR), [file]);
    }

    // ---- what happens while a clip is being saved
    _saving(path, seconds) {
        const again = this._path === path;
        this._path = path;
        this._wanted = false;
        if (this._settings.get_boolean('notice'))
            this._show({title: again ? _('Shortening…') : _('Saving…'), text: length(seconds), clip: true, seconds, busy: true});
    }

    _saved(path, seconds) {
        const file = Gio.File.new_for_path(path), shorter = this._cut === path;
        this._path = this._cut = null;
        if (this._settings.get_boolean('chime'))
            global.display.get_sound_player().play_from_theme('complete', 'Replay Buffer', null);
        if (this._wanted) {
            this._hide();
            this._edit(file);
        } else if (this._settings.get_boolean('notice')) {
            this._show({
                title: shorter ? _('Clip Shortened') : _('Clip Ready'), clip: file, seconds,
                text: this._trashed && shorter ? _('The previous version is in the Trash.') : `${length(seconds)} · ${file.get_basename().slice(0, -4)}`,
            });
        }
        this._trashed = false;
        this._last = path;
    }

    _unsaved(why) {
        this._path = this._cut = null;
        this._show(why === 'empty' ? {title: _('Nothing to Save Yet')} : {title: _('The Clip Could Not Be Saved'), text: why});
    }

    _writing(from, path, part) {
        if (part === 0) {
            this._forget();
            this._writer = Gio.bus_watch_name(Gio.BusType.SESSION, from, 0, null, () => this._written(from));
            this._edited = path;
            this._show({title: _('Saving…'), text: GLib.path_get_basename(path).slice(0, -4), busy: true});
        } else if (this._edited === path && this._bar) {
            this._bar.width = Math.round(this._bar.get_parent().width * part);
        }
    }

    // without a path: the editor has ended before it was done
    _written(_from, path, seconds) {
        this._forget();
        if (!path)
            this._hide();
        else
            this._show({title: _('Clip Ready'), clip: Gio.File.new_for_path(path), seconds, text: `${length(Math.round(seconds))} · ${GLib.path_get_basename(path).slice(0, -4)}`, cut: false});
    }

    _failed(_from, _path, why) {
        this._forget();
        this._show({title: _('The Clip Could Not Be Saved'), text: why});
    }

    _forget() {
        if (this._writer)
            Gio.bus_unwatch_name(this._writer);
        this._writer = 0;
        this._edited = null;
    }

    _shorten(minutes) {
        this._trashed = !this._path;
        this._cut = this._path ?? this._last;
        this._proxy.call('Shorten', new GLib.Variant('(su)', [this._cut, minutes]), 0, -1, null, null);
    }

    // clip: the file, or true while it is being written; then it may be edited and, if it is one of the recorder, cut
    _show({title, text = '', clip = null, seconds = 0, busy = false, cut = true, buttons = []}) {
        const there = this._notice;
        this._hide(true);
        const notice = this._notice = new St.BoxLayout({style_class: 'pharos-clip-notice', orientation: Clutter.Orientation.VERTICAL, reactive: true, track_hover: true});
        const top = new St.BoxLayout({style_class: 'pharos-clip-top'}), words = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: true, y_align: CENTER});
        const button = (label, action, style) => {
            const made = new St.Button({label, can_focus: true, style_class: `pharos-control-key ${style}`});
            made.connect('clicked', action);
            return made;
        };
        words.add_child(wrapped(title, 'pharos-pill-name'));
        if (text)
            words.add_child(wrapped(text, 'pharos-pill-state'));
        top.add_child(new St.Icon({icon_name: 'pharos-replay-symbolic', style_class: 'pharos-clip-sign'}));
        top.add_child(words);
        const close = new St.Button({icon_name: 'window-close-symbolic', accessible_name: _('Close'), can_focus: true, style_class: 'pharos-control-corner', y_align: Clutter.ActorAlign.START});
        close.connect('clicked', () => this._hide());
        top.add_child(close);
        notice.add_child(top);
        if (busy) {
            const line = new St.Bin({style_class: 'pharos-clip-progress', x_expand: true});
            this._bar = new St.Widget({style_class: 'pharos-clip-done', width: 0, x_expand: true, x_align: Clutter.ActorAlign.START});
            line.set_child(this._bar);
            notice.add_child(line);
        }
        const row = new St.BoxLayout({style_class: 'pharos-clip-keys'});
        for (const [label, action] of buttons) {
            row.add_child(button(label, () => {
                this._hide();
                action();
            }, 'pharos-clip-main'));
        }
        if (clip) {
            const edit = button(_('Edit Clip'), () => {
                if (busy) {
                    this._wanted = true;
                    edit.set({label: _('Opens when it is ready'), reactive: false});
                    return;
                }
                this._hide();
                this._edit(clip);
            }, 'pharos-clip-main');
            row.add_child(edit);
            const fit = MINUTES.filter(m => cut && m * 60 < seconds - 5);
            for (const minutes of fit.length > 3 ? [fit[0], fit[fit.length >> 1], fit.at(-1)] : fit)
                row.add_child(button(_('Last %d min').format(minutes), () => this._shorten(minutes), ''));
        }
        if (row.get_n_children())
            notice.add_child(row);
        Main.layoutManager.addTopChrome(notice);

        const {primaryMonitor: at} = Main.layoutManager, {_banner: banner, _bannerBin: bin} = Main.messageTray, [, , width] = notice.get_preferred_size();
        const gap = 10 * St.ThemeContext.get_for_stage(global.stage).scale_factor, off = (width + gap) * (rtl() ? -1 : 1);
        notice.set_position(rtl() ? at.x + gap : at.x + at.width - width - gap, at.y + Main.panel.height + gap + (banner ? bin.height : 0));
        if (!there) {
            notice.set({translation_x: off, opacity: 0});
            notice.ease({translation_x: 0, opacity: 255, duration: 260, mode: EASE});
        }
        const wait = () => {
            this._rest(notice.hover || busy ? 0 : STAYS);
        };
        notice.connect('notify::hover', wait);
        wait();
    }

    _rest(ms) {
        if (this._timer)
            GLib.source_remove(this._timer);
        this._timer = ms && GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, ms, () => {
            this._timer = 0;
            this._hide();
        });
    }

    _hide(now = false) {
        const notice = this._notice;
        this._rest(0);
        this._notice = this._bar = null;
        if (now)
            notice?.destroy();
        else
            notice?.ease({translation_x: (notice.width + 20) * (rtl() ? -1 : 1), opacity: 0, duration: 220, mode: EASE, onComplete: () => notice.destroy()});
    }

    destroy() {
        if (this._later)
            GLib.source_remove(this._later);
        this._hide(true);
        this._forget();
        Gio.DBus.session.signal_unsubscribe(this._editor);
        this._signals.clear();
        this._signals = null;
        for (const key of ['replay-save', 'replay-toggle'])
            Main.wm.removeKeybinding(key);
        if (this._sign) {
            delete this._sign._isRecording;
            this._sign._sync();
        }
        this._button.destroy();
    }
}
