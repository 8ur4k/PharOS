// The PharOS dock: Files, Apps, then the apps | divider | Downloads, Trash.
// Lives off screen until the pointer reaches the edge. Never reserves space, so
// every native measurement (overview, maximised windows) stays stock.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as AppFavorites from 'resource:///org/gnome/shell/ui/appFavorites.js';
import * as DND from 'resource:///org/gnome/shell/ui/dnd.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {Flyout} from './flyout.js';
import {emptyTrash} from './menubar.js';
import {EASE, Signals, afterQuit, findApp, leaving, meets, openUri, openWith, rtl, visibleWindows} from './util.js';
import {FILES} from './windows.js';

const EDGE_GAP = 7;
const DWELL = 70;        // ms at the edge before the dock comes up
const HOP = 680;         // ms from the ground and back
const NAMELESS = 2500;   // ms before a window without an app gets an icon
const LEAVE = 260;       // ms outside before it goes away
const TYPES = [Meta.WindowType.NORMAL, Meta.WindowType.DIALOG, Meta.WindowType.MODAL_DIALOG, Meta.WindowType.UTILITY];

const Item = GObject.registerClass(
class PharosDockItem extends St.Button {
    _init(dock, label) {
        super._init({
            style_class: 'pharos-dock-item',
            button_mask: St.ButtonMask.PRIMARY | St.ButtonMask.MIDDLE,
            can_focus: true,
            reactive: true,
            accessible_name: label,
            track_hover: true,
        });
        this.dock = dock;
        // a dock that is always there is reached without touching the edge
        this.connect('notify::hover', () => this.hover && dock._watch());
        this.tipText = label;
        // St.Button insists on centring its child, so free placement happens one level down
        this.face = new St.Widget({layout_manager: new Clutter.FixedLayout(), x_expand: true, y_expand: true});
        this.set_child(this.face);
        this.slide = new St.Adjustment({actor: this, value: 0, lower: -9999, upper: 9999});
        this.slide.connect('notify::value', () => dock.layout());
        this._delegate = this;
        this.space = new St.Adjustment({actor: this, value: 0, lower: 0, upper: 1});
        this.space.connect('notify::value', () => dock.layout());
        this.holder = new St.Widget({layout_manager: new Clutter.BinLayout(), reactive: false});
        this.face.add_child(this.holder);
        this.dot = new St.Widget({style_class: 'pharos-dock-dot', visible: false});
        this.face.add_child(this.dot);
        const secondary = new Clutter.ClickGesture({required_button: Clutter.BUTTON_SECONDARY, recognize_on_press: true});
        secondary.connect('recognize', () => this.openMenu());
        this.add_action(secondary);
        this.connect('popup-menu', () => this.openMenu());
        this.connect('destroy', () => {
            this.land();
            this._menu?.destroy();
        });
    }

    appear(animate) {
        if (animate)
            this.space.ease(1, {duration: 220, mode: EASE});
        else
            this.space.value = 1;
    }

    vanish() {
        if (this._leaving)
            return;
        this._leaving = true;
        this.reactive = false;
        this.ease({opacity: 0, duration: 160, mode: EASE});
        this.space.ease(0, {duration: 200, mode: EASE, onComplete: () => this.destroy()});
    }

    // The texture is drawn once at the largest size and scaled down from there.
    reload(texture) {
        const old = this.holder.get_children(), k = texture / (this._texture ?? texture);
        this._texture = texture;
        // the old picture stays underneath until the new one has loaded
        for (const o of old) {
            o.set_pivot_point(0.5, 0.5);
            o.set_scale(o.scale_x * k, o.scale_y * k);
            if (!o._phOld) {
                o._phOld = true;
                GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, 260, () => {
                    if (o.get_parent())
                        o.destroy();
                });
            }
        }
        const icon = this.makeIcon(texture);
        icon.x_align = icon.y_align = Clutter.ActorAlign.CENTER;
        icon.x_expand = icon.y_expand = true;
        this.holder.add_child(icon);
        this._full_px = texture * this.dock.sf;
        this.holder.set_size(this._full_px, this._full_px);
    }

    resize(s) {
        const k = s / this._full_px;
        this.holder.set_scale(k, k);
    }

    handleDragOver(source) {
        return this.dock.handleDragOver(source);
    }

    acceptDrop(source) {
        return this.dock.acceptDrop(source);
    }

    get menuOpen() {
        return !!this._menu?.isOpen;
    }

    openMenu() {
        this._menu?.destroy();
        const side = {bottom: St.Side.BOTTOM, left: St.Side.LEFT, right: St.Side.RIGHT}[this.dock.position];
        const menu = new PopupMenu.PopupMenu(this, 0.5, side);
        this._menu = menu;
        menu.actor.add_style_class_name('pharos-dock-menu');
        Main.uiGroup.add_child(menu.actor);
        menu.actor.hide();
        this.buildMenu(menu);
        if (menu.isEmpty()) {
            menu.destroy();
            this._menu = null;
            return;
        }
        this._manager = new PopupMenu.PopupMenuManager(this);
        this._manager.addMenu(menu);
        this.dock.hold();
        menu.open();
    }

    buildMenu() {}

    // Hops until the app is there. The height comes from the clock alone, so a late frame
    // costs nothing but itself: the icon is always where it should be, and always lands.
    bounce(stillWaiting) {
        if (this._hop || !this.dock.settings.get_boolean('dock-bounce') || !St.Settings.get().enable_animations)
            return;
        const {position} = this.dock, axis = position === 'bottom' ? 'translation_y' : 'translation_x';
        const height = this.dock.size * (position === 'left' ? 0.46 : -0.46), start = GLib.get_monotonic_time() / 1000;
        const hop = this._hop = new Clutter.Timeline({actor: this.dock.actor, duration: 1000, repeat_count: -1});
        this.dock.hold();
        let jump = 0;
        hop.connect('new-frame', () => {
            const t = (GLib.get_monotonic_time() / 1000 - start) / HOP, now = Math.floor(t), p = t - now;
            if (now !== jump) {
                jump = now;
                if (now >= 30 || !stillWaiting()) {
                    this.land();
                    this[axis] = 0;
                    return;
                }
            }
            this[axis] = height * 4 * p * (1 - p);
        });
        hop.start();
    }

    land() {
        this._hop?.stop();
        this._hop = null;
    }
});

