// The menu bar: the PharOS menu, the name of the app in front and its menus on the left;
// status, search, control centre and the clock on the right.
import Clutter from 'gi://Clutter';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as SystemActions from 'resource:///org/gnome/shell/misc/systemActions.js';

import {Signals, findApp, kindOf, openUri, run, typeKeys, visibleWindows} from './util.js';
import {FILES} from './windows.js';

const RECENT = GLib.build_filenamev([GLib.get_user_data_dir(), 'recently-used.xbel']);
const CLOCK_KEYS = {'clock-show-weekday': true, 'clock-show-date': true};

// A menu that is written anew each time it opens, so it always tells the truth.
class LiveMenu extends PopupMenu.PopupMenu {
    constructor(source, fill) {
        super(source, 0, St.Side.TOP);
        this._fill = fill;
        this.actor.add_style_class_name('pharos-bar-menu');
        this.setSourceAlignment(0);
    }

    open(params) {
        this.removeAll();
        this._fill(this);
        super.open(params);
    }

    // hint: the shortcut shown at the right edge
    item(text, hint, action, sensitive = true) {
        const item = this.addAction(text, action);
        if (hint) {
            item.label.x_expand = true;
            item.add_child(new St.Label({text: hint, style_class: 'pharos-shortcut', y_align: Clutter.ActorAlign.CENTER}));
        }
        item.setSensitive(sensitive);
        return item;
    }

    rule() {
        this.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
    }
}

const BarButton = GObject.registerClass({GTypeName: 'PharosBarButton'}, class extends PanelMenu.Button {
    _init(name, child, fill) {
        super._init(0, name, true);
        this.add_child(child);
        if (fill)
            this.setMenu(new LiveMenu(this, fill));
    }
});

const words = (text, style = '') => new St.Label({text, y_align: Clutter.ActorAlign.CENTER, style_class: `pharos-bar-label ${style}`});

export class MenuBar {
    constructor(dir, windows, {spotlight}) {
        this._dir = dir;
        this._windows = windows;
        this._signals = new Signals();
        this._groups = new Map();
        const {panel} = Main;

        const icon = n => new St.Icon({gicon: new Gio.FileIcon({file: dir.get_child('img').get_child(`${n}-symbolic.svg`)}), style_class: 'system-status-icon'});
        const logo = icon('pharos');
        logo.add_style_class_name('pharos-bar-logo');
        this._name = words('', 'pharos-bar-app');
        const left = [
            ['pharosMenu', new BarButton('PharOS', logo, m => this._system(m))],
            ['pharosApp', new BarButton(_('App'), this._name, m => this._app(m))],
            ['pharosFile', new BarButton(_('File'), words(_('File')), m => this._file(m))],
            ['pharosEdit', new BarButton(_('Edit'), words(_('Edit')), m => this._edit(m))],
            ['pharosView', new BarButton(_('View'), words(_('View')), m => this._view(m))],
            ['pharosGo', new BarButton(_('Go'), words(_('Go')), m => this._go(m))],
            ['pharosWindow', new BarButton(_('Window'), words(_('Window')), m => this._window(m))],
            ['pharosHelp', new BarButton(_('Help'), words(_('Help')), m => this._help(m))],
        ];
        this._arrange = () => {
            Main.sessionMode.panel = {
                left: [], center: [],
                right: ['screenRecording', 'screenSharing', 'dwellClick', 'a11y', 'keyboard', 'quickSettings', 'dateMenu'],
            };
            panel._updatePanel();
        };
        this._stockPanel = Main.sessionMode.panel;
        this._arrange();
        this._signals.on(Main.sessionMode, 'updated', () => this._arrange());
        left.forEach(([role, button], n) => panel.addToStatusArea(role, button, n, 'left'));
        this._go_ = left[5][1];
        const find = new BarButton(_('Search'), new St.Icon({icon_name: 'edit-find-symbolic', style_class: 'system-status-icon'}));
        const press = new Clutter.ClickGesture({recognize_on_press: true});
        // the bar still thinks of its last menu as open when the focus came over from there
        const search = () => {
            find.menu.close();
            spotlight();
        };
        press.connect('recognize', search);
        const keys = new Clutter.KeyController();
        keys.connect('key-press', () => {
            if (![Clutter.KEY_Return, Clutter.KEY_KP_Enter, Clutter.KEY_space].includes(keys.get_key()[1]))
                return Clutter.EVENT_PROPAGATE;
            search();
            return Clutter.EVENT_STOP;
        });
        find.add_action(keys);
        find.add_action(press);
        panel.addToStatusArea('pharosSearch', find, this._before('quickSettings'), 'right');
        this._buttons = [...left.map(l => l[1]), find];

        // one glyph stands for the whole control centre; its parts arrive a little after start
        const quick = panel.statusArea.quickSettings;
        this._centre = icon('control-center');
        quick._indicators.add_child(this._centre);
        const ready = () => {
            quick._indicators.set_child_above_sibling(this._centre, null);
            if (this._power || !quick._system)
                return;
            this._power = quick._system._indicator;
            this._power.connectObject('notify::icon-name', () => this._hidePower(), this);
            this._hidePower();
        };
        quick._indicators.connectObject('child-added', (_b, child) => child !== this._centre && ready(), this);
        ready();

        const look = this._look = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._clock = Object.keys(CLOCK_KEYS).map(k => [k, look.get_boolean(k)]);
        Object.entries(CLOCK_KEYS).forEach(([k, v]) => look.set_boolean(k, v));

        const sync = () => this.sync();
        this._signals.on(Shell.WindowTracker.get_default(), 'notify::focus-app', sync);
        this._signals.on(global.display, 'notify::focus-window', sync);
        panel.add_style_class_name('pharos-bar');
        this._wall = new Gio.Settings({schema_id: 'org.gnome.desktop.background'});
        this._signals.on(this._wall, 'changed', () => this.ink());
        this._signals.on(St.Settings.get(), 'notify::color-scheme', () => this.ink());
        this.ink();
        this.sync();
    }

