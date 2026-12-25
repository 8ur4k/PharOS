#!/usr/bin/gjs -m
// PharOS Software Update: shows what is new and how far it has come; /usr/local/libexec/pharos/update looks
// for it, loads it and installs it. It does not need the PharOS desktop, so a faulty version can still be
// replaced by the next one.
import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import Gettext from 'gettext';

Gettext.bindtextdomain('pharos', '/usr/share/pharos/locale');
const _ = text => Gettext.dgettext('pharos', text);

Gio._promisify(Gio.DataInputStream.prototype, 'read_line_async', 'read_line_finish_utf8');
Gio._promisify(Gio.Subprocess.prototype, 'wait_async');

const SITE = 'https://github.com/8ur4k/PharOS/releases/tag/v';
const INSTALLED = '/usr/share/pharos/version', NEWS = '/var/cache/pharos-update/news.json';
const CACHE = GLib.build_filenamev([GLib.get_user_cache_dir(), 'pharos']);
// an update somebody was told of, and in which run of the computer; while it is there, Settings shows it as well
const TOLD = `${CACHE}/update`;
const SEEN = GLib.build_filenamev([GLib.get_user_cache_dir(), 'pharos-updates-seen']);
// installing takes about as long as loading so many bytes
const INSTALLING = 60e6;

const read = path => new TextDecoder().decode(GLib.file_get_contents(path)[1]).trim();
const installed = () => read(INSTALLED);
const later = (a, b) => a.localeCompare(b, 'en', {numeric: true}) > 0;
const percent = part => part.toLocaleString(undefined, {style: 'percent'});
const forget = () => GLib.unlink(TOLD);

// runs the worker; "hear" gets each of its lines in words. Gives its exit code, 126 if nobody confirmed.
async function work(args, hear) {
    const it = Gio.Subprocess.new(['pkexec', '/usr/local/libexec/pharos/update', ...args], Gio.SubprocessFlags.STDOUT_PIPE);
    const lines = new Gio.DataInputStream({base_stream: it.get_stdout_pipe()});
    for (;;) {
        const [line] = await lines.read_line_async(GLib.PRIORITY_DEFAULT, null);
        if (line === null)
            break;
        hear(line.split(' '));
    }
    await it.wait_async(null);
    return it.get_if_exited() ? it.get_exit_status() : 1;
}

// what is new: {version, packages, size}, or null
async function look(...more) {
    const found = {version: null, packages: 0, size: 0};
    const code = await work(['check', ...more], ([what, which, size]) => {
        if (what === 'release')
            found.version = which;
        if (what === 'packages')
            found.packages = Number(which);
        if (what === 'release' || what === 'packages')
            found.size += Number(size);
    });
    if (code !== 0)
        throw new Error(`the worker ended with ${code}`);
    return found.version || found.packages ? found : null;
}

// a new version is in place or prepared for the next start, but the computer still runs the old one
function waiting() {
    if (GLib.file_test('/system-update', GLib.FileTest.IS_SYMLINK))
        return true;
    const placed = Gio.File.new_for_path(INSTALLED).query_info('time::modified', Gio.FileQueryInfoFlags.NONE, null);
    return placed.get_attribute_uint64('time::modified') > Number(/^btime (\d+)/m.exec(read('/proc/stat'))[1]);
}

// what changed in all versions this computer does not have yet, the newest first
function news() {
    const all = JSON.parse(read(NEWS)), own = GLib.get_language_names();
    return Object.keys(all).filter(v => later(v, installed())).sort((a, b) => later(a, b) ? -1 : 1)
        .map(v => ({version: v, lines: all[v][own.find(l => l in all[v]) ?? 'en']}));
}

const label = (text, ...css_classes) => new Gtk.Label({label: text, css_classes, wrap: true, xalign: 0, hexpand: true});