const AppItem = GObject.registerClass(
class PharosDockAppItem extends Item {
    // fixed: always there, always in the same place
    _init(dock, app, fixed = false) {
        super._init(dock, app.get_name());
        this.app = app;
        this.fixed = fixed;
        this.connect('clicked', (_b, button) => this._activate(button));
        app.connectObject(
            'notify::state', () => this.sync(),
            'windows-changed', () => dock.syncGeometry(), this);
        this.sync();
        if (fixed)
            return;
        this._draggable = DND.makeDraggable(this);
        this._draggable.connect('drag-begin', () => {
            this.opacity = 0;
            dock.beginDrag(this);
        });
        const done = () => {
            this.opacity = this._pulled ? 0 : 255;
            dock.endDrag(this);
        };
        this._draggable.connect('drag-cancelled', () => dock.dragLeft(this, this._draggable._dragActor));
        this._draggable.connect('drag-end', done);
    }

    makeIcon(size) {
        return this.app.create_icon_texture(size);
    }

    sync() {
        this.dot.visible = (this.fixed || this.app.state !== Shell.AppState.STOPPED || leaving.has(this.app)) && this.dock.settings.get_boolean('dock-dots');
    }

    // files dropped on an app open in it
    handleDragOver(source) {
        return source?.desktopFiles ? DND.DragMotionResult.COPY_DROP : super.handleDragOver(source);
    }

    acceptDrop(source) {
        if (!source?.desktopFiles)
            return super.acceptDrop(source);
        openWith(this.app, source.desktopFiles);
        return true;
    }

    getDragActor() {
        return this.app.create_icon_texture(this.dock.size);
    }

    getDragActorSource() {
        return this.holder;
    }

    _activate(button) {
        const mods = global.get_pointer()[2];
        const wantsNew = button === Clutter.BUTTON_MIDDLE || (mods & Clutter.ModifierType.CONTROL_MASK);
        if (this.app.state === Shell.AppState.STOPPED || (wantsNew && this.app.can_open_new_window())) {
            if (this.app.state === Shell.AppState.STOPPED)
                this.app.activate();
            else
                this.app.open_new_window(-1);
            this.bounce(() => this.app.state === Shell.AppState.STARTING || leaving.has(this.app));
        } else {
            const wins = visibleWindows(this.app);
            this.dock.windows.show(this.app);
            if (wins.length && wins.every(w => w.minimized))
                Main.activateWindow(wins[0]);
            else
                this.app.activate();
        }
        Main.overview.hide();
    }

    buildMenu(menu) {
        const {app} = this, id = app.get_id(), info = app.get_app_info();
        const running = app.state !== Shell.AppState.STOPPED;
        const wins = visibleWindows(app);
        for (const w of wins.slice(0, 12)) {
            const it = menu.addAction(w.title || app.get_name(), () => Main.activateWindow(w));
            it.label.clutter_text.ellipsize = 3;
            it.setOrnament(w.has_focus() ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE);
        }
        if (wins.length)
            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        if (running && app.can_open_new_window())
            menu.addAction(_('New Window'), () => app.open_new_window(-1));
        for (const a of info?.list_actions() ?? []) {
            if (a === 'new-window')
                continue;
            menu.addAction(info.get_action_name(a), e => {
                const open = () => info.launch_action(a, global.create_app_launch_context(e?.get_time?.() ?? 0, -1));
                if (!afterQuit(app, open))
                    open();
            });
        }
        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        const options = this.fixed ? null : this._options(menu, id, info);

        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        if (running) {
            menu.addAction(_('Show All Windows'), () => Main.overview.show());
            if (wins.some(w => !w.minimized))
                menu.addAction(_('Hide'), () => this.dock.windows.hide(app));
            else if (wins.length)
                menu.addAction(_('Show'), () => wins.forEach(w => w.unminimize()));
            if (!this.fixed)
                menu.addAction(_('Quit'), () => this.dock.windows.quit(app));
        } else {
            menu.addAction(_('Open'), () => this._activate(Clutter.BUTTON_PRIMARY));
        }
        // keep one text edge: room for the tick everywhere
        for (const list of [wins.length ? menu : null, options?.menu]) {
            for (const it of list?._getMenuItems() ?? []) {
                if (it._ornament === PopupMenu.Ornament.HIDDEN)
                    it.setOrnament?.(PopupMenu.Ornament.NONE);
            }
        }
    }

    _options(menu, id, info) {
        const options = new Flyout(_('Options'));
        menu.addMenuItem(options);
        const favs = AppFavorites.getAppFavorites();
        if (info) {
            const pinned = favs.isFavorite(id);
            options.menu.addAction(pinned ? _('Remove from Dock') : _('Keep in Dock'), () => {
                if (pinned)
                    favs.removeFavorite(id);
                else
                    favs.addFavorite(id);
            });
            const link = Gio.File.new_for_path(GLib.build_filenamev([GLib.get_user_config_dir(), 'autostart', id]));
            const auto = link.query_exists(null);
            const login = options.menu.addAction(_('Open at Login'), () => {
                try {
                    if (auto) {
                        link.delete(null);
                    } else {
                        GLib.mkdir_with_parents(link.get_parent().get_path(), 0o755);
                        Gio.File.new_for_path(info.get_filename()).copy(link, Gio.FileCopyFlags.OVERWRITE, null, null);
                    }
                } catch (e) {
                    Main.notifyError(_('The login setting could not be changed'), e.message);
                }
            });
            login.setOrnament(auto ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE);
            options.menu.addAction(_('Show in Files'), () => showInFiles(info.get_filename()));
        }
        return options;
    }
});

