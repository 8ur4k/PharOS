#!/usr/bin/gjs -m
// PharOS Password: sets, changes or removes the password of your own account.
// The system's accounts service asks who you are. The password is never written anywhere;
// it is hashed on this computer and handed to that service only.
import Act from 'gi://AccountsService';
import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import Gettext from 'gettext';

Gettext.bindtextdomain('pharos', GLib.build_filenamev([GLib.path_get_dirname(import.meta.url.slice(7)), 'locale']));
const _ = text => Gettext.dgettext('pharos', text);

const NAME = 'org.freedesktop.Accounts', USER = 'org.freedesktop.Accounts.User';
const REGULAR = 0, NONE = 2, SHORTEST = 8;

const call = (path, iface, method, args) => new Promise((ok, no) => {
    Gio.DBus.system.call(NAME, path, iface, method, args, null,
        Gio.DBusCallFlags.ALLOW_INTERACTIVE_AUTHORIZATION, 180000, null, (c, r) => {
            try {
                ok(c.call_finish(r).recursiveUnpack());
            } catch (e) {
                no(e);
            }
        });
});

// null: fine, otherwise what to tell the user
function weakness(text, user) {
    const low = text.toLowerCase();
    if ([...text].length < SHORTEST)
        return _('Use at least %d characters').replace('%d', SHORTEST);
    if (user.length > 2 && low.includes(user.toLowerCase()))
        return _('Don’t use your user name in the password');
    if (new Set(low).size < 5)
        return _('This password is easy to guess. Use a wider mix of characters');
    if (/^\d+$/.test(text))
        return _('Add letters. A password of digits alone is easy to guess');
    if (/^(password|parola|sifre|\u015fifre|qwerty|12345|abcdef|asdfgh)/.test(low))
        return _('This password is very common. Choose another one');
    return null;
}

class Window {
    constructor(app) {
        this.name = GLib.get_user_name();
        this.page = new Adw.PreferencesPage();
        this.toasts = new Adw.ToastOverlay({child: this.page});
        this.banner = new Adw.Banner({title: _('This account has no password. Anyone who turns on this computer can use it.')});
        const view = new Adw.ToolbarView({content: this.toasts});
        view.add_top_bar(new Adw.HeaderBar());
        view.add_top_bar(this.banner);
        this.win = new Adw.ApplicationWindow({
            application: app, title: _('Password'), content: view,
            default_width: 500, default_height: 470, width_request: 360, height_request: 300,
        });

        // without a password
        this.make = new Adw.PreferencesGroup({title: _('Set a new password')});
        this.first = new Adw.PasswordEntryRow({title: _('New password')});
        this.second = new Adw.PasswordEntryRow({title: _('Verify new password')});
        this.make.add(this.first);
        this.make.add(this.second);
        this.hint = new Gtk.Label({xalign: 0, wrap: true, margin_top: 10, margin_start: 12, css_classes: ['caption']});
        this.make.add(this.hint);
        this.save = new Gtk.Button({label: _('Set Password'), halign: Gtk.Align.CENTER, margin_top: 18, css_classes: ['suggested-action', 'pill']});
        this.make.add(this.save);
        for (const r of [this.first, this.second]) {
            r.connect('changed', () => this.check());
            r.connect('entry-activated', () => (r === this.first ? this.second.grab_focus() : this.set().catch(logError)));
        }
        this.save.connect('clicked', () => this.set().catch(logError));

        // with a password
        this.change = new Adw.PreferencesGroup({title: _('Your account is protected with a password')});
        const row = new Adw.ActionRow({title: _('Change password'), subtitle: _('Opens the Users page in Settings'), activatable: true});
        row.add_suffix(new Gtk.Image({icon_name: 'go-next-symbolic'}));
        row.connect('activated', () => Gio.Subprocess.new(['gnome-control-center', 'system', 'users'], 0));
        this.change.add(row);
        this.drop = new Adw.PreferencesGroup({
            title: _('For development'),
            description: _('Without a password, anyone can use this computer, and apps can get administrator access without asking. Set a password again when you’re done.'),
        });
        const remove = new Adw.ButtonRow({title: _('Remove password…')});
        remove.add_css_class('destructive-action');
        remove.connect('activated', () => this.ask());
        this.drop.add(remove);

        for (const g of [this.make, this.change, this.drop]) {
            g.visible = false;
            this.page.add(g);
        }
        this.win.present();
        this.load().catch(e => this.fail(_('Your account information couldn’t be loaded'), e));
    }

