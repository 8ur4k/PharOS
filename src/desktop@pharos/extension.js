import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {Extension, InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Background from 'resource:///org/gnome/shell/ui/background.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {WindowDimmer} from 'resource:///org/gnome/shell/ui/windowManager.js';
import {Workspace} from 'resource:///org/gnome/shell/ui/workspace.js';

import {Connect} from './connect.js';
import {Desktop} from './desktop.js';
import {Dock} from './dock.js';
import {Genie} from './genie.js';
import {Glass, Soft} from './glass.js';
import {Language} from './language.js';
import {Launcher} from './launcher.js';
import {LOOKS} from './looks.js';
import {MenuBar} from './menubar.js';
import {Plates} from './plates.js';
import {Shortcuts} from './shortcuts.js';
import {Spotlight} from './spotlight.js';
import {Touches} from './touch.js';
import {Signals, afterQuit, dropKeyboard, isRemnant, ownPicture, privacy, run} from './util.js';
import {Windows} from './windows.js';

const APPS = 'toggle-application-view';

// style class -> material
const SURFACES = {
    'popup-menu-content': 'menu',
    'notification-banner': 'menu',
    'osd-window': 'bar',
    'switcher-list': 'menu',
    'resize-popup': 'bar',
    'pharos-notice': 'menu',
};

function findSurface(actor, depth = 0) {
    if (actor instanceof St.Widget) {
        for (const c in SURFACES) {
            if (actor.has_style_class_name(c))
                return [actor, SURFACES[c]];
        }
    }
    if (depth < 7) {
        for (const child of actor.get_children()) {
            const f = findSurface(child, depth + 1);
            if (f)
                return f;
        }
    }
    return null;
}

// GTK 4 apps take their colours from us and are see-through, whoever made them.
const gtk4 = new Map();     // pid -> bool
function usesGtk4(win) {
    if ((win.get_gtk_application_id() ?? win.get_wm_class() ?? '').startsWith('org.gnome.'))
        return true;
    const pid = win.get_pid();
    if (pid <= 0)
        return false;
    if (!gtk4.has(pid)) {
        if (gtk4.size > 200)
            gtk4.clear();
        let is = false;
        try {
            is = new TextDecoder().decode(GLib.file_get_contents(`/proc/${pid}/maps`)[1]).includes('/libgtk-4.so');
        } catch {
            // not ours to look into; such a process does not read our colours either
        }
        gtk4.set(pid, is);
    }
    return gtk4.get(pid);
}

// Apps read this when they start. Without it they fall back to solid colours, so
// a window can never be see-through with nothing behind it.
const GLASS_CSS = GLib.build_filenamev([GLib.get_user_runtime_dir(), 'pharos-glass.css']);

const radiusOf = w => w.get_theme_node().get_border_radius(St.Corner.TOPLEFT);

export default class PharosDesktop extends Extension {
    enable() {
        this._signals = new Signals();

        // Log in to the desktop itself rather than to the overview.
        if (Main.layoutManager._startingUp) {
            const mode = Main.sessionMode, had = mode.hasOverview;
            mode.hasOverview = false;
            const id = Main.layoutManager.connect('startup-complete', () => {
                mode.hasOverview = had;
                Main.layoutManager.disconnect(id);
            });
        }
        this._tracked = new Map();   // target actor -> {glass, kind}
        this._windows = new Map();   // Meta.WindowActor -> glass
        this._known = new Map();     // child of the uiGroup -> forget()
        this._edges = new Set();
        this._open = new Map();      // surface on the screen -> {top: child of the uiGroup, kind}

        // The shell normally stays dark in both styles; let it follow the user.
        this._oldScheme = Main.sessionMode.colorScheme;
        Main.sessionMode.colorScheme = 'prefer-light';

        const settings = St.Settings.get();
        this._variant = Main.getStyleVariant() === 'light' ? 'light' : 'dark';
        for (const what of ['color-scheme', 'high-contrast'])
            this._signals.on(settings, `notify::${what}`, () => this._syncVariant());

        // Our own copy of the wallpaper. The desktop's copy is culled wherever an
        // opaque window covers it, which would leave dark holes in the glass.
        this._bgGroup = new Meta.BackgroundGroup({opacity: 0});
        Main.layoutManager.uiGroup.insert_child_at_index(this._bgGroup, 0);
        this._syncBackgrounds();
        this._signals.on(Main.layoutManager, 'monitors-changed', () => this._syncBackgrounds());
        const bg = this._bgGroup;
        // Blurred once for all windows; each shows its part of it, also while it moves.
        this._soft = new Soft(bg, 70);
        Main.layoutManager.uiGroup.insert_child_above(this._soft, bg);

        // While the computer is about to get too hot (pharos-pace), glass shows the wallpaper instead of what moves below
        // it: nothing has to be blurred anew in every frame. Virtual computers have no such service.
        this._ground = global.window_group;
        const strained = Gio.File.new_for_path('/run/pharos-pace/strained');
        if (strained.get_parent().query_exists(null)) {
            this._pace = strained.monitor_file(Gio.FileMonitorFlags.NONE, null);
            const ground = () => strained.query_exists(null) ? this._soft : global.window_group;
            this._signals.on(this._pace, 'changed', () => this._setGround(ground()));
            this._ground = ground();
        }

        // Overview: the wallpaper itself, melted.
        this._melt = new Glass({
            source: bg, pad: 6,
            look: {...this._look('window'), blur: 90},
        });
        // stretched a touch, so the wide blur never reaches past the screen edge, where there is nothing but grey
        this._melt._clone.set_pivot_point(0.5, 0.5);
        this._melt._clone.set_scale(1.04, 1.04);
        Main.layoutManager.overviewGroup.insert_child_at_index(this._melt, 0);
        this._melt.show();

        // what is left of a window that was put away is neither an app nor something for the overview
        this._inject = new InjectionManager();
        this._inject.overrideMethod(Shell.AppSystem.prototype, 'get_running', original => function () {
            return original.call(this).filter(app => !app.is_window_backed() || !app.get_windows().every(isRemnant));
        });
        // one that comes while the overview is open has no name and picture yet either
        this._inject.overrideMethod(Workspace.prototype, '_isOverviewWindow', original => function (win) {
            return original.call(this, win) && (this.mapped || !isRemnant(win));
        });

        // an app that is still leaving opens anew once it is gone; until then a window with a question can be brought forward
        this._inject.overrideMethod(Shell.App.prototype, 'activate', original => function () {
            const open = () => original.call(this);
            if (!afterQuit(this, open) || this.get_n_windows())
                open();
        });
        this._inject.overrideMethod(Shell.App.prototype, 'open_new_window', original => function (workspace) {
            const open = () => original.call(this, workspace);
            if (!afterQuit(this, open))
                open();
        });

        this._settings = this.getSettings();
        this._plates = new Plates(this.dir, this._settings);
        this._dock = new Dock(this._settings, () => run('gnome-control-center', 'multitasking'));
        this._dockGlass = new Glass({source: this._ground, look: this._look('dock'), pad: 34});
        Main.layoutManager.uiGroup.insert_child_below(this._dockGlass, this._dock.actor);

        this._launcher = new Launcher(this._dock);
        this._launcherGlass = this._launcher.surfaces.map(target => {
            const glass = new Glass({source: this._ground, look: this._look('menu'), pad: 44});
            Main.layoutManager.uiGroup.insert_child_below(glass, this._launcher.actor);
            return {target, glass};
        });

        this._genie = new Genie(this._dock);
        this._windowRules = this._dock.windows = new Windows(this._settings, this._genie);
        this._windowRules.onAttention = (app, win) => this._dock.attend(app, win);
        this._spotlight = new Spotlight(this._dock);
        this._spotlightGlass = new Glass({source: this._ground, look: this._look('menu'), pad: 44});
        Main.layoutManager.uiGroup.insert_child_below(this._spotlightGlass, this._spotlight.actor);
        this._shortcuts = new Shortcuts(this._settings);
        this._menuBar = new MenuBar(this.dir, this._settings, this._windowRules, {spotlight: () => this._spotlight.toggle(), shortcuts: this._shortcuts});
        this._desktop = this._menuBar.desktop = new Desktop(this._settings, this._windowRules);
        this._connect = new Connect(this._windowRules, this._desktop);
        Main.wm.addKeybinding('spotlight', this._settings, Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW | Shell.ActionMode.POPUP, () => this._spotlight.toggle());
        Main.wm.addKeybinding('dock-hiding', this._settings, Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL, () => this._settings.set_boolean('dock-autohide', !this._settings.get_boolean('dock-autohide')));
        // "Show all apps" of Settings opens our launcher
        Main.wm.removeKeybinding(APPS);
        this._addAppsKey(() => this._launcher.toggle());
        this._corner();
        this._language = new Language();
        this._touches = new Touches();

        // The step back behind a dialog: full strength turns light glass to mud.
        const self = this;
        this._inject.overrideMethod(WindowDimmer.prototype, 'setDimmed', original => function (dimmed, animate) {
            original.call(this, dimmed, animate);
            if (!dimmed || self._variant !== 'light')
                return;
            this.actor.ease_property(`@effects.${this.name}.brightness`, new Cogl.Color({red: 116, green: 112, blue: 119, alpha: 255}), {
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                duration: animate ? 250 : 0,
                onStopped: () => this._syncEnabled(true),
            });
        });

        // From light to dark and back. GNOME skips the fade while the last one still runs;
        // here the new one starts from whatever is on the screen at that moment.
        this._inject.overrideMethod(Object.getPrototypeOf(Main.layoutManager.screenTransition), 'run', () => function () {
            const rect = new Mtk.Rectangle({width: global.screen_width, height: global.screen_height});
            const [, , , scale] = global.stage.get_capture_final_size(rect);
            this.content = ownPicture(() => global.stage.paint_to_content(rect, scale, null, Clutter.PaintFlag.NO_CURSORS));
            this.remove_all_transitions();
            this.opacity = 255;
            Main.uiGroup.set_child_above_sibling(this, null);
            this.show();
            self._fade();
        });

        this._signals.on(global.window_manager, 'map', (_wm, a) => this._addWindow(a));
        for (const a of global.get_window_actors())
            this._addWindow(a);

        const {uiGroup} = Main.layoutManager;
        const last = this._edge(uiGroup);
        this._rise = () => uiGroup.get_last_child() === last || uiGroup.set_child_above_sibling(last, null);
        this._signals.on(uiGroup, 'child-added', (_g, top) => this._search(top));
        this._signals.on(uiGroup, 'child-removed', (_g, top) => this._known.get(top)?.());
        uiGroup.get_children().forEach(top => this._search(top));
        this._signals.on(global.stage, 'before-paint', () => this._tick());
        settings.notify('color-scheme');
        global.stage.queue_redraw();
        try {
            GLib.file_set_contents(GLASS_CSS, GLib.file_get_contents(this.dir.get_child('glass.css').get_path())[1]);
        } catch (e) {
            logError(e, 'PharOS');
        }
    }

    disable() {
        // locking also lands here; the glass is back before anyone can see the apps
        if (!Main.sessionMode.isLocked)
            GLib.unlink(GLASS_CSS);
        this._signals.clear();
        this._signals = null;
        this._inject.clear();
        this._inject = null;
        for (const {glass} of this._tracked.values())
            glass.destroy();
        this._tracked.clear();
        for (const forget of this._known.values())
            forget();
        for (const edge of this._edges)
            edge.destroy();
        for (const w of this._windows.values()) {
            for (const [o, id] of w.ids)
                o.disconnect(id);
            w.glass.destroy();
        }
        this._windows.clear();
        Main.wm.removeKeybinding('spotlight');
        Main.wm.removeKeybinding('dock-hiding');
        Main.wm.removeKeybinding(APPS);
        this._addAppsKey(() => Main.overview._overview.controls._toggleAppsPage());
        this._shortcuts.destroy();
        this._shortcuts = null;
        this._desktop.destroy();
        this._connect.destroy();
        this._menuBar.destroy();
        this._spotlightGlass.destroy();
        this._spotlight.destroy();
        this._windowRules.destroy();
        this._genie.destroy();
        this._connect = this._desktop = this._menuBar = this._spotlight = this._spotlightGlass = this._windowRules = this._genie = null;
        this._corner(false);
        this._language.destroy();
        this._language = null;
        this._touches.destroy();
        this._touches = null;
        dropKeyboard();
        for (const {glass} of this._launcherGlass)
            glass.destroy();
        this._launcher.destroy();
        this._launcher = this._launcherGlass = null;
        this._dockGlass.destroy();
        this._dock.destroy();
        this._plates.destroy();
        this._settings = this._plates = null;
        this._melt.destroy();
        for (const b of this._bgManagers)
            b.destroy();
        this._soft.destroy();
        this._bgGroup.destroy();
        this._dock = this._dockGlass = this._melt = this._known = this._edges = this._rise = this._open = this._bgManagers = this._soft = this._ground = this._pace = this._bgGroup = null;
        Main.sessionMode.colorScheme = this._oldScheme;
        St.Settings.get().notify('color-scheme');
    }

    // whether nothing is left to be prepared (login@pharos opens the desktop then)
    get complete() {
        return this._launcher.complete;
    }

    _addAppsKey(open) {
        const settings = new Gio.Settings({schema_id: 'org.gnome.shell.keybindings'});
        Main.wm.addKeybinding(APPS, settings, Meta.KeyBindingFlags.IGNORE_AUTOREPEAT, Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW, open);
    }

    // volume and brightness show up small, under the right end of the menu bar
    _corner(on = true) {
        const A = Clutter.ActorAlign, all = () => {
            for (const w of Main.osdWindowManager._osdWindows) {
                w?.set({x_align: on ? A.END : A.CENTER, y_align: on ? A.START : A.END, translation_y: 0});
                w?.disconnectObject(this);
                if (on) {
                    // below a notification, if one is there
                    w?.connectObject('show', () => {
                        const {_banner: banner, _bannerBin: bin} = Main.messageTray;
                        w.translation_y = banner ? bin.height : 0;
                    }, this);
                }
            }
        };
        all();
        if (on)
            this._signals.on(Main.layoutManager, 'monitors-changed', all);
        // the search field of the overview shows itself once there is something in it
        const {searchEntry: entry} = Main.overview;
        if (!entry)
            return;
        entry.opacity = on && !entry.text ? 0 : 255;
        if (on)
            this._signals.on(entry.clutter_text, 'text-changed', () => entry.ease({opacity: entry.text ? 255 : 0, duration: 120, mode: Clutter.AnimationMode.EASE_OUT_QUAD}));
    }

    _syncBackgrounds() {
        for (const b of this._bgManagers ?? [])
            b.destroy();
        this._bgManagers = Main.layoutManager.monitors.map((_m, monitorIndex) =>
            new Background.BackgroundManager({container: this._bgGroup, monitorIndex}));
    }

    _look(kind) {
        return LOOKS[this._variant][kind];
    }

    // The old picture waits until the shell has drawn itself anew, however long that takes,
    // and then a moment longer for the apps.
    _fade() {
        const old = Main.layoutManager.screenTransition;
        global.stage.disconnectObject(old);
        global.stage.connectObject('after-paint', () => {
            global.stage.disconnectObject(old);
            old.ease({opacity: 0, delay: 250, duration: 500, mode: Clutter.AnimationMode.EASE_OUT_QUAD, onComplete: () => old.hide()});
        }, old);
    }

    _syncVariant() {
        // Settings asks for the fade first and changes the style a moment later
        if (Main.layoutManager.screenTransition.visible)
            this._fade();
        this._variant = Main.getStyleVariant() === 'light' ? 'light' : 'dark';
        // GNOME has a single style sheet for high contrast, a dark one; the light one goes on top of it
        const sheet = this._variant === 'light' && St.Settings.get().high_contrast ? '/usr/share/pharos/theme/gnome-shell-light.css' : null;
        if ((Main.getThemeStylesheet()?.get_path() ?? null) !== sheet) {
            Main.setThemeStylesheet(sheet);
            Main.loadTheme();
        }
        this._spotlightGlass.setLook(this._look('menu'));
        this._dockGlass.setLook(this._look('dock'));
        for (const {glass} of this._launcherGlass)
            glass.setLook(this._look('menu'));
        this._melt.setLook({...this._look('window'), blur: 90});
        for (const {glass, kind} of this._tracked.values())
            glass.setLook(this._look(kind));
        for (const {glass} of this._windows.values())
            glass.setLook(this._look('window'));
    }

    // Runs only on frames the shell is already drawing.
    _tick() {
        if (Main.overview.visible)
            this._melt.place(0, 0, global.stage.width, global.stage.height, 0);

        this._dock.sync();
        this._dockGlass.onCanvas(...this._dock.canvas);
        this._follow(this._dock.background, this._dockGlass, this._dock.radius);
        if (this._dockGlass.visible) {
            // a wallpaper that nothing moves in front of has to be blurred only once
            const plain = Main.overview.visible || !this._dock.near && !this._desktop.reaches(this._dock.room);
            const behind = plain ? this._bgGroup : global.window_group;
            if (this._dockGlass._clone.source !== behind)
                this._dockGlass._clone.source = behind;
        }
        for (const {target, glass} of this._launcherGlass) {
            if (target.mapped)
                glass.onCanvas(...this._launcher.canvasOf(target));
            this._follow(target, glass);
        }

        if (this._spotlight.actor.visible)
            this._spotlightGlass.onCanvas(...this._spotlight.canvas);
        this._follow(this._spotlight.surface, this._spotlightGlass);

        for (const [target, {glass}] of this._tracked) {
            if (!this._open.has(target)) {
                glass.destroy();
                this._tracked.delete(target);
            }
        }
        for (const [target, {top, kind}] of this._open) {
            let t = this._tracked.get(target);
            if (!t) {
                const glass = new Glass({source: this._ground, look: this._look(kind), pad: 44});
                Main.layoutManager.uiGroup.insert_child_below(glass, top);
                if (target.has_style_class_name('notification-banner'))
                    privacy()?.vanish?.(glass, target);
                t = {glass, kind};
                this._tracked.set(target, t);
            }
            this._follow(target, t.glass);
        }
    }

    // St marks the first and the last visible child of everything for the style sheet. A menu that opens would get both
    // marks, and all its hundreds of parts would be styled anew. Two empty ones at the edges take them instead.
    _edge(parent) {
        const [first, last] = [0, 1].map(() => {
            const edge = new St.Widget({name: 'pharosEdge'});
            this._edges.add(edge);
            edge.connect('destroy', () => this._edges?.delete(edge));
            return edge;
        });
        parent.insert_child_at_index(first, 0);
        parent.add_child(last);
        return last;
    }

    // Looks once for the surface in a child of the uiGroup, and from then on hears of it. GNOME puts one into something
    // that is already there in two places only: a notification into its box, the list of apps into the switcher.
    _search(top) {
        const {panelBox, overviewGroup} = Main.layoutManager;
        if (top.name === 'pharosEdge')
            return;
        this._rise();
        if (top instanceof Glass || [global.window_group, panelBox, overviewGroup, this._bgGroup, this._soft, this._dock.actor, this._launcher.actor, this._spotlight.actor].includes(top))
            return;
        if (top.get_first_child()?.has_style_class_name?.('popup-menu-boxpointer'))
            this._edge(top);
        const boxes = new Set([top, ...top.get_children()]), [target, kind] = findSurface(top) ?? [], known = {};
        const forget = () => {
            for (const actor of [...boxes, target])
                actor?.disconnectObject(known);
            this._known.delete(top);
            this._open.delete(target);
        };
        const again = () => {
            forget();
            this._search(top);
        };
        this._known.set(top, forget);
        top.connectObject('notify::visible', this._rise, known);      // a menu goes to the top when it opens
        for (const box of boxes)
            box.connectObject('child-added', again, 'destroy', () => boxes.delete(box), known);
        const look = () => {
            if (target.mapped)
                this._open.set(target, {top, kind});
            else
                this._open.delete(target);
        };
        if (target) {
            target.connectObject('notify::mapped', look, 'destroy', () => this._open.delete(target), known);
            look();
        }
    }

    _follow(target, glass, radius = null) {
        const alpha = target.mapped ? target.get_paint_opacity() : 0;
        const [w, h] = target.get_transformed_size();
        const show = alpha > 2 && w > 4 && h > 4;
        if (glass.visible !== show)
            glass.visible = show;
        if (!show)
            return;
        const [x, y] = target.get_transformed_position();
        glass.place(x, y, w, h, Math.min(radius ?? radiusOf(target), h / 2));
        if (glass.opacity !== alpha)
            glass.opacity = alpha;
    }

    _setGround(source) {
        if (source === this._ground)
            return;
        this._ground = source;
        for (const {glass} of [{glass: this._dockGlass}, {glass: this._spotlightGlass}, ...this._launcherGlass, ...this._tracked.values()])
            glass.setSource(source);
    }

    // Glass inside GTK 4 windows, under the client's translucent surface.
    _addWindow(actor) {
        const win = actor.meta_window;
        if (!win || this._windows.has(actor) ||
            ![Meta.WindowType.NORMAL, Meta.WindowType.DIALOG, Meta.WindowType.MODAL_DIALOG, Meta.WindowType.UTILITY].includes(win.get_window_type()))
            return;
        if (!usesGtk4(win))
            return;
        const glass = new Glass({
            source: this._soft,
            look: this._look('window'), pad: 6,
        });
        actor.insert_child_at_index(glass, 0);
        const sync = () => {
            const f = win.get_frame_rect(), b = win.get_buffer_rect();
            const flat = win.is_fullscreen() || win.get_maximize_flags() !== 0;
            const k = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            glass.place(f.x - b.x, f.y - b.y, f.width, f.height, flat ? 0 : 15 * k, f.x, f.y);
            glass.show();
        };
        const ids = [
            [win, win.connect('position-changed', sync)],
            [win, win.connect('size-changed', sync)],
            [actor, actor.connect('destroy', () => this._windows.delete(actor))],
        ];
        this._windows.set(actor, {glass, ids});
        sync();
    }
}
