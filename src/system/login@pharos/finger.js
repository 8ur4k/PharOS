// The login screen wants the password, as on a Mac that was just switched on; a finger works from then on. Whoever touches
// the reader all the same is told so. Whatever the reader says here opens nothing.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {MessageType} from 'resource:///org/gnome/shell/gdm/userVerifier.js';

import {_} from './front.js';

const FPRINT = 'net.reactivated.Fprint', DEVICE = `${FPRINT}.Device`;

const call = (path, face, method, text = null) => new Promise((ok, no) => Gio.DBus.system.call(FPRINT, path, face, method,
    text === null ? null : new GLib.Variant('(s)', [text]), null, Gio.DBusCallFlags.NONE, -1, null, (bus, res) => {
        try {
            ok(bus.call_finish(res).recursiveUnpack());
        } catch (e) {
            no(e);
        }
    }));

// returns what ends it
export function answerTouch(dialog) {
    const prompt = dialog._authPrompt, bus = Gio.DBus.system;
    let now = null, work = Promise.resolve();       // one after the other: the prompt begins anew while the reader still answers
    const then = f => (work = work.then(f).catch(e => {
        stop();
        // no reader, or no finger of this person
        if (!['NoSuchDevice', 'NoEnrolledPrints'].some(name => Gio.DBusError.get_remote_error(e) === `${FPRINT}.Error.${name}`))
            logError(e, 'PharOS');
    }));
    const stop = () => {
        const old = now;
        now = null;
        if (old) {
            then(async () => {
                if (old.id)
                    bus.signal_unsubscribe(old.id);
                if (old.path)
                    await call(old.path, DEVICE, 'Release').catch(() => {});        // it was pulled out
            });
        }
    };
    const start = () => {
        const user = dialog._user;
        if (now || !user || user.is_logged_in())        // who is logged in already can come back with a finger
            return;
        const mine = now = {};
        const look = () => now === mine ? call(mine.path, DEVICE, 'VerifyStart', 'any') : null;
        then(async () => {
            if (now !== mine)
                return;
            const [path] = await call('/net/reactivated/Fprint/Manager', `${FPRINT}.Manager`, 'GetDefaultDevice');
            await call(path, DEVICE, 'Claim', user.user_name);
            mine.path = path;
            mine.id = bus.signal_subscribe(FPRINT, DEVICE, 'VerifyStatus', path, null, Gio.DBusSignalFlags.NONE, (...signal) => {
                const [result, over] = signal[5].deepUnpack();
                if (now !== mine)
                    return;
                if (over && !['verify-match', 'verify-no-match'].includes(result)) {
                    stop();
                    return;
                }
                // what GNOME says at that moment, such as a wrong password, stays
                if (!prompt._userVerifier.hasPendingMessages)
                    prompt.setMessage(_('Your password is needed for the first login. After that, your fingerprint is enough.'), MessageType.HINT);
                if (over)
                    then(() => now === mine ? call(path, DEVICE, 'VerifyStop').then(look) : null);
            });
            await look();
        });
    };
    prompt.connectObject('prompted', start, 'reset', stop, dialog);
    return stop;
}