    _before(role) {
        const box = Main.panel._rightBox;
        return Math.max(0, box.get_children().indexOf(Main.panel.statusArea[role].container));
    }

    // the plain power sign says nothing on a computer without a battery
    _hidePower() {
        const plain = this._power.icon_name === 'system-shutdown-symbolic';
        this._power.opacity = plain ? 0 : 255;
        this._power.set_width(plain ? 0 : -1);
        if (plain)
            this._power.add_style_class_name('pharos-gone');
        else
            this._power.remove_style_class_name('pharos-gone');
    }

    // white or dark letters, whichever the wallpaper under the bar calls for
    ink() {
        const dark = Main.getStyleVariant() !== 'light';
        const uri = this._wall.get_string(dark ? 'picture-uri-dark' : 'picture-uri'), ticket = this._ticket = {};
        const apply = light => {
            if (this._ticket !== ticket)
                return;
            Main.panel.remove_style_class_name(light ? 'pharos-on-dark' : 'pharos-on-light');
            Main.panel.add_style_class_name(light ? 'pharos-on-light' : 'pharos-on-dark');
        };
        const file = Gio.File.new_for_uri(uri);
        file.read_async(GLib.PRIORITY_LOW, null, (_f, res) => {
            try {
                GdkPixbuf.Pixbuf.new_from_stream_at_scale_async(file.read_finish(res), 48, 48, false, null, (_p, r) => {
                    try {
                        const pb = GdkPixbuf.Pixbuf.new_from_stream_finish(r), px = pb.get_pixels(), n = pb.get_n_channels(), rs = pb.get_rowstride();
                        let sum = 0;
                        for (let y = 0; y < 3; y++) {
                            for (let x = 0; x < 48; x++) {
                                const i = y * rs + x * n;
                                sum += px[i] * 0.3 + px[i + 1] * 0.59 + px[i + 2] * 0.11;
                            }
                        }
                        apply(sum / 144 > 140);
                    } catch {
                        apply(!dark);
                    }
                });
            } catch {
                apply(!dark);
            }
        });
    }

    sync() {
        const app = this._windows.current();
        this._name.text = app?.get_name() ?? '';
        this._go_.container.visible = app?.get_id() === FILES;
        this._groups.clear();
        const win = global.display.focus_window, bus = win?.get_gtk_unique_bus_name();
        if (bus) {
            // the list arrives a moment later; asking now has it ready when a menu opens
            for (const [k, path] of [['app', win.get_gtk_application_object_path()], ['win', win.get_gtk_window_object_path()]]) {
                if (path) {
                    const group = Gio.DBusActionGroup.get(Gio.DBus.session, bus, path);
                    group.list_actions();
                    this._groups.set(k, group);
                }
            }
        }
    }

