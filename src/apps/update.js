#!/usr/bin/gjs -m
// PharOS Software Update: finds the newest release on GitHub and newer packages of the system
// underneath, and has /usr/local/libexec/pharos/update check and install them. It does not need
// the PharOS desktop, so a faulty version can still be replaced by the next one.
import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import Soup from 'gi://Soup?version=3.0';
import Gettext from 'gettext';

Gettext.bindtextdomain('pharos', '/usr/share/pharos/locale');
const _ = text => Gettext.dgettext('pharos', text);

Gio._promisify(Soup.Session.prototype, 'send_async', 'send_finish');
Gio._promisify(Gio.InputStream.prototype, 'read_bytes_async');
Gio._promisify(Gio.Subprocess.prototype, 'wait_async');

const SITE = 'https://github.com/8ur4k/PharOS/releases';
const INSTALLED = '/usr/share/pharos/version';
const SEEN = GLib.build_filenamev([GLib.get_user_cache_dir(), 'pharos-updates-seen']);
const FOLDER = GLib.build_filenamev([GLib.get_user_runtime_dir(), 'pharos-update']);
const http = new Soup.Session({timeout: 30});

const read = path => new TextDecoder().decode(GLib.file_get_contents(path)[1]);
const installed = () => read(INSTALLED).trim();

// saves an address as a file in FOLDER; "step" hears how many bytes are there
async function download(url, name, step = () => {}) {
    const message = Soup.Message.new('GET', url);
    const from = await http.send_async(message, GLib.PRIORITY_DEFAULT, null);
    try {
        if (message.status_code !== 200)
            throw new Error(`${url}: ${message.status_code}`);
        GLib.mkdir_with_parents(FOLDER, 0o700);
        const path = GLib.build_filenamev([FOLDER, name]);
        const to = Gio.File.new_for_path(path).replace(null, false, Gio.FileCreateFlags.NONE, null);
        let sum = 0;
        for (;;) {
            const bytes = await from.read_bytes_async(1 << 18, GLib.PRIORITY_DEFAULT, null);
            if (!bytes.get_size())
                break;
            to.write_all(bytes.get_data(), null);
            step(sum += bytes.get_size());
        }
        to.close(null);
        return path;
    } finally {
        // only a closed answer gives its connection back, and there are just two for one server
        from.close_async(GLib.PRIORITY_DEFAULT, null, null);
    }
}

// the newest release, or null if this system has it already
async function newest() {
    const [version, , size] = read(await download(`${SITE}/latest/download/release`, 'release')).trim().split(' ');
    return version.localeCompare(installed(), 'en', {numeric: true}) > 0 ? {version, size: Number(size)} : null;
}

// are there newer packages? 100 is dnf's word for yes
async function packages() {
    const dnf = Gio.Subprocess.new(['dnf5', '-q', 'check-upgrade'], Gio.SubprocessFlags.STDOUT_SILENCE);
    await dnf.wait_async(null);
    const code = dnf.get_if_exited() ? dnf.get_exit_status() : 1;
    if (code !== 0 && code !== 100)
        throw new Error(`dnf5: ${code}`);
    return code === 100;
}

// a new version is in place or prepared for the next start, but the computer still runs the old one
function waiting() {
    if (GLib.file_test('/system-update', GLib.FileTest.IS_SYMLINK))
        return true;
    const placed = Gio.File.new_for_path(INSTALLED).query_info('time::modified', Gio.FileQueryInfoFlags.NONE, null);
    return placed.get_attribute_uint64('time::modified') > Number(/^btime (\d+)/m.exec(read('/proc/stat'))[1]);
}