function showInFiles(path) {
    Gio.DBus.session.call('org.freedesktop.FileManager1', '/org/freedesktop/FileManager1',
        'org.freedesktop.FileManager1', 'ShowItems',
        new GLib.Variant('(ass)', [[GLib.filename_to_uri(path, null)], '']),
        null, Gio.DBusCallFlags.NONE, -1, null, null);
}

const AppsItem = GObject.registerClass(
class PharosDockAppsItem extends Item {
    _init(dock) {
        super._init(dock, _('Apps'));
        this.connect('clicked', () => dock.launcher.toggle());
    }

    makeIcon(size) {
        return new St.Icon({icon_name: 'pharos-apps', fallback_icon_name: 'view-app-grid-symbolic', icon_size: size});
    }
});

const DownloadsItem = GObject.registerClass(
class PharosDockDownloadsItem extends Item {
    _init(dock) {
        super._init(dock, _('Downloads'));
        this._dir = Gio.File.new_for_path(GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DOWNLOAD) ?? GLib.get_home_dir());
        this.connect('clicked', () => this._openStack().catch(logError));
    }

    handleDragOver(source) {
        return source?.desktopFiles ? DND.DragMotionResult.MOVE_DROP : super.handleDragOver(source);
    }

    acceptDrop(source) {
        if (!source?.desktopFiles)
            return super.acceptDrop(source);
        source.desktop.move(source.desktopFiles, this._dir);
        return true;
    }

    makeIcon(size) {
        return new St.Icon({icon_name: 'folder-download', icon_size: size});
    }

    async _openStack() {
        this._files = await recentFiles(this._dir, 9);
        this._stack = true;
        this.openMenu();
        this._stack = false;
    }

    buildMenu(menu) {
        if (this._stack) {
            for (const f of this._files) {
                const it = new PopupMenu.PopupImageMenuItem(f.name, f.icon);
                it.label.clutter_text.ellipsize = 2;
                it.connect('activate', () => openUri(f.uri));
                it.add_style_class_name('pharos-stack-item');
                menu.addMenuItem(it);
            }
            if (!this._files.length)
                menu.addMenuItem(new PopupMenu.PopupMenuItem(_('Nothing downloaded yet'), {reactive: false}));
            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        }
        menu.addAction(_('Open in Files'), () => openUri(this._dir.get_uri()));
    }
});

function recentFiles(dir, max) {
    return new Promise(resolve => {
        dir.enumerate_children_async('standard::name,standard::display-name,standard::icon,standard::is-hidden,time::modified',
            Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, null, (_d, res) => {
                let en;
                try {
                    en = dir.enumerate_children_finish(res);
                } catch {
                    resolve([]);
                    return;
                }
                en.next_files_async(400, GLib.PRIORITY_DEFAULT, null, (_e, r) => {
                    let list = [];
                    try {
                        list = en.next_files_finish(r);
                    } catch {}
                    resolve(list.filter(i => !i.get_is_hidden())
                        .sort((a, b) => b.get_attribute_uint64('time::modified') - a.get_attribute_uint64('time::modified'))
                        .slice(0, max)
                        .map(i => ({name: i.get_display_name(), icon: i.get_icon(), uri: dir.get_child(i.get_name()).get_uri()})));
                });
            });
    });
}

const TrashItem = GObject.registerClass(
class PharosDockTrashItem extends Item {
    _init(dock) {
        super._init(dock, _('Trash'));
        this._full = false;
        this._file = Gio.File.new_for_uri('trash:///');
        this.connect('clicked', () => openUri('trash:///'));
        try {
            this._monitor = this._file.monitor_directory(Gio.FileMonitorFlags.NONE, null);
            this._monitor.connect('changed', () => this._check());
        } catch {}
        this.connect('destroy', () => {
            this._monitor?.cancel();
            this._gone = true;
        });
        this._check();
    }

    _check() {
        this._file.query_info_async('trash::item-count', Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, null, (f, res) => {
            if (this._gone)
                return;
            let full = false;
            try {
                full = f.query_info_finish(res).get_attribute_uint32('trash::item-count') > 0;
            } catch {}
            if (full !== this._full) {
                this._full = full;
                if (this._texture)
                    this.reload(this._texture);
            }
        });
    }

    // files from the desktop can be thrown in
    handleDragOver(source) {
        return source?.desktopFiles ? DND.DragMotionResult.MOVE_DROP : super.handleDragOver(source);
    }

    acceptDrop(source) {
        if (!source?.desktopFiles)
            return super.acceptDrop(source);
        source.desktop.trash(source.desktopFiles);
        return true;
    }

    makeIcon(size) {
        return new St.Icon({icon_name: this._full ? 'user-trash-full' : 'user-trash', icon_size: size});
    }

    buildMenu(menu) {
        menu.addAction(_('Open'), () => openUri('trash:///'));
        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        const empty = menu.addAction(_('Empty Trash'), () => emptyTrash());
        empty.setSensitive(this._full);
    }
});

