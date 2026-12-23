// A new language needs a new session, and Settings does not say so on the Users page.
// Ask as soon as the account has another language than this session.
import AccountsService from 'gi://AccountsService';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GnomeDesktop from 'gi://GnomeDesktop?version=4.0';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';
import * as SystemActions from 'resource:///org/gnome/shell/misc/systemActions.js';

import {Signals} from './util.js';

// en_US.UTF-8 and en_US.utf8 are the same; sr_RS.UTF-8@latin is not sr_RS
const plain = name => (name ?? '').replace(/\.[^@]*/, '');
const full = name => name.replace(/(@.*)?$/, '.UTF-8$1');

export class Language {
    constructor() {
        this._now = plain(GLib.getenv('LC_ALL') || GLib.getenv('LC_MESSAGES') || GLib.getenv('LANG'));
        this._last = null;
        this._signals = new Signals();
        this._user = AccountsService.UserManager.get_default().get_user(GLib.get_user_name());
        this._signals.on(this._user, 'notify::is-loaded', () => this._start());
        this._signals.on(this._user, 'changed', () => this._check());
        this._start();
    }

    // what is chosen already when the session starts is not a change
    _start() {
        if (this._user.is_loaded)
            this._last ??= plain(this._user.get_language());
    }

    _check() {
        const next = this._last === null ? null : plain(this._user.get_language());
        if (!next || next === this._last)
            return;
        this._last = next;
        this._dialog?.close();
        if (next !== this._now)
            this._ask(next);
    }

    _ask(next) {
        const name = GnomeDesktop.get_language_from_locale(full(next), null) ?? next;
        const dialog = this._dialog = new ModalDialog.ModalDialog({styleClass: 'pharos-force', destroyOnClose: true});
        const text = new St.Label({
            text: _('Menus and apps will be shown in %s after a restart.').format(name),
            style_class: 'pharos-force-text',
        });
        text.clutter_text.set({line_wrap: true});
        dialog.contentLayout.add_child(new St.Label({text: _('Restart to change the language?'), style_class: 'pharos-force-title'}));
        dialog.contentLayout.add_child(text);
        dialog.setButtons([
            {label: _('Not Now'), key: Clutter.KEY_Escape, action: () => dialog.close()},
            {label: _('Restart…'), default: true, action: () => {
                dialog.close();
                SystemActions.getDefault().activateRestart();
            }},
        ]);
        dialog.connect('destroy', () => {
            if (this._dialog === dialog)
                this._dialog = null;
        });
        dialog.open();
    }

    destroy() {
        this._dialog?.close();
        this._signals.clear();
    }
}
