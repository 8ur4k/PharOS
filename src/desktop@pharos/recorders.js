// The line at the top of the control centre that is there only while something uses the microphone or the camera or sees
// the screen. A press opens it: who it is, and a button that ends it. Who hears the microphone or gets the screen is told
// by sound/sound.lua; an app that takes the camera without PipeWire is found by the files it has open. Both are asked
// only while the line can be seen.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {CONNECT, listen} from './link.js';
import {Board} from './mixer.js';
import {appOf, family, run} from './util.js';

const {CENTER} = Clutter.ActorAlign;
const {VERTICAL} = Clutter.Orientation;
const SIGNS = {mic: 'audio-input-microphone-symbolic', camera: 'camera-web-symbolic', screen: 'screen-shared-symbolic'};
const REPLAY = 'pharos-replay', OTHER = 'pharos-connect ';       // as sound.lua calls them; a linked computer, with its name
const HOLDERS = ['sh', '-c', 'exec find /proc/[0-9]*/fd -maxdepth 1 -lname "/dev/video*" -printf "%h\\n"'];
const RECORDER = '/usr/share/gnome-shell/org.gnome.Shell.Screencast';     // records for the shell
const PATIENCE = 2000;      // ms an app gets to close its windows

Gio._promisify(Gio.Subprocess.prototype, 'communicate_utf8_async');

const sign = what => new St.Icon({icon_name: SIGNS[what], style_class: 'pharos-recorders-sign', y_align: CENTER});

function isRecorder(pid) {
    try {
        return new TextDecoder().decode(GLib.file_get_contents(`/proc/${pid}/cmdline`)[1]).includes(RECORDER);
    } catch {
        return false;       // it has ended
    }
}

function words(style_class) {
    const label = new St.Label({style_class, x_expand: true, y_align: CENTER});
    label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
    return label;
}

function end({app, pid}) {
    if (app?.get_app_info().has_key('X-Flatpak')) {
        run('systemctl', '--user', 'stop', `app-flatpak-${app.get_id().replace(/\.desktop$/, '').replaceAll('-', '\\x2d')}-*.scope`);
        return;
    }
    // the sound is often in the hands of a helper, which would only be started again
    const line = family(pid), stranger = line.findIndex(({name}) => name !== line[0].name);
    const main = line.at(stranger < 0 ? -1 : stranger - 1);
    if (main)
        run('kill', `${main.pid}`);
}

export class Recorders {
    // sharing: knows what of the screen is seen, and ends it
    constructor(quick, sharing) {
        this._sharing = sharing;
        this._heard = [];
        this._seen = [];
        this._kinds = {};
        this._open = false;
        this.actor = new St.BoxLayout({style_class: 'pharos-recorders', orientation: VERTICAL});
        const line = new St.BoxLayout({style_class: 'pharos-recorders-line', x_expand: true});
        this._signs = {mic: sign('mic'), camera: sign('camera'), screen: sign('screen')};
        this._names = words('pharos-pill-name');
        this._arrow = new St.Icon({style_class: 'pharos-recorders-arrow', y_align: CENTER});
        for (const part of [...Object.values(this._signs), this._names, this._arrow])
            line.add_child(part);
        this._head = new St.Button({style_class: 'pharos-recorders-head', child: line, x_expand: true, can_focus: true});
        this._head.connect('clicked', () => {
            this._open = !this._open;
            this._unfold();
        });
        this._rows = new St.BoxLayout({style_class: 'pharos-recorders-rows', orientation: VERTICAL});
        this.actor.add_child(this._head);
        this.actor.add_child(this._rows);
        this._unfold();
        // the signs of the shell know at once that there is somebody, so nothing below has to move when the names come
        this._signs.mic.visible = quick._volumeInput.visible;
        this._signs.camera.visible = quick._camera.visible;
        this._signs.screen.visible = quick._remoteAccess.visible;
        this.actor.visible = Object.values(this._signs).some(s => s.visible);

        const board = new Board(key => {
            if (key === 'recorders') {
                this._heard = board.recorders;
                this._draw();
                this._know().catch(e => logError(e, 'PharOS'));
            }
        });
        this.actor.connect('destroy', () => {
            this._gone = true;
            board.close();
        });
        this._look();
    }

    // who has a camera open
    _look() {
        if (!this._gone && GLib.file_test('/dev/v4l', GLib.FileTest.IS_DIR))
            this._search().catch(e => logError(e, 'PharOS'));
    }

    async _know() {
        const screens = this._heard.flatMap(user => user.screens ?? []);
        if (!screens.length)
            return;
        // while one begins or ends nothing new can be told, and what is known stays true
        const kinds = await this._sharing.kinds(screens);
        Object.assign(this._kinds, kinds);
        if (!this._gone)
            this._draw();
    }