class Window {
    constructor(now) {
        this.title = new Gtk.Label({css_classes: ['title-1'], wrap: true, justify: Gtk.Justification.CENTER});
        this.text = new Gtk.Label({wrap: true, justify: Gtk.Justification.CENTER});
        this.versions = new Gtk.Box({spacing: 8, halign: Gtk.Align.CENTER, css_classes: ['dim-label', 'numeric']});
        this.spinner = new Adw.Spinner({width_request: 32, height_request: 32});
        this.bar = new Gtk.ProgressBar({margin_top: 6});
        this.state = new Gtk.Label({xalign: 0, hexpand: true, wrap: true, css_classes: ['numeric']});
        this.part = new Gtk.Label({valign: Gtk.Align.START, css_classes: ['numeric']});
        const line = new Gtk.Box({spacing: 12});
        line.append(this.state);
        line.append(this.part);
        this.progress = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 8});
        this.progress.append(this.bar);
        this.progress.append(line);
        this.button = new Gtk.Button({halign: Gtk.Align.CENTER, css_classes: ['suggested-action', 'pill']});
        this.button.connect('clicked', () => this.action());
        this.list = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 12});

        const box = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 12, valign: Gtk.Align.CENTER, vexpand: true,
            margin_top: 12, margin_bottom: 24, margin_start: 24, margin_end: 24});
        box.append(new Gtk.Image({icon_name: 'pharos-logo', pixel_size: 96}));
        for (const w of [this.title, this.versions, this.text, this.spinner, this.progress, this.button, this.list])
            box.append(w);
        if (GLib.find_program_in_path('gnome-software')) {
            const row = new Adw.ActionRow({title: _('Updates for apps'), activatable: true});
            row.add_suffix(new Gtk.Image({icon_name: 'go-next-symbolic'}));
            row.connect('activated', () => Gio.Subprocess.new(['gnome-software', '--mode=updates'], Gio.SubprocessFlags.NONE));
            const group = new Adw.PreferencesGroup();
            group.add(row);
            box.append(group);
        }
        const view = new Adw.ToolbarView({content: new Gtk.ScrolledWindow({
            child: new Adw.Clamp({child: box, maximum_size: 480}), hscrollbar_policy: Gtk.PolicyType.NEVER,
        })});
        view.add_top_bar(new Adw.HeaderBar());
        this.win = new Adw.ApplicationWindow({
            application: app, title: _('Software Update'), content: view,
            default_width: 560, default_height: 680, width_request: 360, height_request: 420,
        });
        this.win.connect('close-request', () => this.busy);
        this.win.present();
        if (waiting())
            this.restart();
        else
            this.look(now);
    }

    // busy: the widget that shows that something is going on
    show(title, text, {busy = null, button = null, action = null} = {}) {
        this.title.label = title;
        this.text.label = text;
        this.text.visible = !!text;
        this.spinner.visible = busy === this.spinner;
        this.progress.visible = busy === this.progress;
        this.button.visible = !!button;
        this.button.label = button ?? '';
        this.action = action;
    }

    // from which version to which, and what changes
    tell(found) {
        for (const box of [this.versions, this.list]) {
            while (box.get_first_child())
                box.remove(box.get_first_child());
        }
        this.versions.visible = !!found?.version;
        if (!found)
            return;
        if (found.version) {
            this.versions.append(new Gtk.Label({label: `PharOS ${installed()}`}));
            this.versions.append(new Gtk.Image({icon_name: 'go-next-symbolic'}));
            this.versions.append(new Gtk.Label({label: `PharOS ${found.version}`}));
            for (const {version, lines} of news()) {
                const card = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 8, css_classes: ['card', 'pharos-news']});
                const head = new Gtk.Box({spacing: 8});
                head.append(label(_('What’s New in PharOS %s').replace('%s', version), 'heading'));
                head.append(new Gtk.LinkButton({label: _('Show on GitHub'), uri: `${SITE}${version}`, valign: Gtk.Align.CENTER}));
                card.append(head);
                for (const text of lines) {
                    const line = new Gtk.Box({spacing: 8});
                    line.append(new Gtk.Label({label: '•', valign: Gtk.Align.START}));
                    line.append(label(text));
                    card.append(line);
                }
                this.list.append(card);
            }
        }
        if (found.packages) {
            const row = new Adw.ActionRow({title: _('System components')});
            row.add_suffix(new Gtk.Label({label: found.packages.toLocaleString(), css_classes: ['dim-label', 'numeric']}));
            const group = new Adw.PreferencesGroup();
            group.add(row);
            this.list.append(group);
        }
    }

    async look(now) {
        this.tell(null);
        this.show(_('Checking for updates…'), '', {busy: this.spinner});
        try {
            const found = await look();
            this.tell(found);
            if (!found) {
                forget();
                this.show(_('PharOS is up to date'), `PharOS ${installed()}`);
            } else if (now) {
                this.update(found);
            } else {
                this.offer(found);
            }
        } catch (e) {
            printerr(`update: ${e.message}`);
            this.show(_('Updates couldn’t be checked'), _('Check your internet connection and try again.'),
                {button: _('Try Again'), action: () => this.look()});
        }
    }

    offer(found) {
        this.show(found.version ? _('PharOS %s is available').replace('%s', found.version) : _('Updates are available'),
            GLib.format_size(found.size), {button: _('Update Now'), action: () => this.update(found)});
    }

    // one bar from the first byte to the last step of the installation
    async update(found) {
        const {size} = found, share = size / (size + INSTALLING), keep = _('Installing updates. Don’t turn off your computer.');
        const all = GLib.format_size(size), past = [];
        const at = (part, text) => {
            this.bar.fraction = part;
            this.part.label = percent(part);
            this.state.label = text;
        };
        this.show(found.version ? _('Updating to PharOS %s').replace('%s', found.version) : _('Updating your computer'), '', {busy: this.progress});
        at(0, _('Preparing…'));
        this.busy = true;
        const hold = app.inhibit(this.win, Gtk.ApplicationInhibitFlags.LOGOUT | Gtk.ApplicationInhibitFlags.SUSPEND, keep);
        let steady = 0;
        const code = await work(['install'], ([what, n]) => {
            if (what === 'at') {
                // the speed of the last three seconds
                const bytes = Math.min(Number(n), size), time = GLib.get_monotonic_time() / 1e6;
                past.push([time, bytes]);
                while (past.length > 2 && time - past[0][0] > 3)
                    past.shift();
                const [since, before] = past[0], speed = time > since ? (bytes - before) / (time - since) : 0;
                at(bytes / size * share, bytes && bytes < size ? _('%1$s of %2$s, %3$s per second').replace('%1$s', GLib.format_size(bytes))
                    .replace('%2$s', all).replace('%3$s', GLib.format_size(speed)) : _('Preparing…'));
            } else if (what === 'install') {
                // its steps differ too much to be counted; the bar moves on, always more slowly, and never stands full
                const since = GLib.get_monotonic_time();
                steady = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, () => {
                    const seconds = (GLib.get_monotonic_time() - since) / 1e6;
                    at(share + (1 - share) * seconds / (seconds + 8), keep);
                    return GLib.SOURCE_CONTINUE;
                });
            }
        }).catch(e => {
            printerr(`update: ${e.message}`);
            return 1;
        });
        if (steady)
            GLib.source_remove(steady);
        app.uninhibit(hold);
        this.busy = false;
        if (code === 126) {     // nobody confirmed
            this.offer(found);
        } else if (code === 0 || code === 3) {
            forget();
            app.withdraw_notification('updates');
            at(1, '');
            this.restart(code ? _('Some steps couldn’t be completed. Details: %s').replace('%s', '/var/log/pharos.log') : undefined);
            if (!code)
                this.action();
        } else {
            this.show(_('The update couldn’t be installed'), _('Check your internet connection and try again.'),
                {button: _('Try Again'), action: () => this.update(found)});
        }
    }

    // the system asks and restarts by itself after a minute
    restart(text = _('Restart your computer to finish.')) {
        this.tell(null);
        this.show(`PharOS ${installed()}`, text, {button: _('Restart…'), action: () =>
            Gio.DBus.session.call('org.gnome.SessionManager', '/org/gnome/SessionManager', 'org.gnome.SessionManager', 'Reboot',
                null, null, Gio.DBusCallFlags.NONE, -1, null, null)});
    }
}