    // the first of the app's own actions with one of these names: 'app.preferences'...
    _own(...names) {
        for (const full of names) {
            const [scope, name] = full.split('.'), group = this._groups.get(scope);
            if (group?.has_action(name) && group.get_action_parameter_type(name) === null)
                return () => group.activate_action(name, null);
        }
        return null;
    }

    // ---- menus
    _system(menu) {
        const act = SystemActions.getDefault(), name = GLib.get_real_name();
        menu.item(_('About This Computer'), null, () => run('gnome-control-center', 'system', 'about'));
        menu.rule();
        menu.item(_('System Settings…'), null, () => findApp('org.gnome.Settings.desktop')?.activate());
        const store = findApp('org.gnome.Software.desktop');
        if (store)
            menu.item(_('App Store…'), null, () => store.activate());
        menu.rule();
        this._recent(menu);
        menu.rule();
        menu.item(_('Force Quit…'), '⌥⌘⎋', () => this._windows.askForceQuit());
        menu.rule();
        menu.item(_('Sleep'), null, () => act.activateSuspend(), act.canSuspend);
        menu.item(_('Restart…'), null, () => act.activateRestart(), act.canRestart);
        menu.item(_('Shut Down…'), null, () => act.activatePowerOff(), act.canPowerOff);
        menu.rule();
        menu.item(_('Lock Screen'), '⌃⌘Q', () => act.activateLockScreen(), act.canLockScreen);
        menu.item(_('Log Out %s…').format(name === 'Unknown' ? GLib.get_user_name() : name), null, () => act.activateLogout(), act.canLogout);
    }

    _recent(menu) {
        const sub = new PopupMenu.PopupSubMenuMenuItem(_('Recent Items'));
        menu.addMenuItem(sub);
        const marks = new GLib.BookmarkFile();
        let uris = [];
        try {
            marks.load_from_file(RECENT);
            uris = marks.get_uris().map(u => [u, marks.get_modified_date_time(u).to_unix()]).sort((a, b) => b[1] - a[1]).map(u => u[0]);
        } catch {
            // nothing opened yet
        }
        let n = 0;
        for (const uri of uris) {
            const file = Gio.File.new_for_uri(uri);
            if (n === 10)
                break;
            if (!file.is_native() || !file.query_exists(null))
                continue;
            n++;
            sub.menu.addAction(file.get_basename(), () => openUri(uri));
        }
        sub.setSensitive(n > 0);
    }

    _app(menu) {
        const app = this._windows.current();
        if (!app)
            return;
        const name = app.get_name(), about = this._own('app.about', 'win.about'), prefs = this._own('app.preferences', 'win.preferences', 'app.settings');
        const shown = visibleWindows(app).some(w => !w.minimized), files = app.get_id() === FILES;
        if (about) {
            menu.item(_('About %s').format(name), null, about);
            menu.rule();
        }
        if (prefs || kindOf(app) === 'browser' || files) {
            menu.item(_('Settings…'), '⌘,', prefs ?? (() => typeKeys('ctrl+comma')));
            menu.rule();
        }
        if (files) {
            menu.item(_('Empty Trash…'), null, () => emptyTrash());
            menu.rule();
        }
        menu.item(_('Hide %s').format(name), '⌘H', () => this._windows.hide(app), shown);
        menu.item(_('Hide Others'), '⌥⌘H', () => this._windows.hideOthers());
        menu.item(_('Show All'), null, () => this._windows.showAll(), this._windows._hidden.size > 0);
        if (!files) {
            menu.rule();
            menu.item(_('Quit %s').format(name), '⌘Q', () => this._windows.quit(app));
        }
    }

