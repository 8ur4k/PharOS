// PharOS Connect: on mains power this computer does not go to sleep by itself while one of its computers is there, so that
// the mouse can come over at any time. The screen turns off as always. It lives here because this also runs while the
// screen is locked.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {CONNECT, listen, whileConnecting} from '../desktop@pharos/link.js';

const SUSPEND = 4;      // what gnome-session keeps from happening

const session = (method, parameters) => Gio.DBus.session.call('org.gnome.SessionManager', '/org/gnome/SessionManager', 'org.gnome.SessionManager',
    method, parameters, null, Gio.DBusCallFlags.NONE, -1, null);

class Awake {
    constructor() {
        // the line to the service lives as long as this
        this._life = new St.Widget();
        this._power = Gio.DBusProxy.new_for_bus_sync(Gio.BusType.SYSTEM, Gio.DBusProxyFlags.NONE, null,
            'org.freedesktop.UPower', '/org/freedesktop/UPower', 'org.freedesktop.UPower', null);
        this._power.connectObject('g-properties-changed', () => this._decide(), this._life);
        let company = false;
        listen(CONNECT, this._life, {
            on: () => (company = false),
            awake: wished => (this._wished = wished === '1'),
            peer: (_id, _kind, online) => (company ||= online === '1'),
            '.': () => {
                this._company = company;
                this._decide();
            },
        }, undefined, 'listen');
    }

    _decide() {
        const stay = this._wished && this._company && !this._power.get_cached_property('OnBattery')?.unpack();
        if (stay && !this._asked)
            this._asked = session('Inhibit', new GLib.Variant('(susu)', ['PharOS Connect', 0, 'another computer uses this one', SUSPEND]));
        else if (!stay)
            this._sleep();
    }

    _sleep() {
        this._asked?.then(answer => session('Uninhibit', answer)).catch(e => logError(e, 'PharOS'));
        this._asked = null;
    }

    destroy() {
        this._life.destroy();
        this._sleep();
    }
}

// returns what ends it
export function stayAwake() {
    let awake = null;
    const end = () => {
        awake?.destroy();
        awake = null;
    };
    const monitor = whileConnecting(() => (awake ??= new Awake()), end);
    return () => {
        monitor.cancel();
        end();
    };
}