class Window {
    constructor() {
        this.bar = new Gtk.ProgressBar({width_request: 280});
        this.spinner = new Adw.Spinner({width_request: 32, height_request: 32});
        this.button = new Gtk.Button({css_classes: ['suggested-action', 'pill']});
        this.button.connect('clicked', () => this.action());
        const middle = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, halign: Gtk.Align.CENTER});
        for (const w of [this.bar, this.spinner, this.button])
            middle.append(w);
        this.page = new Adw.StatusPage({icon_name: 'pharos-logo', child: middle, vexpand: true});

        const content = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL});
        content.append(this.page);
        if (GLib.find_program_in_path('gnome-software')) {
            const row = new Adw.ActionRow({title: _('Updates for apps'), activatable: true});
            row.add_suffix(new Gtk.Image({icon_name: 'go-next-symbolic'}));
            row.connect('activated', () => Gio.Subprocess.new(['gnome-software', '--mode=updates'], Gio.SubprocessFlags.NONE));
            const group = new Adw.PreferencesGroup({margin_start: 24, margin_end: 24, margin_bottom: 24});
            group.add(row);
            content.append(group);
        }
        const view = new Adw.ToolbarView({content});
        view.add_top_bar(new Adw.HeaderBar());
        this.win = new Adw.ApplicationWindow({
            application: app, title: _('Software Update'), content: view,
            default_width: 520, default_height: 520, width_request: 360, height_request: 420,
        });
        this.win.connect('close-request', () => this.installing);
        this.win.present();
        if (waiting())
            this.restart();
        else
            this.look();
    }

    // busy: the widget that shows that something is going on
    show(title, text, {busy = null, button = null, action = null} = {}) {
        this.page.title = title;
        this.page.description = text;
        this.bar.visible = busy === this.bar;
        this.spinner.visible = busy === this.spinner;
        this.button.visible = !!button;
        this.button.label = button ?? '';
        this.action = action;
    }

    async look() {
        this.show(_('Checking for updates…'), '', {busy: this.spinner});
        try {
            const release = await newest();
            if (release || await packages())
                this.offer(release);
            else
                this.show(_('PharOS is up to date'), `PharOS ${installed()}`);
        } catch (e) {
            printerr(`update: ${e.message}`);
            this.show(_('Updates couldn’t be checked'), _('Check your internet connection and try again.'),
                {button: _('Try Again'), action: () => this.look()});
        }
    }

    offer(release) {
        this.show(release ? _('PharOS %s is available').replace('%s', release.version) : _('Updates are available'),
            release ? GLib.format_size(release.size) : '', {button: _('Update Now'), action: () => this.update(release)});
    }

    async fetch(release) {
        const {version, size} = release, from = `${SITE}/download/v${version}`;
        this.bar.fraction = 0;
        this.show(_('Downloading PharOS %s…').replace('%s', version), GLib.format_size(size), {busy: this.bar});
        try {
            await download(`${from}/release`, 'release');
            await download(`${from}/release.sig`, 'release.sig');
            await download(`${from}/PharOS-${version}-update.iso`, 'disc.iso', n => (this.bar.fraction = Math.min(n / size, 1)));
        } catch (e) {
            printerr(`update: ${e.message}`);
            this.show(_('The update couldn’t be downloaded'), _('Check your internet connection and try again.'),
                {button: _('Try Again'), action: () => this.update(release)});
            return false;
        }
        return true;
    }

    async update(release) {
        if (release && !await this.fetch(release))
            return;
        const keep = _('Installing updates. Don’t turn off your computer.');
        this.show(`PharOS ${release?.version ?? installed()}`, keep, {busy: this.spinner});
        this.installing = true;
        const hold = app.inhibit(this.win, Gtk.ApplicationInhibitFlags.LOGOUT | Gtk.ApplicationInhibitFlags.SUSPEND, keep);
        const work = Gio.Subprocess.new(['pkexec', '/usr/local/libexec/pharos/update', ...release ? [FOLDER] : []], Gio.SubprocessFlags.NONE);
        await work.wait_async(null);
        app.uninhibit(hold);
        this.installing = false;
        const code = work.get_if_exited() ? work.get_exit_status() : 1;
        if (code === 126) {     // nobody confirmed
            this.offer(release);
            return;
        }
        Gio.Subprocess.new(['rm', '-rf', FOLDER], Gio.SubprocessFlags.NONE);
        app.withdraw_notification('updates');
        if (code === 0) {
            this.restart();
        } else if (code === 3) {
            this.restart(_('Some steps couldn’t be completed. Details: %s').replace('%s', '/var/log/pharos.log'));
        } else {
            this.show(_('The update couldn’t be installed'), _('You can keep using your computer and try again later.'),
                {button: _('Try Again'), action: () => this.update(release)});
        }
    }

    restart(text = _('Restart your computer to finish.')) {
        this.show(`PharOS ${installed()}`, text, {button: _('Restart…'), action: () =>
            Gio.DBus.session.call('org.gnome.SessionManager', '/org/gnome/SessionManager', 'org.gnome.SessionManager', 'Reboot',
                null, null, Gio.DBusCallFlags.NONE, -1, null, null)});
    }
}

const app = new Adw.Application({application_id: 'org.pharos.Update'});
app.connect('activate', () => app.active_window ? app.active_window.present() : new Window());

// asked for by pharos-update.timer: tells of a new version at once, of newer packages at most once a week
function due() {
    try {
        const seen = Gio.File.new_for_path(SEEN).query_info('time::modified', Gio.FileQueryInfoFlags.NONE, null);
        return Date.now() / 1000 - seen.get_attribute_uint64('time::modified') > 7 * 24 * 3600;
    } catch {
        return true;
    }
}

const check = new Gio.SimpleAction({name: 'check'});
check.connect('activate', async () => {
    if (app.active_window)
        return;
    app.hold();
    try {
        const release = await newest();
        if (release) {
            app.send_notification('updates', Gio.Notification.new(_('PharOS %s is available').replace('%s', release.version)));
        } else if (due() && await packages()) {
            app.send_notification('updates', Gio.Notification.new(_('Updates are available')));
            GLib.file_set_contents(SEEN, '');
        }
    } catch (e) {
        printerr(`update: ${e.message}`);
    }
    app.release();
});
app.add_action(check);
await app.runAsync(['pharos-update', ...ARGV]);
