// Who sees the screen: one sign beside those of the microphone and the camera, whether it is recorded or shared, and
// whether all of it or a window. Who that is stands in the control centre (recorders.js). Replay Buffer has a sign of its
// own; as long as "hide-signs" is on, it brings out none of these.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const FACE = 'org.gnome.Mutter.ScreenCast', STREAMS = '/org/gnome/Mutter/ScreenCast/Stream';
const MOMENT = 500;     // ms until a recording that has just begun has told whose it is
// those that only show the level of the microphone, as in the shell itself, and Replay Buffer
const SILENT = ['org.gnome.VolumeControl', 'org.PulseAudio.pavucontrol', 'org.pharos.Replay'];

const ask = async (path, face, method, args = null) =>
    (await Gio.DBus.session.call(FACE, path, face, method, args, null, Gio.DBusCallFlags.NONE, -1, null)).recursiveUnpack();

export class Sharing {
    constructor() {
        this._shares = [];              // {handle, timer, seen, ours}, the oldest first
        this._settings = new Gio.Settings({schema_id: 'org.gnome.shell.extensions.pharos.replay'});
        this._settings.connectObject('changed::hide-signs', () => {
            this._sync();
            this._input?._sync();
        }, this);
        global.backend.get_remote_access_controller().connectObject('new-handle', (_c, handle) => this._begun(handle), this);
    }

    // the shell makes its signs a little after the start
    show({_remoteAccess: sign, _volumeInput: {_input: input}}) {
        this._sign = sign;
        this._stock = sign._indicator.icon_name;
        sign._indicator.icon_name = 'screen-shared-symbolic';
        sign._sync = () => this._sync();
        this._sync();
        this._input = input;
        input._shouldBeVisible = () => Object.getPrototypeOf(input)._shouldBeVisible.call(input) &&
            !(this.quiet && input._control.get_source_outputs().every(o => SILENT.includes(o.get_application_id())));
        input._sync();
    }

    get quiet() {
        return this._settings.get_boolean('hide-signs');
    }

    _begun(handle) {
        const share = {handle, seen: false, ours: false};
        this._shares.push(share);
        share.timer = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, MOMENT, () => {
            share.timer = 0;
            share.seen = true;
            this._sync();
        });
        handle.connectObject('stopped', () => {
            this._forget(share);
            this._shares.splice(this._shares.indexOf(share), 1);
            this._sync();
        }, this);
    }

    _forget({handle, timer}) {
        handle.disconnectObject(this);
        if (timer)
            GLib.source_remove(timer);
    }

    // Replay Buffer tells which picture it gets, 0: none. A new one belongs to the recording that has just begun.
    set own(node) {
        if (node && node !== this._own)
            (this._shares.findLast(({handle, ours}) => handle.is_recording && !ours) ?? {}).ours = true;
        this._own = node;
        this._sync();
    }

    _sync() {
        if (this._sign)
            this._sign._indicator.visible = this._shares.some(({seen, ours}) => seen && !(ours && this.quiet));
    }

    // Whether all of the screen or a window is seen. Mutter tells only the app itself which picture is whose, but they
    // begin one after the other, so they are matched by their order. serials: the pictures that PipeWire knows
    async kinds(serials) {
        this._order = serials.sort((a, b) => a - b);
        const [xml] = await ask(STREAMS, 'org.freedesktop.DBus.Introspectable', 'Introspect');
        const names = xml.match(/(?<=<node name="u)\d+/g) ?? [], kinds = {};
        if (names.length !== serials.length)
            return kinds;
        names.sort((a, b) => a - b);
        await Promise.all(names.map(async (name, n) => {
            const [about] = await ask(`${STREAMS}/u${name}`, 'org.freedesktop.DBus.Properties', 'Get', new GLib.Variant('(ss)', [`${FACE}.Stream`, 'Parameters']));
            kinds[serials[n]] = about['output-name'] ? 'screen' : 'window';
        }));
        return kinds;
    }

    // if it is not clear which one it is, all of them end
    stop(serial) {
        const shares = this._shares.length === this._order.length ? [this._shares[this._order.indexOf(serial)]] : this._shares.filter(({ours}) => !ours);
        shares.forEach(({handle}) => handle.stop());
    }

    destroy() {
        this._settings.disconnectObject(this);
        global.backend.get_remote_access_controller().disconnectObject(this);
        this._shares.forEach(share => this._forget(share));
        if (this._sign) {
            delete this._sign._sync;
            this._sign._indicator.icon_name = this._stock;
            this._sign._sync();
            delete this._input._shouldBeVisible;
            this._input._sync();
        }
    }
}