    async _search() {
        const [found] = await Gio.Subprocess.new(HOLDERS, Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE).communicate_utf8_async(null, null);
        if (this._gone)
            return;
        this._seen = [...new Set(found.match(/\d+(?=\/fd)/g))].flatMap(pid => {
            const name = family(+pid)[0]?.name;
            // these hold it for others, who are told of by sound.lua
            return !name || ['pipewire', 'wireplumber'].includes(name) ? [] : [{id: name, name, pid: +pid, camera: true}];
        });
        this._draw();
    }

    _draw() {
        const users = new Map(), {quiet} = this._sharing;
        for (const {id, name, pid, mic, camera, screens = []} of [...this._heard, ...this._seen]) {
            if (id === REPLAY && quiet)
                continue;
            const recorder = screens.length > 0 && isRecorder(pid), app = id === REPLAY || id.startsWith(OTHER) || recorder ? null : appOf(id, name, pid), key = app?.get_id() ?? id;
            const user = users.get(key) ?? {id, app, pid, recorder, name: id === REPLAY ? 'Replay Buffer' : recorder ? _('Screen Recording') : app?.get_name() ?? name};
            if (id !== REPLAY) {
                // a line for each, because that is what can be ended
                for (const serial of screens)
                    users.set(serial, {...user, serial, screen: true});
            }
            if (mic || camera || id === REPLAY)
                users.set(key, {...user, mic: mic || user.mic, camera: camera || user.camera, screen: id === REPLAY && screens.length > 0});
        }
        const list = [...users.values()];
        for (const what of Object.keys(SIGNS))
            this._signs[what].visible = list.some(user => user[what]);
        this.actor.visible = list.length > 0;
        this._names.text = this._head.accessible_name = new Intl.ListFormat().format(new Set(list.map(({name}) => name)));
        this._rows.destroy_all_children();
        list.forEach(user => this._rows.add_child(this._row(user)));
    }

    _row(user) {
        const {id, app, name, serial, recorder} = user, other = id.startsWith(OTHER), off = id === REPLAY || other, row = new St.BoxLayout({style_class: 'pharos-recorders-line'});
        const label = new St.BoxLayout({orientation: VERTICAL, x_expand: true, y_align: CENTER}), title = words('pharos-recorders-name');
        // a chosen part of the screen looks like a window to those who ask, and only the shell itself records one
        const about = other ? 'PharOS Connect' : {screen: _('Entire Screen'), window: recorder ? null : _('Window')}[this._kinds[serial]];
        const picture = id === REPLAY ? new St.Icon({icon_name: 'pharos-replay-symbolic', icon_size: 20})
            : app?.create_icon_texture(20) ?? new St.Icon({icon_name: other ? 'computer-symbolic' : recorder ? 'media-record-symbolic' : 'application-x-executable-symbolic', icon_size: 20});
        const key = new St.Button({
            label: serial ? _('Stop') : off ? _('Turn Off') : _('Quit'),
            accessible_name: serial ? `${_('Stop')}, ${name}` : other ? `${_('Turn Off')}, ${name}` : id === REPLAY ? _('Turn Off Replay Buffer') : _('Quit %s').format(name),
            style_class: 'pharos-control-key', can_focus: true, y_align: CENTER,
        });
        key.connect('clicked', () => {
            key.reactive = false;
            if (recorder)
                Main.screenshotUI.stopScreencast();
            else if (serial)
                this._sharing.stop(serial);
            else
                this._quit(user);
        });
        title.text = name;
        label.add_child(title);
        if (about) {
            const detail = words('pharos-pill-state');
            detail.text = about;
            label.add_child(detail);
        }
        picture.y_align = CENTER;
        for (const part of [picture, label, ...Object.keys(SIGNS).filter(what => user[what]).map(sign), key])
            row.add_child(part);
        return row;
    }

    // First as from the dock, so that an app can ask about unsaved work. Some only hide then and go on listening.
    _quit(user) {
        const {id, app, pid, mic, camera} = user;
        if (id === REPLAY) {
            new Gio.Settings({schema_id: 'org.gnome.shell.extensions.pharos.replay'}).set_boolean('enabled', false);
            return;
        }
        if (id.startsWith(OTHER)) {
            listen(CONNECT, this.actor, {}, () => {}, [mic && 'set microphone 0', camera && 'set camera 0'].filter(Boolean).join('\n'));
            return;
        }
        if (app?.get_n_windows())
            app.request_quit();
        else
            end(user);
        GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, PATIENCE, () => {
            if (!app?.get_n_windows() && family(pid).length)
                end(user);
            if (!this._gone)
                this._draw();
            this._look();
        });
    }

    _unfold() {
        this._rows.visible = this._open;
        this._arrow.icon_name = this._open ? 'pan-down-symbolic' : 'pan-end-symbolic';
    }
}