    _file(menu) {
        const app = this._windows.current(), kind = kindOf(app), win = global.display.focus_window, tabbed = kind !== 'plain';
        const key = combo => () => typeKeys(combo);
        const tab = this._own('win.new-tab', 'app.new-tab', 'win.tab-new') ?? (tabbed && win ? key(kind === 'terminal' ? 'ctrl+shift+t' : 'ctrl+t') : null);
        if (app?.can_open_new_window())
            menu.item(_('New Window'), '⌘N', () => app.open_new_window(-1));
        if (tab)
            menu.item(_('New Tab'), '⌘T', tab);
        if (kind === 'files') {
            menu.item(_('New Folder'), '⇧⌘N', win ? key('ctrl+shift+n') : () => this.desktop?.newFolder());
            menu.item(_('Get Info'), '⌘I', key('alt+Return'), !!win);
        }
        if (kind === 'browser')
            menu.item(_('Open Location…'), '⌘L', key('ctrl+l'), !!win);
        const open = this._own('win.open', 'app.open') ?? (kind === 'editor' ? key('ctrl+o') : null);
        if (open)
            menu.item(_('Open…'), '⌘O', open);
        if (!menu.isEmpty())
            menu.rule();
        menu.item(_('Close Window'), tabbed ? '⇧⌘W' : '⌘W', () => win.delete(global.get_current_time()), !!win?.can_close());
        const save = this._own('win.save', 'app.save') ?? (kind === 'editor' ? key('ctrl+s') : null);
        if (save)
            menu.item(_('Save'), '⌘S', save);
        const print = this._own('win.print', 'app.print') ?? (kind === 'browser' ? key('ctrl+p') : null);
        if (print && win) {
            menu.rule();
            menu.item(_('Print…'), '⌘P', print);
        }
    }

    _edit(menu) {
        const on = !!global.display.focus_window, term = kindOf(this._windows.current()) === 'terminal', s = term ? 'ctrl+shift+' : 'ctrl+';
        const put = (text, hint, combo, ok = true) => menu.item(text, hint, () => typeKeys(combo), on && ok);
        put(_('Undo'), '⌘Z', 'ctrl+z', !term);
        put(_('Redo'), '⇧⌘Z', 'ctrl+shift+z', !term);
        menu.rule();
        put(_('Cut'), '⌘X', 'ctrl+x', !term);
        put(_('Copy'), '⌘C', `${s}c`);
        put(_('Paste'), '⌘V', `${s}v`);
        put(_('Select All'), '⌘A', `${s}a`);
        menu.rule();
        put(_('Find…'), '⌘F', `${s}f`);
    }

    _view(menu) {
        const win = global.display.focus_window, kind = kindOf(this._windows.current()), key = combo => () => typeKeys(combo);
        if (kind === 'files') {
            menu.item(_('as Icons'), '⌘1', key('ctrl+1'), !!win);
            menu.item(_('as List'), '⌘2', key('ctrl+2'), !!win);
            menu.rule();
            menu.item(_('Show Hidden Files'), null, key('ctrl+h'), !!win);
            menu.item(_('Show Sidebar'), null, key('F9'), !!win);
            menu.rule();
        }
        if (kind !== 'plain') {
            menu.item(_('Actual Size'), '⌘0', key('ctrl+0'), !!win);
            menu.item(_('Zoom In'), '⌘+', key('ctrl+plus'), !!win);
            menu.item(_('Zoom Out'), '⌘-', key('ctrl+minus'), !!win);
            menu.rule();
        }
        const full = win?.is_fullscreen();
        menu.item(full ? _('Exit Full Screen') : _('Enter Full Screen'), '⌃⌘F', () => (full ? win.unmake_fullscreen() : win.make_fullscreen()), !!win?.resizeable);
    }

    _go(menu) {
        const win = global.display.focus_window, key = combo => () => typeKeys(combo), D = GLib.UserDirectory;
        menu.item(_('Back'), '⌘[', key('alt+Left'), !!win);
        menu.item(_('Forward'), '⌘]', key('alt+Right'), !!win);
        menu.item(_('Enclosing Folder'), '⌘↑', key('alt+Up'), !!win);
        menu.rule();
        const place = (text, dir) => dir && menu.item(text, null, () => openUri(GLib.filename_to_uri(dir, null)));
        menu.item(_('Recents'), null, () => openUri('recent:///'));
        place(_('Home'), GLib.get_home_dir());
        place(_('Desktop'), GLib.get_user_special_dir(D.DIRECTORY_DESKTOP));
        place(_('Documents'), GLib.get_user_special_dir(D.DIRECTORY_DOCUMENTS));
        place(_('Downloads'), GLib.get_user_special_dir(D.DIRECTORY_DOWNLOAD));
        place(_('Pictures'), GLib.get_user_special_dir(D.DIRECTORY_PICTURES));
        menu.item(_('Trash'), null, () => openUri('trash:///'));
        menu.rule();
        menu.item(_('Go to Folder…'), null, key('ctrl+l'), !!win);
    }

