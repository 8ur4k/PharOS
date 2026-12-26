// Screen Privacy: which windows and notifications are covered in recordings, screen shares and screenshots. What they
// look like there is up to system/privacy/censor.c, what is heard to system/sound/sound.lua. It lives in this
// extension because it has to go on while the screen is locked.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {MessageTray} from 'resource:///org/gnome/shell/ui/messageTray.js';
import {WindowManager} from 'resource:///org/gnome/shell/ui/windowManager.js';

import {_} from './front.js';

const settingsOf = name => new Gio.Settings({schema_id: `org.gnome.shell.extensions.pharos.${name}`});
const LIBRARY = '/usr/local/libexec/pharos/privacy';
const FACE = '<node><interface name="org.pharos.Privacy"><method name="Replay"><arg type="u" direction="in"/></method></interface></node>';
const STYLES = ['', 'blurred', 'pixelated', 'black', 'hidden'];
const GONE = STYLES.indexOf('hidden');
const BLACK = 0, BEHIND = 0x1c1430;     // what shows through a window that is see-through
const CORNER = 15;

const bare = id => id.replace(/\.desktop$/, '');
const create = () => GObject.Object.new_with_properties(GObject.type_from_name('PharosCensor'), [], []);
const program = info => GLib.path_get_basename(info?.get_executable() || '').toLowerCase();

// GNOME starts each app in a unit of its own that bears its name; so a window is known by it even if the app does not
// say who it is: app-gnome-org.gnome.Ptyxis-1234.scope
function unitOf(pid) {
    try {
        const [, bytes] = GLib.file_get_contents(`/proc/${pid}/cgroup`);
        return new TextDecoder().decode(bytes).trim().split('/').pop().replace(/\\x([0-9a-f]{2})/g, (_m, hex) => String.fromCharCode(parseInt(hex, 16)));
    } catch {
        return '';      // it has ended
    }
}

// Without the covers nothing is recorded as long as something is private: the next version of PharOS will know this GNOME.
function refuse(handle) {
    handle.stop();
    Main.notifyError(_('Screen Privacy'), _('The recording was stopped, because Screen Privacy needs an update of PharOS.'));
}

export function openPrivacy(inject) {
    try {
        return new Privacy(inject);
    } catch (e) {
        logError(e, 'PharOS');
        const settings = settingsOf('privacy'), remote = global.backend.get_remote_access_controller();
        remote.connectObject('new-handle', (_c, handle) => settings.get_boolean('enabled') && refuse(handle), settings);
        return {destroy: () => remote.disconnectObject(settings)};
    }
}

class Privacy {
    constructor(inject) {
        Gio.io_modules_scan_all_in_directory(LIBRARY);
        this._covers = new Map();       // actor -> its effect
        this._notes = new Map();        // actor of a notification -> id of its app
        this._beds = new Map();         // actor of a notification -> the glass below it
        this._units = new Map();        // window actor -> unit
        this._settings = settingsOf('privacy');
        this._replay = settingsOf('replay');
        this._all = create();           // speaks for all of them, see censor.c
        this._read();

        this._settings.connectObject('changed', () => this._changed(), this);
        this._replay.connectObject('changed::apps', () => this._changed(), 'changed::chosen-only', () => this._changed(),
            'changed::uncensored', () => this._changed(), this);
        for (const group of [global.window_group, global.top_window_group])
            group.connectObject('child-added', (_g, actor) => actor instanceof Meta.WindowActor && this._window(actor), this);
        Shell.WindowTracker.get_default().connectObject('tracked-windows-changed', () => this._sync(), this);
        global.backend.get_remote_access_controller().connectObject('new-handle', (_c, handle) => {
            // before the first picture
            this._all.guard = true;
            if (!this._all.guard && this._strict)
                refuse(handle);
        }, this);
        for (const actor of global.get_window_actors())
            this._window(actor);
        this._hook(inject);
        this._sync();
        this._face = Gio.DBusExportedObject.wrapJSObject(FACE, this);
        this._face.export(Gio.DBus.session, '/org/pharos/Privacy');
    }

