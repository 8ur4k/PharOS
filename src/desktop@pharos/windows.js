// What Mac hands expect from the desktop itself: hiding and quitting apps, closing and
// zooming windows, and the keys for it. The kind of the focused app goes to the key daemon.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';
import {WindowAttentionHandler} from 'resource:///org/gnome/shell/ui/windowAttentionHandler.js';

import {Signals, findApp, kindOf, visibleWindows} from './util.js';

const FOCUS = '/run/pharos/focus';
const LETTER = {terminal: 't', files: 'f', browser: 'b', editor: 'b', plain: 'p'};

let stockAttention = null;

export const FILES = 'org.gnome.Nautilus.desktop';

export class Windows {
    constructor(settings, genie) {
        this._settings = settings;
        this._genie = genie;
        this._hidden = new Set();       // apps put away with Hide
        this._signals = new Signals();
        this.desktopFocused = false;    // the desktop's files have the keyboard
        const tracker = this._tracker = Shell.WindowTracker.get_default();
        this._signals.on(tracker, 'notify::focus-app', () => this.syncFocus());
        this._signals.on(global.display, 'notify::focus-window', () => {
            const app = global.display.focus_window && tracker.get_window_app(global.display.focus_window);
            if (app)
                this.show(app);
        });
        // an app that wants to be looked at hops in the dock instead of sending a message
        global.display.disconnectObject(stockAttention ?? Main.windowAttentionHandler);
        const attend = (_d, win) => {
            if (win && !win.has_focus() && !win.is_skip_taskbar())
                this.onAttention?.(tracker.get_window_app(win), win);
        };
        this._signals.on(global.display, 'window-demands-attention', attend);
        this._signals.on(global.display, 'window-marked-urgent', attend);
        const keys = {
            'hide-app': () => this.hide(this.current()),
            'hide-others': () => this.hideOthers(),
            'quit-app': () => this.quit(this.current()),
            'close-window': () => global.display.focus_window?.delete(global.get_current_time()),
            'force-quit': () => this.askForceQuit(),
        };
        this._keys = Object.keys(keys);
        for (const k of this._keys)
            Main.wm.addKeybinding(k, settings, Meta.KeyBindingFlags.IGNORE_AUTOREPEAT, Shell.ActionMode.NORMAL, keys[k]);
        this.syncFocus();
    }

    // the app in front; with nothing open that is Files, as the Finder would be
    current() {
        const {focus_window: win} = global.display;
        return (win && this._tracker.get_window_app(win)) ?? this._tracker.focus_app ?? findApp(FILES);
    }

    syncFocus() {
        const letter = this._lent ? 'r' : this.desktopFocused ? 'f' : LETTER[kindOf(this._tracker.focus_app)];
        if (letter === this._letter)
            return;
        this._letter = letter;
        try {
            const io = Gio.File.new_for_path(FOCUS).open_readwrite(null);
            io.output_stream.write(letter, null);
            io.close(null);
        } catch {
            // no key daemon on this computer
        }
    }

    // the keyboard goes to another computer, so every key is itself
    lend(on) {
        this._lent = on;
        this.syncFocus();
    }

    hide(app) {
        const list = app ? visibleWindows(app).filter(w => !w.minimized && w.can_minimize()) : [];
        if (!list.length)
            return;
        this._hidden.add(app);
        this._genie.quiet = true;
        list.forEach(w => {
            w._pharosHidden = true;
            w.minimize();
        });
        this._genie.quiet = false;
    }

    hideOthers() {
        const app = this.current();
        for (const other of Shell.AppSystem.get_default().get_running()) {
            if (other !== app)
                this.hide(other);
        }
    }

    // brings back what Hide put away
    show(app) {
        if (!this._hidden.delete(app))
            return;
        this._genie.quiet = true;
        app.get_windows().filter(w => w._pharosHidden).forEach(w => {
            w._pharosHidden = false;
            if (w.minimized)
                w.unminimize();
        });
        this._genie.quiet = false;
    }

    showAll() {
        [...this._hidden].forEach(app => this.show(app));
    }

    quit(app) {
        if (!app)
            return;
        // the file manager stays, like the Finder; only its windows close
        if (app.get_id() === FILES)
            app.get_windows().forEach(w => w.delete(global.get_current_time()));
        else
            app.request_quit();
    }

    zoom(win) {
        if (win?.is_maximized())
            win.unmaximize();
        else
            win?.maximize();
    }

    // where: [x, y, width, height] as parts of the free area
    place(win, [x, y, w, h]) {
        const a = win.get_work_area_current_monitor();
        if (win.is_maximized())
            win.unmaximize();
        win.move_resize_frame(true, Math.round(a.x + a.width * x), Math.round(a.y + a.height * y), Math.round(a.width * w), Math.round(a.height * h));
    }

    center(win) {
        const a = win.get_work_area_current_monitor(), f = win.get_frame_rect();
        win.move_frame(true, Math.round(a.x + (a.width - f.width) / 2), Math.round(a.y + (a.height - f.height) / 2));
    }

    askForceQuit() {
        this._dialog?.close();
        const dialog = this._dialog = new ModalDialog.ModalDialog({styleClass: 'pharos-force', destroyOnClose: true});
        const {contentLayout: box} = dialog;
        box.add_child(new St.Label({text: _('Force Quit Applications'), style_class: 'pharos-force-title'}));
        box.add_child(new St.Label({text: _('If an app doesn’t respond, choose it and click Force Quit.'), style_class: 'pharos-force-text'}));
        const list = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'pharos-force-list'});
        box.add_child(list);
        let chosen = null;
        const front = this.current();
        for (const app of Shell.AppSystem.get_default().get_running()) {
            const row = new St.Button({style_class: 'pharos-force-row', toggle_mode: true, x_expand: true, can_focus: true});
            const line = new St.BoxLayout({x_expand: true});
            line.add_child(app.create_icon_texture(24));
            line.add_child(new St.Label({text: app.get_name(), y_align: Clutter.ActorAlign.CENTER}));
            row.set_child(line);
            const choose = () => {
                chosen = app;
                list.get_children().forEach(c => (c.checked = c === row));
            };
            row.connect('clicked', choose);
            list.add_child(row);
            if (app === front || !chosen)
                choose();
        }
        dialog.setButtons([
            {label: _('Cancel'), key: Clutter.KEY_Escape, action: () => dialog.close()},
            {label: _('Force Quit'), default: true, action: () => {
                chosen?.get_windows().forEach(w => w.kill());
                dialog.close();
            }},
        ]);
        dialog.connect('destroy', () => (this._dialog = null));
        dialog.open();
    }

    destroy() {
        this._dialog?.close();
        this.showAll();
        for (const k of this._keys)
            Main.wm.removeKeybinding(k);
        this._signals.clear();
        stockAttention = new WindowAttentionHandler();
    }
}