    _window(menu) {
        const win = global.display.focus_window, app = this._windows.current(), W = this._windows, fit = !!win?.resizeable;
        menu.item(_('Minimize'), '⌘M', () => win.minimize(), !!win?.can_minimize());
        menu.item(_('Zoom'), null, () => W.zoom(win), !!win?.can_maximize());
        menu.item(_('Center'), null, () => W.center(win), !!win && !win.is_maximized());
        menu.rule();
        const sub = new PopupMenu.PopupSubMenuMenuItem(_('Move & Resize'));
        for (const [text, area] of [
            [_('Left'), [0, 0, 0.5, 1]], [_('Right'), [0.5, 0, 0.5, 1]], [_('Top'), [0, 0, 1, 0.5]], [_('Bottom'), [0, 0.5, 1, 0.5]],
            [_('Top Left'), [0, 0, 0.5, 0.5]], [_('Top Right'), [0.5, 0, 0.5, 0.5]], [_('Bottom Left'), [0, 0.5, 0.5, 0.5]], [_('Bottom Right'), [0.5, 0.5, 0.5, 0.5]],
        ])
            sub.menu.addAction(text, () => W.place(win, area));
        sub.setSensitive(fit);
        menu.addMenuItem(sub);
        menu.rule();
        menu.item(_('Mission Control'), '⌃↑', () => Main.overview.show());
        const list = app ? visibleWindows(app) : [];
        if (list.length)
            menu.rule();
        for (const w of list) {
            const it = menu.item(w.title || app.get_name(), null, () => Main.activateWindow(w));
            it.label.clutter_text.ellipsize = 3;
            it.setOrnament(w === win ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE);
        }
        if (list.length) {
            // one text edge for the whole menu
            menu._getMenuItems().forEach(i => i._ornament === PopupMenu.Ornament.HIDDEN && i.setOrnament?.(PopupMenu.Ornament.NONE));
        }
    }

    _help(menu) {
        const app = this._windows.current(), help = this._own('app.help', 'win.help'), keys = this._own('win.show-help-overlay', 'app.shortcuts', 'win.shortcuts');
        if (help)
            menu.item(_('%s Help').format(app.get_name()), null, help);
        if (keys)
            menu.item(_('Keyboard Shortcuts'), null, keys);
        const manual = findApp('org.gnome.Yelp.desktop') ?? findApp('yelp.desktop');
        if (manual)
            menu.item(_('PharOS Help'), null, () => manual.activate());
        if (menu.isEmpty())
            menu.item(_('Search the Web for Help'), null, () => openUri(`https://www.google.com/search?q=${encodeURIComponent(`GNOME ${app?.get_name() ?? ''}`)}`));
    }

    destroy() {
        this._ticket = null;
        this._signals.clear();
        for (const b of this._buttons)
            b.destroy();
        this._centre.destroy();
        Main.panel.statusArea.quickSettings._indicators.disconnectObject(this);
        this._power?.disconnectObject(this);
        this._power?.set({opacity: 255, width: -1});
        this._power?.remove_style_class_name('pharos-gone');
        this._clock.forEach(([k, v]) => this._look.set_boolean(k, v));
        Main.panel.remove_style_class_name('pharos-bar');
        Main.panel.remove_style_class_name('pharos-on-dark');
        Main.panel.remove_style_class_name('pharos-on-light');
        if (!Main.sessionMode.isLocked)
            Main.sessionMode.panel = this._stockPanel;
        Main.panel._updatePanel();
    }
}

// Files asks before it empties anything
export function emptyTrash() {
    Gio.DBus.session.call('org.gnome.Nautilus', '/org/gnome/Nautilus/FileOperations2',
        'org.gnome.Nautilus.FileOperations2', 'EmptyTrash',
        new GLib.Variant('(ba{sv})', [true, {}]), null, Gio.DBusCallFlags.NONE, -1, null, null);
}