    _read() {
        const s = this._settings, r = this._replay, on = s.get_boolean('enabled');
        this._apps = new Map(on ? Object.entries(s.get_value('apps').deepUnpack()).map(([id, style]) => [id, STYLES.indexOf(style)]) : []);
        const notes = on ? s.get_string('notes') : 'off', style = STYLES.indexOf(s.get_string('notes-style'));
        const chosen = s.get_strv('notes-apps');
        this._noteStyle = id => notes === 'all' || (notes === 'apps' && chosen.includes(id)) ? style : 0;
        this._only = r.get_boolean('chosen-only') ? r.get_strv('apps') : null;
        this._strict = this._apps.size > 0 || notes !== 'off';
        this._all.only = !!this._only;
        this._all.bypass = r.get_boolean('uncensored');
        // all notifications: the sounds they make, too
        this._quiet = notes === 'all';
    }

    _changed() {
        // several keys of one click come one by one
        this._later ||= GLib.idle_add_once(GLib.PRIORITY_DEFAULT, () => {
            this._later = 0;
            this._read();
            this._sync();
            this._sound();
        });
    }

    // the same rules for the sound
    _sound() {
        const list = ids => ids.map(id => {
            const info = Shell.AppSystem.get_default().lookup_app(`${id}.desktop`)?.get_app_info();
            return {id: id.toLowerCase(), name: info?.get_display_name().toLowerCase() ?? '', program: program(info)};
        });
        const rules = {apps: list([...this._apps.keys()])};
        if (this._quiet)
            rules.apps.push({id: 'event'});
        if (this._all.bypass)
            rules.bypass = true;
        if (this._only)
            rules.only = list(this._only);
        Gio.Subprocess.new(['pw-metadata', '-n', 'pharos-sound', '0', 'private', JSON.stringify(rules), 'Spa:String:JSON'], Gio.SubprocessFlags.STDOUT_SILENCE);
    }

    // ---- windows
    _window(actor) {
        const win = actor.meta_window;
        this._units.set(actor, unitOf(win.get_pid()));
        const look = () => this._look(actor);
        for (const signal of ['position-changed', 'size-changed', 'notify::wm-class', 'notify::gtk-application-id'])
            win.connectObject(signal, look, actor);
        actor.connectObject('destroy', () => this._units.delete(actor), this);
        look();
    }

    _belongs(actor) {
        const tracker = Shell.WindowTracker.get_default(), ids = [], unit = this._units.get(actor);
        for (let win = actor.meta_window; win; win = win.get_transient_for())
            ids.push(bare(tracker.get_window_app(win)?.get_id() ?? ''), win.get_sandboxed_app_id());
        return id => ids.includes(id) || ['-', '@', '.s'].some(end => unit.includes(`-${id}${end}`));
    }

    _look(actor) {
        const win = actor.meta_window, is = this._belongs(actor);
        const mode = [...this._apps].find(([id]) => is(id))?.[1] ?? 0;
        const cover = this._cover(actor, mode, !!this._only && !this._only.some(is));
        if (!cover)
            return;
        const f = win.get_frame_rect(), b = win.get_buffer_rect(), flat = win.is_fullscreen() || win.get_maximize_flags() !== 0;
        cover.left = Math.max(f.x - b.x, 0);
        cover.top = Math.max(f.y - b.y, 0);
        cover.right = f.x - b.x + f.width;
        cover.bottom = f.y - b.y + f.height;
        cover.radius = flat ? 0 : CORNER * St.ThemeContext.get_for_stage(global.stage).scale_factor;
    }

    // apart: it is not among the apps that Replay Buffer shows
    _cover(actor, mode, apart = false) {
        let cover = this._covers.get(actor);
        if (!mode && !apart) {
            if (cover) {
                actor.remove_effect(cover);
                this._covers.delete(actor);
            }
            return null;
        }
        if (!cover) {
            cover = create();
            this._covers.set(actor, cover);
            // around all other effects: the first one is the outermost
            const others = actor.get_effects();
            others.forEach(effect => actor.remove_effect(effect));
            [cover, ...others].forEach(effect => actor.add_effect(effect));
            actor.connectObject('destroy', () => this._covers.delete(actor), cover);
        }
        cover.mode = mode;
        cover.apart = apart;
        cover.color = STYLES[mode] === 'black' ? BLACK : BEHIND;
        return cover;
    }

