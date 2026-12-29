// The question for the password: whoever has set up a fingerprint is asked for a touch, "Use Password…" brings the entry
// back. An empty answer makes /etc/pam.d/polkit-1 wait for the finger. GNOME's dialog stays what it is underneath.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const FPRINT = 'net.reactivated.Fprint';
const TRIES = 3;        // of pam_fprintd
const call = async (path, face, method, args = null) =>
    (await Gio.DBus.system.call(FPRINT, path, face, method, args, null, Gio.DBusCallFlags.NONE, -1, null)).recursiveUnpack()[0];

async function enrolled() {
    try {
        const reader = await call('/net/reactivated/Fprint/Manager', `${FPRINT}.Manager`, 'GetDefaultDevice');
        return (await call(reader, `${FPRINT}.Device`, 'ListEnrolledFingers', new GLib.Variant('(s)', ['']))).length > 0;
    } catch {
        return false;       // no reader, or no finger
    }
}

class Touch {
    constructor(dialog) {
        this._dialog = dialog;
        // fingers themselves are changed only with the password, and their window holds the reader
        const change = dialog.actionId === 'net.reactivated.fprint.device.enroll';
        if (change)     // fprintd asks in English
            dialog.contentLayout.get_first_child().description = _('Enter your password to change your fingerprints.');
        this._finger = !change && enrolled();
        this._wrong = 0;
        this._icon = new St.Icon({icon_name: 'auth-fingerprint-symbolic', style_class: 'pharos-touch', visible: false});
        const entry = dialog._passwordEntry;
        entry.get_parent().insert_child_below(this._icon, entry);
        this._other = dialog.addButton({label: _('Use Password…'), action: () => this._password()});
        this._other.hide();
        for (const name of ['Request', 'Completed', 'ShowError', 'ShowInfo']) {
            const stock = dialog[`_onSession${name}`];
            dialog[`_onSession${name}`] = (...args) => this[name](stock.bind(dialog), ...args);
        }
        // the first one has begun already
        const session = dialog._session;
        if (session) {
            session.disconnectObject(dialog);
            session.connectObject('completed', dialog._onSessionCompleted, 'request', dialog._onSessionRequest,
                'show-error', dialog._onSessionShowError, 'show-info', dialog._onSessionShowInfo, dialog);
        }
    }

    _show(touch) {
        this._touch = touch;
        this._icon.visible = this._other.visible = touch;
        this._dialog._okButton.visible = !touch;
    }

    _password() {
        const dialog = this._dialog;
        this._finger = false;
        dialog._errorMessageLabel.hide();
        dialog._infoMessageLabel.hide();
        dialog._nullMessageLabel.show();
        dialog._initiateSession();
    }

    async Request(stock, session, ...args) {
        const finger = await this._finger, dialog = this._dialog;
        if (dialog._session !== session)
            return;
        this._show(finger);
        if (!finger) {
            stock(session, ...args);
            return;
        }
        dialog._passwordEntry.hide();
        dialog._onSessionShowInfo(session);
        this._since = GLib.get_monotonic_time();
        session.response('');
    }

    // PAM speaks the language of the computer, not that of the account, and names the reader; so these are our words
    ShowInfo(stock, session, text) {
        if (this._touch) {
            // it says so again after each wrong one
            if (!this._dialog._errorMessageLabel.visible)
                stock(session, _('Touch the fingerprint reader.'));
        } else if (this._dialog._passwordEntry.visible && !this._dialog._passwordEntry.reactive) {
            session.cancel();       // the password was wrong, now PAM waits for a finger
        } else {
            stock(session, text);
        }
    }

    ShowError(stock, session, text) {
        if (this._touch)
            this._wrong++;
        stock(session, this._touch ? _('Not recognized. Try once more.') : text);
    }

    // PAM listens for half a minute only; the dialog goes on listening as long as it is there. After three wrong touches,
    // or when the reader gives up at once, the password it is.
    Completed(stock, session, gained) {
        if (!this._touch || gained)
            stock(session, gained);
        else if (this._wrong < TRIES && GLib.get_monotonic_time() - this._since > 5 * GLib.USEC_PER_SEC)
            this._dialog._initiateSession();
        else
            this._password();
    }
}

export class Touches {
    constructor() {
        // the agent makes its dialog first; while the screen is locked there is none
        this._agent = Main.componentManager._allComponents['polkitAgent'];
        this._agent.connectObject('initiate', () => this._agent._currentDialog && new Touch(this._agent._currentDialog), this);
    }

    destroy() {
        this._agent.disconnectObject(this);
    }
}