const Divider = GObject.registerClass(
class PharosDockDivider extends Item {
    _init(dock) {
        super._init(dock, '');
        this.add_style_class_name('pharos-dock-divider');
        this.holder.hide();
        this.line = new St.Widget({style_class: 'pharos-dock-line'});
        this.face.add_child(this.line);
        this.fraction = 0.36;
        const pan = new Clutter.PanGesture({begin_threshold: 1});
        pan.connect('recognize', () => {
            this._from = [...global.get_pointer().slice(0, 2), dock.size];
            dock.beginResize();
        });
        pan.connect('pan-update', () => {
            const [x, y] = global.get_pointer(), [x0, y0, s] = this._from;
            const d = {bottom: y0 - y, left: x - x0, right: x0 - x}[dock.position];
            dock.aimSize(s + d * 0.8);
        });
        const end = () => dock.endResize();
        pan.connect('end', end);
        pan.connect('cancel', end);
        this.add_action(pan);
        this.orient();
    }

    orient() {
        this.set_cursor_type(this.dock.position === 'bottom' ? Clutter.CursorType.NS_RESIZE : Clutter.CursorType.EW_RESIZE);
    }

    reload() {
        this._texture = 1;
    }

    resize() {}

    buildMenu(menu) {
        const s = this.dock.settings, flip = k => s.set_boolean(k, !s.get_boolean(k));
        menu.addAction(s.get_boolean('dock-autohide') ? _('Turn Hiding Off') : _('Turn Hiding On'), () => flip('dock-autohide'));
        menu.addAction(s.get_boolean('dock-magnify') ? _('Turn Magnification Off') : _('Turn Magnification On'), () => flip('dock-magnify'));
        const where = new Flyout(_('Position on Screen'));
        for (const [k, t] of [['left', _('Left')], ['bottom', _('Bottom')], ['right', _('Right')]]) {
            where.menu.addAction(t, () => s.set_string('dock-position', k))
                .setOrnament(this.dock.position === k ? PopupMenu.Ornament.DOT : PopupMenu.Ornament.NO_DOT);
        }
        menu.addMenuItem(where);
        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        menu.addAction(_('Dock Settings…'), () => this.dock.openPrefs());
    }
});

export class Dock {
    constructor(settings, openPrefs) {
        const lm = Main.layoutManager;
        this.settings = settings;
        this.openPrefs = openPrefs;
        this._signals = new Signals();
        this._apps = new Map();
        this._nameless = new WeakMap();
        this._shown = false;
        this._revealed = false;
        this._pollId = 0;
        this._readSize();
        this.position = settings.get_string('dock-position');

        this.actor = new St.Widget({name: 'pharosDock', reactive: false, layout_manager: new Clutter.FixedLayout()});
        this.bar = new St.Widget({style_class: 'pharos-dock-bar', reactive: true});
        this.bar._delegate = this;
        this.actor.add_child(this.bar);
        this.mag = new St.Adjustment({actor: this.actor, value: 0, lower: 0, upper: 1});
        this.mag.connect('notify::value', () => this.layout());
        // one clock for everything that follows the pointer, tied to the screen's frames
        this._clock = new Clutter.Timeline({actor: this.actor, duration: 1000, repeat_count: -1});
        this._clock.connect('new-frame', () => this._frame());

        this.tip = new St.Label({style_class: 'dash-label pharos-dock-tip', opacity: 0});
        this.tip.set_size(-1, -1);
        lm.addTopChrome(this.tip);
        Shell.util_set_hidden_from_pick(this.tip, true);

        lm.addChrome(this.actor, {affectsStruts: false, trackFullscreen: true});
        lm.uiGroup.set_child_above_sibling(this.actor, lm.overviewGroup);
        this.edge = new St.Widget({name: 'pharosDockEdge', reactive: true, track_hover: true});
        lm.addChrome(this.edge, {affectsStruts: false, trackFullscreen: true});
        lm.uiGroup.set_child_below_sibling(this.edge, this.actor);
        this.edge.connect('notify::hover', e => e.hover && this._watch());
        // while something is dragged nothing gets hover, so the edge is felt here
        this._dragMonitor = {dragMotion: ({x, y}) => {
            if (this._m && this._atEdge(x, y))
                this._watch();
            return DND.DragMotionResult.CONTINUE;
        }};
        DND.addDragMonitor(this._dragMonitor);

        const files = findApp(FILES);
        this.filesItem = files ? new AppItem(this, files, true) : null;
        this.appsItem = new AppsItem(this);
        this.divider = new Divider(this);
        this.downloads = new DownloadsItem(this);
        this.trash = new TrashItem(this);
        for (const i of this._ends().flat()) {
            this.actor.add_child(i);
            i.appear(false);
        }

        const sys = Shell.AppSystem.get_default(), favs = AppFavorites.getAppFavorites();
        this._signals.on(sys, 'app-state-changed', () => this.refresh());
        this._signals.on(sys, 'installed-changed', () => this.refresh());
        // a window without an app counts only from its first picture on
        this._signals.on(global.window_manager, 'map', (_wm, {meta_window: win}) => {
            if (Shell.WindowTracker.get_default().get_window_app(win)?.is_window_backed())
                this.refresh();
        });
        this._signals.on(favs, 'changed', () => this.refresh());
        this._signals.on(lm, 'monitors-changed', () => this.place());
        this._signals.on(St.ThemeContext.get_for_stage(global.stage), 'notify::scale-factor', () => {
            this._readSize();
            this.reloadIcons();
        });
        this._signals.on(St.Settings.get(), 'notify::gtk-icon-theme', () => this.reloadIcons());
        this._signals.on(settings, 'changed', (_s, key) => this._setting(key));
        this._signals.on(Main.overview, 'showing', () => this._overview());
        this._signals.on(Main.overview, 'hidden', () => this._overview());

        // The overview keeps its own dash for layout; ours is drawn in its place.
        this._stockDash = Main.overview.dash;
        this._coverStockDash();
        this.place();
        this.reloadIcons();
        this.refresh(false);
        this._apply(false);
    }

    get sf() {
        return St.ThemeContext.get_for_stage(global.stage).scale_factor;
    }

    // everything below works in real pixels
    _readSize() {
        this.size = this.settings.get_int('dock-size') * this.sf;
    }

    get _mirrored() {
        return rtl() && !this.vertical;
    }

    get vertical() {
        return this.position !== 'bottom';
    }

    get pad() {
        const p = this.size * 0.13 + 2;
        return this._moving ? p : Math.round(p);
    }

    get thickness() {
        return this.size + 2 * this.pad;
    }

    get _moving() {
        return !!this.resizing || this.mag.value > 0;
    }

    get radius() {
        return this.thickness * 0.34;
    }

