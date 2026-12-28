// Automatic brightness: the screen of the computer itself follows the light around it (desktop@pharos/lux.js), slowly, and
// learns from each time somebody sets it by hand. It takes the place of GNOME's, which is locked in update.sh. It lives
// here because this also runs while the screen is locked.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {Judge, learnt, lightSensor, power, seen, wanted} from '../desktop@pharos/lux.js';

const CALM = 2, ALERT = 1;              // seconds between two readings: while nothing changes, and until it is decided
const FRAME = 33;                       // milliseconds between two steps of a change
const UP = .1, DOWN = .06;              // so much in a second, of what the eye sees
const LONGEST = 5;                      // more, if it would take longer than these seconds
const DISPLAY = 'org.gnome.Mutter.DisplayConfig';

class Ambient {
    constructor(read) {
        this._read = read;
        this._settings = new Gio.Settings({schema_id: 'org.gnome.shell.extensions.pharos'});
        this._manager = Main.brightnessManager;
        this._monitors = global.backend.get_monitor_manager();
        this._lit = true;
        this._settings.connectObject('changed::auto-brightness', () => this._decide(), this);
        this._manager.connectObject('changed', () => this._decide(), 'user-update', () => this._byHand(), this);
        this._monitors.connectObject('power-save-mode-changed', () => this._power().catch(logError), this);
        this._decide();
    }

    // the brightness of the screen of the computer itself; there is none while it is closed
    get _scale() {
        for (const [monitor, scale] of this._manager._monitorScales) {
            if (monitor.get_monitors().some(m => m.is_builtin()))
                return scale;
        }
        return null;
    }

    async _power() {
        const answer = await Gio.DBus.session.call(DISPLAY, '/org/gnome/Mutter/DisplayConfig', 'org.freedesktop.DBus.Properties', 'Get',
            new GLib.Variant('(ss)', [DISPLAY, 'PowerSaveMode']), null, Gio.DBusCallFlags.NONE, -1, null);
        this._lit = answer.recursiveUnpack()[0] === 0;
        this._decide();
    }

    _decide() {
        const on = !!this._settings && this._lit && this._settings.get_boolean('auto-brightness') && !!this._scale;
        if (on === !!this._stop)
            return;
        if (on) {
            this._stop = new Gio.Cancellable();
            this._judge = new Judge();
            this._value = this._scale.value;
            this._look(this._stop).catch(logError);
        } else {
            this._stop.cancel();
            this._rest();
            if (this._next)
                GLib.source_remove(this._next);
            this._stop = this._judge = this._next = this._wish = null;
        }
    }

    async _look(stop) {
        let lux = NaN;
        try {
            this._read ??= lightSensor();
            lux = await this._read?.(stop);
        } catch {
            this._read = null;      // after a sleep it may be back under another name
        }
        if (stop.is_cancelled())
            return;
        const changed = this._judge.see(lux);
        if (this._wish && this._judge.light !== null)
            this._learn();
        else if (changed)
            this._go(wanted(this._curve, this._judge.light));
        this._next = GLib.timeout_add_seconds_once(GLib.PRIORITY_DEFAULT, this._judge.sure && !this._wish ? CALM : ALERT, () => {
            this._next = null;
            this._look(stop).catch(logError);
        });
    }

    get _curve() {
        return this._settings.get_value('brightness-curve').deepUnpack();
    }

    // somebody moves the slider or presses the keys: from now on it is as they want it
    _byHand() {
        const value = this._scale?.value;
        if (!this._stop || value === this._value)
            return;
        this._rest();
        this._value = value;
        this._wish = {value, still: false};
    }

    // once the hand is still
    _learn() {
        const {value, still} = this._wish;
        if (!still) {
            this._wish.still = true;
            return;
        }
        this._wish = null;
        this._settings.set_value('brightness-curve', new GLib.Variant('ad', learnt(this._curve, this._judge.light, seen(value))));
    }

    _go(goal) {
        this._rest();
        let now = seen(this._scale.value);
        const way = goal - now, step = Math.sign(way) * Math.max(way > 0 ? UP : DOWN, Math.abs(way) / LONGEST) * FRAME / 1000;
        this._fade = GLib.timeout_add(GLib.PRIORITY_DEFAULT, FRAME, () => {
            const there = Math.abs(goal - now) <= Math.abs(step);
            now = there ? goal : now + step;
            this._set(power(now));
            if (there)
                this._fade = null;
            return !there;
        });
    }

    _rest() {
        if (this._fade)
            GLib.source_remove(this._fade);
        this._fade = null;
    }

    // the way the manager does it for a slider, without the picture on the screen and without a word that it was a person
    _set(value) {
        const {_manager: manager, _scale: scale} = this;
        manager._inhibitUpdates = true;
        scale.value = value;
        manager._inhibitUpdates = false;
        scale._scaleChanged = true;
        manager._sync({showOSD: false});
        this._value = scale.value;
    }

    destroy() {
        this._settings.disconnectObject(this);
        this._manager.disconnectObject(this);
        this._monitors.disconnectObject(this);
        this._settings = null;
        this._decide();
    }
}

// returns what ends it; nothing runs in a computer without a sensor
export function followLight() {
    const read = lightSensor(), ambient = read && new Ambient(read);
    return () => ambient?.destroy();
}
