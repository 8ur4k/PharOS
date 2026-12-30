import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

export const EASE = Clutter.AnimationMode.EASE_OUT_CUBIC;

// remembers what it connected to, and lets go of all of it at once
export class Signals {
    constructor() {
        this._list = [];
    }

    on(object, signal, handler) {
        this._list.push([object, object.connect(signal, handler)]);
    }

    clear() {
        for (const [object, id] of this._list)
            object.disconnect(id);
        this._list = [];
    }
}

// Screen Privacy lives in the extension of the login and lock screen
export const privacy = () => Main.extensionManager.lookup('login@pharos')?.stateObj?.privacy;

// a picture the shell takes for the screen itself, not for a recording
export function ownPicture(take) {
    const guard = privacy();
    return guard?.trusted ? guard.trusted(take) : take();
}

const launchContext = () => global.create_app_launch_context(0, -1);

export function openUri(uri) {
    Gio.AppInfo.launch_default_for_uri_async(uri, launchContext(), null, (_o, res) => {
        try {
            Gio.AppInfo.launch_default_for_uri_finish(res);
        } catch (e) {
            Main.notifyError(e.message, '');
        }
    });
    Main.overview.hide();
}

export function openWith(app, files) {
    if (afterQuit(app, () => openWith(app, files)))
        return;
    try {
        app.get_app_info().launch(files, launchContext());
    } catch (e) {
        Main.notifyError(e.message, '');
    }
}

export function run(...argv) {
    try {
        Gio.Subprocess.new(argv, Gio.SubprocessFlags.NONE);
    } catch (e) {
        Main.notifyError(e.message, '');
    }
}

const PATIENCE = 5000;     // ms an app gets to leave after Quit
const LOOK = 200;          // ms between two looks whether it is gone

// apps that were told to quit and whose programs still run -> what opens them again once they are gone
export const leaving = new Map();

let keyboard = null;
const MODIFIERS = {ctrl: Clutter.KEY_Control_L, shift: Clutter.KEY_Shift_L, alt: Clutter.KEY_Alt_L};

// Types a shortcut into the focused window, as if it came from a keyboard.
// 'ctrl+shift+c': modifiers first, then the name of the key.
export function typeKeys(combo) {
    keyboard ??= global.stage.context.get_backend().get_default_seat().create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    const parts = combo.split('+'), key = Clutter[`KEY_${parts.pop()}`];
    const all = [...parts.map(p => MODIFIERS[p]), key];
    // the menu has to give the keyboard back to the window first
    GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, 60, () => {
        const now = GLib.get_monotonic_time();
        all.forEach((k, n) => keyboard.notify_keyval(now + n, k, Clutter.KeyState.PRESSED));
        all.reverse().forEach((k, n) => keyboard.notify_keyval(now + 10 + n, k, Clutter.KeyState.RELEASED));
    });
}

export function dropKeyboard() {
    keyboard = null;
}

// what kind of app this is, as far as shortcuts are concerned
export function kindOf(app) {
    const id = (app?.get_id() ?? '').toLowerCase();
    if (/ptyxis|terminal|console|konsole|kitty|alacritty|wezterm|foot|ghostty/.test(id))
        return 'terminal';
    if (/nautilus/.test(id))
        return 'files';
    if (/firefox|chrom|brave|epiphany|vivaldi|opera|edge|zen/.test(id))
        return 'browser';
    if (/texteditor|gedit|code|builder|zed|sublime/.test(id))
        return 'editor';
    return 'plain';
}

// whether an actor lies in a part of the screen: [left, top, right, bottom]
export const meets = ({visible, x, y, width, height}, [left, top, right, bottom]) =>
    visible && x < right && x + width > left && y < bottom && y + height > top;

export const findApp = id => Shell.AppSystem.get_default().lookup_app(id);

// a program and those that started it, up to the first: [{pid, name}]
export function family(pid) {
    const line = [];
    while (pid > 1) {
        let words;
        try {
            words = /^\d+ \((.*)\) \S (\d+)/s.exec(new TextDecoder().decode(GLib.file_get_contents(`/proc/${pid}/stat`)[1]));
        } catch {
            break;       // it has ended
        }
        line.push({pid, name: words[1]});
        pid = +words[2];
    }
    return line;
}

// the group of programs the system started this one in; nothing once it has ended
function unitOf(pid) {
    try {
        return new TextDecoder().decode(GLib.file_get_contents(`/proc/${pid}/cgroup`)[1]).trim();
    } catch {
        return '';
    }
}