    // Room for the dock as long as it can get now, plus its shadow. It changes in steps and not with every frame of an
    // animation; while the dock is being resized there is room for any size.
    _canvas(longest, most) {
        const m = this._m, along = this.vertical ? m.height : m.width;
        const d = ((this.resizing ? Math.max(112 * this.sf, most) : most) * 1.26 + 60) | 0;
        const wide = this.resizing ? along : longest + 2 * (most - this._S) * 2.8 + 128;
        // a place that is a whole pixel at every scale of the screen
        const whole = v => Math.floor(v / 12) * 12, o = Math.max(0, whole((along - wide) / 2 / 5) * 5), length = along - 2 * o;
        const x = whole(m.width - d), y = whole(m.height - d);
        return {
            bottom: [m.x + o, m.y + y, length, m.height - y + 36],
            left: [m.x - 36, m.y + o, d + 36, length],
            right: [m.x + x, m.y + o, m.width - x + 36, length],
        }[this.position];
    }

    get background() {
        return this.bar;
    }

    _setting(key) {
        if (key === 'dock-size') {
            if (this.resizing || Math.round(this.settings.get_int(key) * this.sf) === Math.round(this.size))
                return;
            this._readSize();
            this.reloadIcons();
        } else if (key === 'dock-position') {
            this.position = this.settings.get_string(key);
            this.divider.orient();
        } else if (key === 'dock-magnify' || key === 'dock-magnify-size') {
            this.reloadIcons();
        } else if (key === 'dock-dots') {
            [this.filesItem, ...this._apps.values()].forEach(i => i?.sync());
        }
        this._coverStockDash();
        this.place();
        this._shown = null;
        this.sync();
    }

    _coverStockDash() {
        const cover = this.position === 'bottom', d = this._stockDash;
        d.opacity = cover ? 0 : 255;
        Shell.util_set_hidden_from_pick(d, cover);
        d.get_children().forEach(c => Shell.util_set_hidden_from_pick(c, cover));
        d.height = cover ? this.thickness + EDGE_GAP + 6 : -1;
    }

    get _magnified() {
        return this.settings.get_boolean('dock-magnify') ? Math.max(this.size, this.settings.get_int('dock-magnify-size') * this.sf) : this.size;
    }

    reloadIcons() {
        this._texture = Math.ceil(Math.max(this.size, this._magnified) / this.sf);
        for (const i of this._items())
            i.reload(this._texture);
        this.layout();
    }

    _items() {
        return this.actor.get_children().filter(c => c instanceof Item);
    }

    _order() {
        const apps = [...this._apps.values()].sort((a, b) => a.rank - b.rank);
        const fading = this._items().filter(i => i._leaving);
        for (const l of fading)
            apps.splice(Math.min(l.rank ?? 99, apps.length), 0, l);
        const [first, last] = this._ends();
        return [...first, ...apps, ...last];
    }

    // what never moves, before and after the apps
    _ends() {
        return [[this.filesItem, this.appsItem].filter(i => i), [this.divider, this.downloads, this.trash]];
    }

    // the icon of an app, wherever it stands
    _iconOf(app) {
        return app?.get_id() === FILES ? this.filesItem : this._apps.get(app?.get_id());
    }

    // change the order, then let everyone glide from where they were
    _reorder(change) {
        const before = new Map((this._cells ?? []).map(c => [c.it, c.n0 + c.it.slide.value]));
        change();
        this.layout();
        for (const c of this._cells) {
            const d = before.has(c.it) ? before.get(c.it) - c.n0 : 0;
            if (c.it !== this.divider && Math.abs(d) > 1) {
                c.it.slide.remove_transition('value');
                c.it.slide.value = d;
                c.it.slide.ease(0, {duration: 190, mode: EASE});
            }
        }
    }

    _dropRank(source) {
        const [px, py] = global.get_pointer();
        return this._slot(px - this._m.x, py - this._m.y, source);
    }

    // today's date on the calendar
    checkDay() {
        const d = new Date().getDate();
        if (this._day && this._day !== d)
            this.reloadIcons();
        this._day = d;
    }

