// The line at the top of the control centre that is there only while something uses the microphone or the camera. A press
// opens it: who it is, and a button that ends it. Who hears the microphone is told by sound/sound.lua; an app that
// takes the camera without PipeWire is found by the files it has open. Both are asked only while the line can be seen.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';

import {Board} from './mixer.js';
import {appOf, family, run} from './util.js';

const {CENTER} = Clutter.ActorAlign;
const {VERTICAL} = Clutter.Orientation;
const SIGNS = {mic: 'audio-input-microphone-symbolic', camera: 'camera-web-symbolic'};
const REPLAY = 'pharos-replay';     // as sound.lua calls it
const HOLDERS = ['sh', '-c', 'exec find /proc/[0-9]*/fd -maxdepth 1 -lname "/dev/video*" -printf "%h\\n"'];
const PATIENCE = 2000;      // ms an app gets to close its windows

Gio._promisify(Gio.Subprocess.prototype, 'communicate_utf8_async');

const sign = what => new St.Icon({icon_name: SIGNS[what], style_class: 'pharos-recorders-sign', y_align: CENTER});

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
    constructor(quick) {
        this._heard = [];
        this._seen = [];
        this._open = false;
        this.actor = new St.BoxLayout({style_class: 'pharos-recorders', orientation: VERTICAL});
        const line = new St.BoxLayout({style_class: 'pharos-recorders-line', x_expand: true});
        this._signs = {mic: sign('mic'), camera: sign('camera')};
        this._names = words('pharos-pill-name');
        this._arrow = new St.Icon({style_class: 'pharos-recorders-arrow', y_align: CENTER});
        for (const part of [this._signs.mic, this._signs.camera, this._names, this._arrow])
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
        this.actor.visible = this._signs.mic.visible || this._signs.camera.visible;

        const board = new Board(key => {
            if (key === 'recorders') {
                this._heard = board.recorders;
                this._draw();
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
        const users = new Map();
        for (const {id, name, pid, mic, camera} of [...this._heard, ...this._seen]) {
            const app = id === REPLAY ? null : appOf(id, name, pid), key = app?.get_id() ?? id;
            const user = users.get(key) ?? {id, app, pid, name: id === REPLAY ? 'Replay Buffer' : app?.get_name() ?? name};
            users.set(key, {...user, mic: mic || user.mic, camera: camera || user.camera});
        }
        const list = [...users.values()];
        for (const what of Object.keys(SIGNS))
            this._signs[what].visible = list.some(user => user[what]);
        this.actor.visible = list.length > 0;
        this._names.text = this._head.accessible_name = new Intl.ListFormat().format(list.map(({name}) => name));
        this._rows.destroy_all_children();
        list.forEach(user => this._rows.add_child(this._row(user)));
    }

    _row(user) {
        const {id, app, name} = user, row = new St.BoxLayout({style_class: 'pharos-recorders-line'}), label = words('pharos-recorders-name');
        const picture = id === REPLAY ? new St.Icon({icon_name: 'pharos-replay-symbolic', icon_size: 20})
            : app?.create_icon_texture(20) ?? new St.Icon({icon_name: 'application-x-executable-symbolic', icon_size: 20});
        const key = new St.Button({
            label: id === REPLAY ? _('Turn Off') : _('Quit'), accessible_name: id === REPLAY ? _('Turn Off Replay Buffer') : _('Quit %s').format(name),
            style_class: 'pharos-control-key', can_focus: true, y_align: CENTER,
        });
        key.connect('clicked', () => {
            key.reactive = false;
            this._quit(user);
        });
        label.text = name;
        picture.y_align = CENTER;
        for (const part of [picture, label, ...Object.keys(SIGNS).filter(what => user[what]).map(sign), key])
            row.add_child(part);
        return row;
    }

    // First as from the dock, so that an app can ask about unsaved work. Some only hide then and go on listening.
    _quit(user) {
        const {id, app, pid} = user;
        if (id === REPLAY) {
            new Gio.Settings({schema_id: 'org.gnome.shell.extensions.pharos.replay'}).set_boolean('enabled', false);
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