const app = new Adw.Application({application_id: 'org.pharos.Update'});
app.connect('activate', () => app.active_window ? app.active_window.present() : new Window());

// Stays on the screen until somebody answers it.
function notify(title) {
    const note = Gio.Notification.new(title);
    note.set_body(_('Your computer will restart to finish the update.'));
    note.set_priority(Gio.NotificationPriority.URGENT);
    note.add_button(_('Update Now'), 'app.update');
    note.add_button(_('Not Now'), 'app.later');
    app.send_notification('updates', note);
}

// newer packages alone are told of at most once a week
function due() {
    try {
        const seen = Gio.File.new_for_path(SEEN).query_info('time::modified', Gio.FileQueryInfoFlags.NONE, null);
        return Date.now() / 1000 - seen.get_attribute_uint64('time::modified') > 7 * 24 * 3600;
    } catch {
        return true;
    }
}

// As on a Mac: a new version is told of at once. Whoever does not want it now is left alone until the next start
// of the computer; then it is loaded unseen, and only the installation is left to agree to.
async function check() {
    const found = await look();
    if (!found) {
        forget();
        return;
    }
    const what = found.version ?? 'packages', run = read('/proc/sys/kernel/random/boot_id');
    const [told, when] = GLib.file_test(TOLD, GLib.FileTest.EXISTS) ? read(TOLD).split(' ') : [];
    if (told === what) {
        if (when === run || Gio.NetworkMonitor.get_default().network_metered)
            return;
        await look('download');
        notify(found.version ? _('PharOS %s is ready to install').replace('%s', found.version) : _('Updates are ready to install'));
    } else {
        if (!found.version && !due())
            return;
        notify(found.version ? _('PharOS %s is available').replace('%s', found.version) : _('Updates are available'));
    }
    if (!found.version)
        GLib.file_set_contents(SEEN, '');
    GLib.mkdir_with_parents(CACHE, 0o700);
    GLib.file_set_contents(TOLD, `${what} ${run}`);
}

const actions = {
    // asked for by pharos-update.timer
    async check() {
        if (app.active_window)
            return;
        app.hold();
        await check().catch(e => printerr(`update: ${e.message}`));
        app.release();
    },
    update() {
        if (app.active_window)
            app.active_window.present();
        else
            new Window(true);
    },
    // the notification goes by itself
    later() {},
};
for (const [name, run] of Object.entries(actions)) {
    const action = new Gio.SimpleAction({name});
    action.connect('activate', () => run());
    app.add_action(action);
}
await app.runAsync(['pharos-update', ...ARGV]);