function appOfUnit(unit) {
    const id = /\/app-(?:[^-/]+-)?([^-/@]+)(?:-\d+\.scope|@[^/]*\.service)$/m.exec(unit)?.[1];
    return id ? findApp(`${id.replace(/\\x(..)/g, (_all, hex) => String.fromCharCode(parseInt(hex, 16)))}.desktop`) : null;
}

// The app a program belongs to. id: what sound.lua calls it, the name of its desktop file or of the program. Else by its
// windows, by the unit GNOME started it in (app-gnome-discord-1234.scope), and last by the name it gives itself.
export function appOf(id, name, pid) {
    const known = findApp(`${id}.desktop`);
    if (known)
        return known;
    const line = family(pid), tracker = Shell.WindowTracker.get_default();
    for (const {pid: one} of line) {
        const app = tracker.get_app_from_pid(one);
        if (app && !app.is_window_backed())
            return app;
    }
    const started = appOfUnit(unitOf(pid));
    if (started)
        return started;
    const small = id.toLowerCase(), say = name.toLowerCase();
    const info = Shell.AppSystem.get_default().get_installed().find(i =>
        i.should_show() && (i.get_executable()?.split('/').pop().toLowerCase() === small || i.get_display_name().toLowerCase() === say));
    return info ? findApp(info.get_id()) : null;
}

export const visibleWindows = app => app.get_windows().filter(w => !w.skip_taskbar);

// What is left of a window an app has put away: no name and no picture, never on the screen. Discord does that.
export const isRemnant = win => !win.get_wm_class() && !win.get_buffer_rect().width;

// ends a program of an app that would go on without a window
export function end(app, pid) {
    if (app?.get_app_info()?.has_key('X-Flatpak')) {
        run('systemctl', '--user', 'stop', `app-flatpak-${app.get_id().replace(/\.desktop$/, '').replaceAll('-', '\\x2d')}-*.scope`);
        return;
    }
    // a helper alone would only be started again, so those that started it go too
    const line = family(pid), unit = unitOf(pid);
    const own = app && appOfUnit(unit) === app ? line.filter(one => unitOf(one.pid) === unit) : [];
    const stranger = line.findIndex(({name}) => name !== line[0].name);
    const pids = (own.length ? own : line.slice(0, stranger < 0 ? undefined : stranger).slice(-1)).map(one => `${one.pid}`);
    if (pids.length)
        run('kill', ...pids);
}

// First the app is asked, so that it can save or put a question; as long as it shows a window it is left alone. Some
// only hide and go on. GNOME's own and ours finish what they are doing and leave by themselves.
export function quit(app) {
    const pids = [...new Set(app.get_windows().map(w => w.get_pid()))], tracker = Shell.WindowTracker.get_default();
    app.request_quit();
    if (leaving.has(app) || /^org\.(gnome|pharos)\./.test(app.get_id()))
        return;
    leaving.set(app, null);
    let waited = 0;
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, LOOK, () => {
        waited += LOOK;
        const shown = global.display.list_all_windows().filter(w => !isRemnant(w));
        const stays = shown.some(w => tracker.get_window_app(w) === app);
        // one program can show the windows of several apps
        const left = pids.filter(pid => family(pid).length && (stays || !shown.some(w => w.get_pid() === pid)));
        if (waited === PATIENCE && !stays)
            left.forEach(pid => end(app, pid));
        if (left.length && waited < (stays ? PATIENCE : 2 * PATIENCE))
            return GLib.SOURCE_CONTINUE;
        const open = leaving.get(app);
        leaving.delete(app);
        if (!stays)
            open?.();
        Shell.AppSystem.get_default().emit('app-state-changed', app);
        return GLib.SOURCE_REMOVE;
    });
}

// Opened again while it is still leaving, an app would only show what it has just put away. So that waits.
export function afterQuit(app, open) {
    const waits = leaving.has(app);
    if (waits)
        leaving.set(app, open);
    return waits;
}

// Arabic runs from right to left, and so do rows of icons
export const rtl = () => Clutter.get_default_text_direction() === Clutter.TextDirection.RTL;

// who gets the input while a panel is open: the panel alone, but with the
// screen keyboard in use the whole stage, or its keys would do nothing
export const modalActor = panel => Main.keyboard.keyboardActor ? global.stage : panel;