    _sync() {
        for (const actor of this._units.keys())
            this._look(actor);
        for (const actor of this._notes.keys())
            this._note(actor);
        // while the old picture of the screen fades out, recordings show what is below it
        this._cover(Main.layoutManager.screenTransition, this._strict || this._only ? GONE : 0);
    }

    // a picture of a window for the screen itself, not for a recording
    trusted(take) {
        this._all.trusted = true;
        try {
            return take();
        } finally {
            this._all.trusted = false;
        }
    }

    // such a picture, or what lies behind a notification, is covered like the actor it belongs to
    like(actor, other) {
        const from = this._covers.get(other), to = this._cover(actor, from?.mode ?? 0, from?.apart);
        for (const key of to ? ['left', 'top', 'right', 'bottom', 'radius'] : [])
            to[key] = from[key];
    }

    // the glass below a notification goes with it
    vanish(glass, note) {
        this._beds.set(note, glass);
        glass.connectObject('destroy', () => this._beds.delete(note), this);
        this._note(note);
    }

    // ---- notifications
    _note(actor) {
        const cover = this._cover(actor, this._noteStyle(this._notes.get(actor)), !!this._only);
        if (this._beds.has(actor))
            this._cover(this._beds.get(actor), cover?.mode === GONE ? GONE : 0, cover?.apart);
        if (cover && actor.get_stage())
            cover.radius = actor.get_theme_node().get_border_radius(St.Corner.TOPLEFT) || CORNER;
    }

    _notice(actor, source) {
        if (!this._notes.has(actor))
            actor.connectObject('destroy', () => this._notes.delete(actor), 'style-changed', () => this._note(actor), this);
        this._notes.set(actor, bare(source.policy.id ?? ''));
        this._note(actor);
    }

    _hook(inject) {
        const self = this, list = Main.panel.statusArea.dateMenu._messageList._messageView;
        inject.overrideMethod(MessageTray.prototype, '_showNotification', original => function () {
            original.call(this);
            self._notice(this._banner, this._notification.source);
        });
        const group = ({child}) => child?.source && this._notice(child, child.source);
        list.connectObject('child-added', (_l, item) => group(item), this);
        list.get_children().forEach(group);
        inject.overrideMethod(WindowManager.prototype, '_prepareAnimationInfo', original => function (wm, actor, ...rest) {
            self.trusted(() => original.call(this, wm, actor, ...rest));
            const cover = self._covers.get(actor), {clone} = actor.__animationInfo;
            if (cover)
                self._cover(clone, cover.mode, cover.apart).radius = cover.radius;
        });
    }

    // the lock screen lists them in boxes of its own
    lockScreen({_notificationsBox: box}) {
        const show = box._showSource;
        box._showSource = (source, obj, into) => {
            show.call(box, source, obj, into);
            this._notice(into, source);
        };
        for (const [source, {sourceBox}] of box._sources)
            this._notice(sourceBox, source);
    }

    // Replay Buffer tells which picture is its own, for what is meant for it alone
    async ReplayAsync([node], call) {
        const owner = await Gio.DBus.session.call('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'GetNameOwner',
            new GLib.Variant('(s)', ['org.pharos.Replay']), null, Gio.DBusCallFlags.NONE, -1, null).catch(() => null);
        if (owner?.deepUnpack()[0] === call.get_sender())
            this._all.replay = node;
        // not the stream it should be: this GNOME is not the one we know
        if (this._all.replay === node)
            call.return_value(null);
        else
            call.return_dbus_error('org.pharos.Privacy.Unknown', 'this stream is not known');
    }

    destroy() {
        this._face.unexport();
        if (this._later)
            GLib.source_remove(this._later);
        this._settings.disconnectObject(this);
        this._replay.disconnectObject(this);
        for (const group of [global.window_group, global.top_window_group])
            group.disconnectObject(this);
        Shell.WindowTracker.get_default().disconnectObject(this);
        global.backend.get_remote_access_controller().disconnectObject(this);
        for (const actor of this._units.keys()) {
            actor.meta_window.disconnectObject(actor);
            actor.disconnectObject(this);
        }
        for (const actor of [...this._notes.keys(), ...this._beds.values(), Main.panel.statusArea.dateMenu._messageList._messageView])
            actor.disconnectObject(this);
        for (const [actor, cover] of this._covers) {
            actor.disconnectObject(cover);
            actor.remove_effect(cover);
        }
    }
}