    // A window can show up before it is known whose it is. For that moment it would get an icon
    // of its own next to the real one, so nameless windows have to wait a little.
    _settled(app) {
        if (!app.is_window_backed())
            return true;
        const now = GLib.get_monotonic_time() / 1000, since = this._nameless.get(app) ?? now;
        this._nameless.set(app, since);
        if (now - since >= NAMELESS)
            return true;
        this._recheck ||= GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, NAMELESS + 50, () => {
            this._recheck = 0;
            this.refresh();
        });
        return false;
    }

    refresh(animate = true) {
        if (this.dragging)
            return;
        const favs = AppFavorites.getAppFavorites().getFavorites().filter(a => a.get_id() !== FILES);
        const running = [...new Set([...Shell.AppSystem.get_default().get_running(), ...leaving.keys()])].filter(a => a.get_id() !== FILES && !favs.includes(a) && this._settled(a));
        const known = [...this._apps.keys()];
        running.sort((a, b) => (known.indexOf(a.get_id()) + 1 || 999) - (known.indexOf(b.get_id()) + 1 || 999));
        const want = [...favs, ...running];
        for (const [id, item] of this._apps) {
            if (!want.some(a => a.get_id() === id)) {
                this._apps.delete(id);
                item.vanish();
            }
        }
        want.forEach((app, n) => {
            let item = this._apps.get(app.get_id());
            if (!item) {
                item = new AppItem(this, app);
                this.actor.add_child(item);
                item.reload(this._texture);
                this._apps.set(app.get_id(), item);
                item.appear(animate);
            }
            item.rank = n;
            item.sync();
        });
        this.layout();
    }

    place() {
        const m = Main.layoutManager.primaryMonitor;
        if (!m)
            return;
        this._m = m;
        this.actor.set_position(m.x, m.y);
        // A point, not a sheet: a full-screen actor would swallow drops meant for the app grid.
        this.actor.set_size(1, 1);
        const e = 2;
        if (this.position === 'bottom') {
            this.edge.set_position(m.x, m.y + m.height - e);
            this.edge.set_size(m.width, e);
        } else {
            this.edge.set_position(this.position === 'left' ? m.x : m.x + m.width - e, m.y + 60);
            this.edge.set_size(e, m.height - 60);
        }
        this.layout();
    }

    // One pass: natural positions, then the lens under the pointer.
    layout() {
        const m = this._m;
        if (!m || !this.trash || !this._texture)
            return;
        const items = this._mirrored ? this._order().reverse() : this._order(), along = this.vertical ? m.height : m.width;
        let S = this.size;
        const units = items.reduce((t, i) => t + i.space.value * (i.fraction ?? 1), 0);
        const R = this._moving ? v => v : Math.round;
        const gap = f => R(S * 0.045 * f);
        const room = along * (this.vertical ? 0.86 : 0.96) - 2 * this.pad;
        if (units * S * 1.045 > room)
            S = room / (units * 1.045);
        this._S = S;
        const most = this._magnified, M = Math.max(S, most), k = this.mag.value, reach = S * 2.6;
        const nat = items.map(i => (S + gap(1)) * (i.fraction ?? 1) * i.space.value);
        const total = nat.reduce((a, b) => a + b, 0), x0 = (along - total) / 2;
        const p = this._pointer ?? along / 2;
        let x = x0;
        const cells = items.map((it, n) => {
            const c = x + nat[n] / 2, d = Math.abs(p - c);
            const grow = it === this.divider || d >= reach ? 0 : Math.cos(d / reach * Math.PI / 2) ** 2 * k;
            const cell = {it, n0: x, w0: nat[n], w: nat[n] * (1 + grow * (M / S - 1)), s: S * (1 + grow * (M / S - 1))};
            x += nat[n];
            return cell;
        });
        // keep the icon under the pointer under the pointer
        let start = x0;
        if (k > 0) {
            let q = 0, shift = 0;
            for (const c of cells) {
                if (p < c.n0 + c.w0 || c === cells.at(-1)) {
                    const f = c.w0 ? Math.min(1, Math.max(0, (p - c.n0) / c.w0)) : 0;
                    shift = Math.min(Math.max(p, x0), x0 + total) - (q + f * c.w);
                    break;
                }
                q += c.w;
            }
            start = shift;
        }
        const pad = this.pad, th = S + 2 * pad, W = m.width, H = m.height;
        const length = cells.reduce((a, c) => a + c.w, 0);
        const near = {bottom: H - EDGE_GAP - th, left: EDGE_GAP, right: W - EDGE_GAP - th}[this.position];
        if (this.vertical) {
            this.bar.set_position(near, R(start - pad));
            this.bar.set_size(th, R(length + 2 * pad));
        } else {
            this.bar.set_position(R(start - pad), near);
            this.bar.set_size(R(length + 2 * pad), th);
        }
        this.canvas = this._canvas(items.reduce((t, i) => t + (i.fraction ?? 1), 0) * (S + gap(1)) + 2 * pad, most);
        // what can be seen through it: also the blur around, and the shadow of a window
        const around = 40 * this.sf, bx = m.x + this.bar.x - around, by = m.y + this.bar.y - around;
        this.room = [bx, by, bx + this.bar.width + 2 * around, by + this.bar.height + 2 * around];
        x = start;
        for (const c of cells) {
            const {it, s, w} = c, a = x + (w - s) / 2 + it.slide.value;
            x += w;
            const dot = Math.max(4, R(S * 0.085));
            if (it === this.divider) {
                const l = R(S * 0.82), o = R((th - l) / 2);
                if (this.vertical) {
                    it.set_position(near, R(x - w));
                    it.set_size(th, R(w));
                    it.line.set_position(o, R(w / 2));
                    it.line.set_size(l, 1);
                } else {
                    it.set_position(R(x - w), near);
                    it.set_size(R(w), th);
                    it.line.set_position(R(w / 2), o);
                    it.line.set_size(1, l);
                }
                continue;
            }
            if (this.position === 'bottom')
                it.set_position(a, near + pad + S - s);
            else if (this.position === 'left')
                it.set_position(near + pad, a);
            else
                it.set_position(near + pad + S - s, a);
            // hit area reaches the bar's rim
            it.set_size(s, s);
            it.resize(s);
            it.dot.set_size(dot, dot);
            const off = R((pad - dot) / 2) - 1;
            if (this.position === 'bottom')
                it.dot.set_position((s - dot) / 2, s + off);
            else
                it.dot.set_position(this.position === 'left' ? -off - dot : s + off, (s - dot) / 2);
        }
        this._cells = cells;
        if (!this._moving)
            this.syncGeometry();
        this._placeTip();
    }

    // where minimised windows fly to
    syncGeometry() {
        if (!this._m || !this._S)
            return;
        for (const it of [this.filesItem, ...this._apps.values()]) {
            if (!it)
                continue;
            const r = new Mtk.Rectangle({x: this._m.x + it.x, y: this._m.y + it.y, width: Math.max(1, it.width), height: Math.max(1, it.height)});
            const key = [r.x, r.y, r.width].join();
            for (const w of it.app.get_windows()) {
                if (w._phGeom !== key) {
                    w._phGeom = key;
                    w.set_icon_geometry(r);
                }
            }
        }
    }

    // ---- showing and hiding
    // whether a window, or its shadow, comes close
    get near() {
        return global.get_window_actors().some(a => meets(a, this.room));
    }

    _covered() {
        if (!this.near)
            return false;
        const m = this._m;
        const bx = m.x + this.bar.x, by = m.y + this.bar.y, bw = this.bar.width, bh = this.bar.height;
        const ws = global.workspace_manager.get_active_workspace();
        return global.get_window_actors().some(a => {
            const w = a.meta_window;
            if (!w || w.minimized || a.is_destroyed() || !TYPES.includes(w.get_window_type()) || !w.located_on_workspace(ws))
                return false;
            const f = w.get_frame_rect();
            return f.x < bx + bw && f.x + f.width > bx && f.y < by + bh && f.y + f.height > by;
        });
    }

    get _inOverview() {
        return Main.overview.visible && this.position === 'bottom';
    }

    _overview() {
        this.sync();
        if (this._inOverview)
            this._watch();
    }

    sync() {
        const show = Main.overview.visible
            ? this._inOverview && !Main.overview.closing
            : this._revealed || (!this.settings.get_boolean('dock-autohide') && !this._covered());
        if (show !== this._shown) {
            if (show)
                this.checkDay();
            this._shown = show;
            this._apply(true);
        }
    }

    _apply(animate) {
        const off = this.thickness + EDGE_GAP + 26;
        const t = this._shown ? 0 : off;
        const to = {
            translation_x: this.position === 'left' ? -t : this.position === 'right' ? t : 0,
            translation_y: this.position === 'bottom' ? t : 0,
            opacity: this._shown ? 255 : 0,
        };
        if (!this._shown)
            this._hideTip();
        if (animate)
            this.actor.ease({...to, duration: this._shown ? 240 : 220, mode: this._shown ? EASE : Clutter.AnimationMode.EASE_IN_OUT_CUBIC});
        else
            Object.assign(this.actor, to);
    }

    hold() {
        this._revealed = true;
        this.sync();
        this._watch();
    }

    _busy() {
        return this.resizing || this.dragging || this.launcher?.isOpen || this._items().some(i => i.menuOpen || i._hop);
    }

    _inside(x, y) {
        const m = this._m, b = this.bar, grow = this._revealed ? 1 : 0;
        const extra = (this._magnified - this._S) * this.mag.value + 4;
        const l = m.x + b.x - 4, t = m.y + b.y - 4, r = l + b.width + 8, bt = t + b.height + 8;
        switch (this.position) {
        case 'bottom': return grow && x >= l && x <= r && y >= t - extra;
        case 'left': return grow && y >= t && y <= bt && x <= r + extra;
        default: return grow && y >= t && y <= bt && x >= l - extra;
        }
    }

    _atEdge(x, y) {
        const m = this._m;
        return {bottom: y >= m.y + m.height - 3, left: x <= m.x + 2, right: x >= m.x + m.width - 3}[this.position];
    }

    // Runs only while the pointer is at the edge or on the dock.
    _watch() {
        if (this._pollId)
            return;
        let since = 0, away = 0, last = GLib.get_monotonic_time() / 1000;
        const step = 16;
        this._pollId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, step, () => {
            const now = GLib.get_monotonic_time() / 1000, dt = now - last;
            last = now;
            const [x, y] = global.get_pointer(), over = this._inOverview;
            if (!this._revealed && !over) {
                const free = !this.settings.get_boolean('dock-autohide') && !this._covered();
                since = this._atEdge(x, y) || free ? since + dt : 0;
                if (since === 0) {
                    this._track(false, x, y);
                    this._pollId = 0;
                    return GLib.SOURCE_REMOVE;
                }
                if (since >= DWELL) {
                    this._revealed = true;
                    this.sync();
                }
                return GLib.SOURCE_CONTINUE;
            }
            const wasRevealed = this._revealed;
            this._revealed = true;
            const inside = this._inside(x, y), busy = this._busy();
            this._revealed = wasRevealed;
            this._track(inside && !busy && this._shown, x, y);
            if (over)
                return GLib.SOURCE_CONTINUE;
            away = inside || busy || this._atEdge(x, y) ? 0 : away + dt;
            if (away < LEAVE)
                return GLib.SOURCE_CONTINUE;
            this._revealed = false;
            this._pollId = 0;
            this._track(false, x, y);
            this.sync();
            return GLib.SOURCE_REMOVE;
        });
    }

    _track(inside, x, y) {
        const p = this.vertical ? y - this._m.y : x - this._m.x;
        const lens = inside && this.settings.get_boolean('dock-magnify');
        if (lens !== this._lens) {
            this._lens = lens;
            this.mag.ease(lens ? 1 : 0, {duration: 130, mode: EASE});
            if (lens) {
                this._pointer = p;
                this._clock.start();
            }
        }
        let hit = null;
        if (inside) {
            hit = this._items().find(i => {
                const q = this.vertical ? i.y : i.x, w = this.vertical ? i.height : i.width;
                return i.tipText && !i._leaving && p >= q && p <= q + w;
            }) ?? null;
        }
        if (hit !== this._tipFor) {
            this._tipFor = hit;
            if (hit) {
                this.tip.text = hit.tipText;
                this._placeTip();
                this.tip.ease({opacity: 255, duration: 90, mode: EASE});
            } else {
                this._hideTip();
            }
        }
    }

    itemAt(x, y) {
        const m = this._m;
        return this._items().find(i => i.tipText && !i._leaving && x >= m.x + i.x && x <= m.x + i.x + i.width && y >= m.y + i.y && y <= m.y + i.y + i.height) ?? null;
    }

    // start an app from the panel; if it lives in the dock, let it hop there
    attend(app, win) {
        let hops = 0;
        this._iconOf(app)?.bounce(() => ++hops < 3 && !win.has_focus());
    }

    launchFrom(app) {
        const item = this._iconOf(app);
        if (item)
            item.emit('clicked', Clutter.BUTTON_PRIMARY);
        else
            app.activate();
    }

    _hideTip() {
        this._tipFor = null;
        this.tip?.ease({opacity: 0, duration: 90, mode: EASE});
    }

    _placeTip() {
        const i = this._tipFor;
        if (!i || !this.tip)
            return;
        const m = this._m, [, w] = this.tip.get_preferred_width(-1), [, h] = this.tip.get_preferred_height(-1);
        const cx = m.x + i.x + i.width / 2, cy = m.y + i.y + i.height / 2, g = this.pad + 10;
        const [x, y] = {
            bottom: [cx - w / 2, m.y + i.y - h - g],
            left: [m.x + i.x + i.width + g, cy - h / 2],
            right: [m.x + i.x - w - g, cy - h / 2],
        }[this.position];
        this.tip.set_position(Math.round(Math.max(m.x + 6, Math.min(x, m.x + m.width - w - 6))), Math.round(y));
    }

    // ---- divider drag
    beginResize() {
        this._aim = this.size;
        this._last = GLib.get_monotonic_time();
        this.resizing = true;
        this._released = false;
        this.hold();
        this._clock.start();
    }

    aimSize(s) {
        this._aim = Math.max(28 * this.sf, Math.min(112 * this.sf, s));
    }

    endResize() {
        this._released = true;
        this._aim = Math.round(this._aim / this.sf) * this.sf;
    }

    // The mouse only sets a target; every frame closes part of the distance, so
    // coarse or late mouse events never show up as steps.
    _frame() {
        const now = GLib.get_monotonic_time(), dt = Math.min(60, (now - (this._last ?? now)) / 1000);
        this._last = now;
        if (this.resizing) {
            this.size += (this._aim - this.size) * (1 - Math.exp(-dt / 48));
            if (this.size > this._texture * this.sf * 1.35)
                this.reloadIcons();
            if (this._released && Math.abs(this._aim - this.size) < 0.25) {
                this.size = this._aim;
                this.resizing = false;
                this.commitSize();
            } else {
                this.layout();
            }
        } else if (this._lens) {
            const [x, y] = global.get_pointer(), p = this.vertical ? y - this._m.y : x - this._m.x;
            if (Math.abs(p - this._pointer) > 0.05) {
                this._pointer += (p - this._pointer) * (1 - Math.exp(-dt / 22));
                this.layout();
            }
        } else if (this.mag.value === 0) {
            this._clock.stop();
        }
    }

    commitSize() {
        this.settings.set_int('dock-size', Math.round(this.size / this.sf));
        this.reloadIcons();
        this._coverStockDash();
    }

    // ---- drag and drop: reorder, pin from the app grid, pull out to remove
    beginDrag(item) {
        this.dragging = item;
        this.hold();
    }

    endDrag(item) {
        this.dragging = null;
        const favs = AppFavorites.getAppFavorites(), id = item.app.get_id();
        if (item._pulled && favs.isFavorite(id))
            favs.removeFavorite(id);
        else
            this.refresh();
    }

    _isFar() {
        const [x, y] = global.get_pointer(), m = this._m, away = this.size * 1.2;
        return {
            bottom: y < m.y + this.bar.y - away,
            left: x > m.x + this.bar.x + this.bar.width + away,
            right: x < m.x + this.bar.x - away,
        }[this.position];
    }

    dragLeft(item, dragActor) {
        const id = item.app.get_id();
        if (!this._isFar() || !AppFavorites.getAppFavorites().isFavorite(id))
            return;
        // a running app goes back to its place among the running ones
        item._pulled = item.app.state === Shell.AppState.STOPPED;
        if (!item._pulled) {
            AppFavorites.getAppFavorites().removeFavorite(id);
            return;
        }
        // puff away where it was let go
        const [x, y] = dragActor.get_transformed_position(), puff = item.app.create_icon_texture(Math.round(this.size / this.sf));
        Main.uiGroup.add_child(puff);
        puff.set_position(x, y);
        puff.set_pivot_point(0.5, 0.5);
        puff.ease({opacity: 0, scale_x: 1.5, scale_y: 1.5, duration: 220, mode: EASE, onComplete: () => puff.destroy()});
        dragActor.hide();
    }

    // position among the pinned apps, not counting the one being dragged
    _slot(x, y, source) {
        const p = this.vertical ? y : x, favs = AppFavorites.getAppFavorites();
        return [...this._apps.values()]
            .filter(i => i !== source && favs.isFavorite(i.app.get_id()))
            .sort((a, b) => a.rank - b.rank)
            .filter(i => {
                const c = this._cells.find(q => q.it === i);
                return c && (this._mirrored ? c.n0 + c.w0 / 2 > p : c.n0 + c.w0 / 2 < p);
            }).length;
    }

    _accepts(source) {
        const {app} = source ?? {};
        return app instanceof Shell.App && app.get_id() !== FILES && !!app.get_app_info() && !app.is_window_backed();
    }

    handleDragOver(source) {
        if (!this._accepts(source))
            return DND.DragMotionResult.NO_DROP;
        if (source instanceof AppItem) {
            const slot = this._dropRank(source), favs = AppFavorites.getAppFavorites();
            const others = [...this._apps.values()].filter(i => i !== source).sort((a, b) => a.rank - b.rank);
            const now = [...this._apps.values()].sort((a, b) => a.rank - b.rank).indexOf(source);
            if (now !== slot || !favs.isFavorite(source.app.get_id())) {
                this._reorder(() => {
                    others.splice(slot, 0, source);
                    others.forEach((i, n) => (i.rank = n));
                });
            }
        }
        return DND.DragMotionResult.MOVE_DROP;
    }

    acceptDrop(source) {
        if (!this._accepts(source))
            return false;
        const favs = AppFavorites.getAppFavorites(), id = source.app.get_id();
        // Files may be among the favorites, but it has its own place here
        const others = favs.getFavorites().map(a => a.get_id()).filter(i => i !== id);
        const next = others.filter(i => i !== FILES)[this._dropRank(source)];
        const pos = next ? others.indexOf(next) : others.length;
        if (favs.isFavorite(id))
            favs.moveFavoriteToPos(id, pos);
        else
            favs.addFavoriteAtPos(id, pos);
        return true;
    }

    destroy() {
        DND.removeDragMonitor(this._dragMonitor);
        this._clock.stop();
        this._clock = null;
        if (this._pollId)
            GLib.source_remove(this._pollId);
        if (this._recheck)
            GLib.source_remove(this._recheck);
        this._signals.clear();
        const d = this._stockDash;
        d.opacity = 255;
        d.height = -1;
        Shell.util_set_hidden_from_pick(d, false);
        d.get_children().forEach(c => Shell.util_set_hidden_from_pick(c, false));
        const {tip} = this;
        this.tip = null;
        for (const a of [tip, this.edge, this.actor]) {
            Main.layoutManager.removeChrome(a);
            a.destroy();
        }
        this._items = () => [];
        this.trash = null;
    }
}