    async load() {
        [this.path] = await call('/org/freedesktop/Accounts', NAME, 'FindUserByName', new GLib.Variant('(s)', [this.name]));
        this.user = Act.UserManager.get_default().get_user(this.name);
        if (!this.user.is_loaded) {
            await new Promise(ok => {
                const id = this.user.connect('notify::is-loaded', () => {
                    this.user.disconnect(id);
                    ok();
                });
            });
        }
        await this.refresh();
    }

    async read(what) {
        const [v] = await call(this.path, 'org.freedesktop.DBus.Properties', 'Get', new GLib.Variant('(ss)', [USER, what]));
        return v;
    }

    mode() {
        return this.read('PasswordMode');
    }

    async refresh() {
        const none = await this.mode() === NONE;
        this.banner.revealed = none;
        this.make.visible = none;
        this.change.visible = this.drop.visible = !none;
        if (none) {
            this.first.text = this.second.text = '';
            this.check();
            this.first.grab_focus();
        }
    }

    check() {
        const a = this.first.text, b = this.second.text;
        const weak = a ? weakness(a, this.name) : _('Use at least %d characters').replace('%d', SHORTEST);
        const text = weak ?? (b && a !== b ? _('The passwords don’t match') : b ? _('The passwords match') : _('Enter the password again to verify it'));
        this.good = !weak && a === b;
        this.hint.label = text;
        this.hint.css_classes = ['caption', this.good ? 'success' : a && (weak || b) ? 'error' : 'dim-label'];
        this.save.sensitive = this.good && !this.busy;
    }

    async set() {
        if (!this.good || this.busy)
            return;
        this.busy = true;
        this.save.sensitive = this.first.sensitive = this.second.sensitive = false;
        try {
            const text = this.first.text;
            // with automatic login on, nobody would ever be asked: that goes off first
            if (await this.read('AutomaticLogin'))
                await call(this.path, USER, 'SetAutomaticLogin', new GLib.Variant('(b)', [false]));
            // the system may ask for permission here; if it is refused nothing changes
            this.user.set_password(text, '');
            for (let i = 0; i < 20 && await this.mode() !== REGULAR; i++)
                await new Promise(ok => GLib.timeout_add(0, 150, () => (ok(), false)));
            if (await this.mode() !== REGULAR)
                throw new Error('the password was not saved');
            this.say(_('Your password was set. You’ll need it the next time you log in.'));
        } catch (e) {
            this.fail(_('The password couldn’t be set. Your account still has no password.'), e);
        }
        this.busy = false;
        this.first.sensitive = this.second.sensitive = true;
        this.first.text = this.second.text = '';
        await this.refresh();
    }

    ask() {
        const d = new Adw.AlertDialog({
            heading: _('Remove the password?'),
            body: _('Your account will have no password. Enter your current password to confirm.'),
            default_response: 'no', close_response: 'no',
        });
        d.add_response('no', _('Cancel'));
        d.add_response('yes', _('Remove'));
        d.set_response_appearance('yes', Adw.ResponseAppearance.DESTRUCTIVE);
        d.connect('response', async (_d, id) => {
            if (id !== 'yes')
                return;
            try {
                await call(this.path, USER, 'SetPasswordMode', new GLib.Variant('(i)', [NONE]));
                this.say(_('Password removed'));
            } catch (e) {
                this.fail(_('The password couldn’t be removed. Your current password still works.'), e);
            }
            this.refresh().catch(logError);
        });
        d.present(this.win);
    }

    say(title) {
        this.toasts.add_toast(new Adw.Toast({title, timeout: 6}));
    }

    fail(title, e) {
        printerr(`password: ${e.message}`);
        this.say(title);
    }
}

const app = new Adw.Application({application_id: 'org.pharos.Password'});
app.connect('activate', () => app.active_window ? app.active_window.present() : new Window(app));
await app.runAsync([]);
