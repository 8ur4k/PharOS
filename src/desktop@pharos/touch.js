// The question for the password, laid out as on a Mac: one sign, what it is about, the buttons below each other. Whoever has
// set up a fingerprint is asked for a touch, "Use Password…" brings the entry back. An empty answer makes
// /etc/pam.d/polkit-1 wait for the finger. GNOME's dialog stays what it is underneath.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {Extension, gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import {wiggle} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const FPRINT = 'net.reactivated.Fprint';
const TRIES = 3;        // of pam_fprintd
const picture = name => new Gio.FileIcon({file: Extension.lookupByURL(import.meta.url).dir.get_child('img').get_child(`${name}.svg`)});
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
        this._sign = new St.Icon({gicon: picture('lock'), style_class: 'pharos-ask-sign', x_align: Clutter.ActorAlign.CENTER});
        dialog.contentLayout.insert_child_at_index(this._sign, 0);
        dialog.dialogLayout._dialog.add_style_class_name('pharos-ask');
        dialog._userAvatar.hide();
        this._other = dialog.addButton({label: _('Use Password…'), action: () => this._password()});
        this._other.hide();
        dialog.buttonLayout.layout_manager.set({orientation: Clutter.Orientation.VERTICAL, spacing: 8});
        dialog.buttonLayout.set_child_above_sibling(dialog._cancelButton, null);
        for (const button of [dialog._okButton, this._other])
            button.add_style_pseudo_class('default');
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
        this._sign.gicon = picture(touch ? 'touch' : 'lock');
        this._other.visible = touch;
        this._dialog._okButton.visible = this._dialog._userLabel.get_parent().visible = !touch;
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
        // GNOME would soon put the dialog back to "Cancel"
        if (dialog._sessionRequestTimeoutId) {
            GLib.source_remove(dialog._sessionRequestTimeoutId);
            dialog._sessionRequestTimeoutId = 0;
        }
        dialog._passwordEntry.hide();
        dialog._onSessionShowInfo(session);
        this._other.grab_key_focus();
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
        if (this._touch) {
            this._wrong++;
            wiggle(this._sign);
        }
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
