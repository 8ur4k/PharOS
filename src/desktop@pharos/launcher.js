// The apps panel: a search field and a sheet of apps in the middle of the
// screen. Separate from the overview, which stays on the Super key.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as AppFavorites from 'resource:///org/gnome/shell/ui/appFavorites.js';
import * as DND from 'resource:///org/gnome/shell/ui/dnd.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as ParentalControls from 'resource:///org/gnome/shell/misc/parentalControlsManager.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {modalActor, rtl} from './util.js';

const EASE = Clutter.AnimationMode.EASE_OUT_CUBIC;
const CELL_W = 112, CELL_H = 112, ICON = 64, SIDE = 22, FIELD = 54, GAP = 12;
const GROUPS = () => [
    [_('All'), null],
    [_('Utilities'), ['Utility']],
    [_('Internet'), ['Network']],
    [_('Office'), ['Office']],
    [_('Graphics'), ['Graphics']],
    [_('Audio & Video'), ['AudioVideo', 'Audio', 'Video']],
    [_('Games'), ['Game']],
    [_('Development'), ['Development']],
    [_('System'), ['System', 'Settings']],
];
const low = s => s.toLocaleLowerCase();

const Tile = GObject.registerClass(
class PharosLauncherTile extends St.Button {
    _init(launcher, app) {
        super._init({style_class: 'pharos-launch-tile', reactive: true, can_focus: false, accessible_name: app.get_name()});
        this.set_size(CELL_W * launcher.sf, CELL_H * launcher.sf);
        this.app = app;
        this._delegate = this;
        const box = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        this.icon = app.create_icon_texture(ICON);
        this.icon.x_align = Clutter.ActorAlign.CENTER;
        box.add_child(this.icon);
        const label = new St.Label({text: app.get_name(), style_class: 'pharos-launch-label', x_align: Clutter.ActorAlign.CENTER});
        label.clutter_text.ellipsize = 3;
        box.add_child(label);
        this.set_child(box);
        this.connect('clicked', () => launcher.launch(app));
        const secondary = new Clutter.ClickGesture({required_button: Clutter.BUTTON_SECONDARY, recognize_on_press: true});
        secondary.connect('recognize', () => this._openMenu(launcher));
        this.add_action(secondary);
        const drag = DND.makeDraggable(this);
        drag.connect('drag-begin', () => (launcher.dragging = true));
        drag.connect('drag-end', () => (launcher.dragging = false));
        this.connect('destroy', () => this._menu?.destroy());
    }

    getDragActor() {
        return this.app.create_icon_texture(ICON);
    }

    getDragActorSource() {
        return this.icon;
    }

    _openMenu(launcher) {
        this._menu?.destroy();
        const menu = this._menu = new PopupMenu.PopupMenu(this, 0.5, St.Side.TOP);
        Main.uiGroup.add_child(menu.actor);
        menu.actor.hide();
        const favs = AppFavorites.getAppFavorites(), id = this.app.get_id(), pinned = favs.isFavorite(id);
        menu.addAction(_('Open'), () => launcher.launch(this.app));
        menu.addAction(pinned ? _('Remove from Dock') : _('Keep in Dock'), () => {
            if (pinned)
                favs.removeFavorite(id);
            else
                favs.addFavorite(id);
        });
        this._manager = new PopupMenu.PopupMenuManager(this);
        this._manager.addMenu(menu);
        menu.open();
    }
});

export class Launcher {
    constructor(dock) {
        this.dock = dock;
        dock.launcher = this;
        this.isOpen = false;
        this._group = 0;
        this._signals = [];
        const lm = Main.layoutManager;
        this.sf = St.ThemeContext.get_for_stage(global.stage).scale_factor;

        this.actor = new St.Widget({name: 'pharosLauncher', reactive: true, visible: false, layout_manager: new Clutter.FixedLayout()});
        lm.addChrome(this.actor, {affectsStruts: false, trackFullscreen: false});
        this.actor.hide();
        lm.uiGroup.set_child_below_sibling(this.actor, dock.edge);
        this._frame = new St.Widget({layout_manager: new Clutter.FixedLayout()});
        this._frame.set_pivot_point(0.5, 0.5);
        this.actor.add_child(this._frame);

        this._entry = new St.Entry({
            style_class: 'pharos-launch-field', hint_text: _('Search apps'), can_focus: true, track_hover: true,
            primary_icon: new St.Icon({icon_name: 'edit-find-symbolic', style_class: 'pharos-launch-find'}),
        });
        this._entry.clutter_text.connect('text-changed', () => this._fill());
        this._sheet = new St.BoxLayout({style_class: 'pharos-launch-sheet', orientation: Clutter.Orientation.VERTICAL, reactive: true});
        this._chips = new St.BoxLayout({style_class: 'pharos-launch-chips'});
        this._sheet.add_child(this._chips);
        const body = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: true});
        this._scroll = new St.ScrollView({
            style_class: 'pharos-launch-scroll', x_expand: true, y_expand: true, overlay_scrollbars: true,
            hscrollbar_policy: St.PolicyType.NEVER, child: body,
        });
        this._sheet.add_child(this._scroll);
        this._grid = new St.Widget({layout_manager: new Clutter.FixedLayout(), x_expand: true});
        body.add_child(this._grid);
        this._rule = new St.Widget({style_class: 'pharos-launch-rule'});
        this._none = new St.Label({style_class: 'pharos-launch-none', text: _('No app with this name')});
        this._grid.add_child(this._rule);
        this._grid.add_child(this._none);
        this._frame.add_child(this._entry);
        this._frame.add_child(this._sheet);
        this.surfaces = [this._entry, this._sheet];

        const click = new Clutter.ClickGesture({recognize_on_press: true});
        click.connect('may-recognize', () => {
            const [x, y] = global.get_pointer();
            return !this.surfaces.some(s => {
                const [sx, sy] = s.get_transformed_position(), [w, h] = s.get_transformed_size();
                return x >= sx && x <= sx + w && y >= sy && y <= sy + h;
            });
        });
        click.connect('recognize', () => {
            const hit = dock.itemAt(...global.get_pointer());
            this.close();
            if (hit && hit !== dock.appsItem)
                hit.emit('clicked', Clutter.BUTTON_PRIMARY);
        });
        this.actor.add_action(click);

        const keys = new Clutter.KeyController();
        keys.connect('key-press', () => this._key(keys.get_key()[1]));
        this.actor.add_action_full('pharos-launcher-keys', Clutter.EventPhase.CAPTURE, keys);

        const renew = () => {
            this._stale = true;
            this._soon();
        };
        this._on(Shell.AppSystem.get_default(), 'installed-changed', renew);
        this._on(St.Settings.get(), 'notify::gtk-icon-theme', renew);
        this._on(Main.overview, 'showing', () => this.close(false));
        this._on(lm, 'monitors-changed', () => this.close(false));
        this._stale = true;
        this._all = [];
        this._often = [];
        this._soon(8000);
    }

    _on(o, s, f) {
        this._signals.push([o, o.connect(s, f)]);
    }

    // ---- contents
    // The tiles are made ahead of time, a few in every idle moment: all at once they would hold
    // up the screen on the first click. Returns whether there is more to do.
    _prepare(most = Infinity) {
        const day = new Date().getDate(), start = GLib.get_monotonic_time();
        if (this._stale || this._day !== day) {
            for (const t of this._all)
                t.destroy();
            this._all = [];
            const allowed = ParentalControls.getDefault(), sys = Shell.AppSystem.get_default();
            this._todo = sys.get_installed()
                .filter(i => {
                    try {
                        return i.should_show() && allowed.shouldShowApp(i);
                    } catch {
                        return false;
                    }
                })
                .map(i => sys.lookup_app(i.get_id())).filter(a => a)
                .sort((a, b) => a.get_name().localeCompare(b.get_name()));
            this._stale = false;
            this._day = day;
            this._work = this._longest = 0;
        } else if (this._todo) {
            do {
                const app = this._todo.shift();
                if (app) {
                    const tile = new Tile(this, app);
                    tile.hide();
                    this._grid.add_child(tile);
                    this._all.push(tile);
                }
            } while (this._todo.length && GLib.get_monotonic_time() - start < most);
            if (!this._todo.length) {
                this._todo = null;
                this._buildChips();
            }
        } else {
            return false;
        }
        const took = (GLib.get_monotonic_time() - start) / 1000;
        this._work += took;
        this._longest = Math.max(this._longest, took);
        if (!this._todo)
            console.log(`PharOS: ${this._all.length} apps are ready in the launcher, ${Math.round(this._work)} ms in all, ${Math.round(this._longest)} ms at a time`);
        return !!this._todo;
    }

    _soon(delay = 400) {
        if (this._later)
            GLib.source_remove(this._later);
        this._later = GLib.timeout_add(GLib.PRIORITY_LOW, delay, () => {
            this._later = GLib.timeout_add(GLib.PRIORITY_LOW, 24, () => {
                if (!this.isOpen && this._prepare(4000))
                    return GLib.SOURCE_CONTINUE;
                this._later = 0;
                return GLib.SOURCE_REMOVE;
            });
            return GLib.SOURCE_REMOVE;
        });
    }

    _collect() {
        while (this._prepare())
            ;
        for (const t of this._often)
            t.destroy();
        const pick = [];
        for (const a of [...Shell.AppUsage.get_default().get_most_used(), ...AppFavorites.getAppFavorites().getFavorites()]) {
            if (pick.length < this._cols && !pick.includes(a) && this._all.some(t => t.app === a))
                pick.push(a);
        }
        this._often = pick.map(a => new Tile(this, a));
        this._often.forEach(t => this._grid.add_child(t));
    }

    _in(app, cats) {
        if (!cats)
            return true;
        const own = (app.get_app_info()?.get_categories() ?? '').split(';');
        return cats.some(c => own.includes(c));
    }

    _buildChips() {
        this._chips.destroy_all_children();
        this._group = 0;
        GROUPS().forEach(([title, cats], n) => {
            if (!this._all.some(t => this._in(t.app, cats)))
                return;
            const chip = new St.Button({style_class: 'pharos-launch-chip', label: title, checked: n === 0, can_focus: false});
            chip.connect('clicked', () => {
                this._group = n;
                this._chips.get_children().forEach(c => (c.checked = c === chip));
                this._entry.text = '';
                this._fill();
            });
            this._chips.add_child(chip);
        });
    }

    _fill() {
        const sf = this.sf, q = low(this._entry.text.trim()), plain = !q && this._group === 0;
        let list = this._all;
        if (q) {
            const found = new Set(Shell.AppSystem.search(q).flat());
            const rank = t => {
                const n = low(t.app.get_name());
                return n.startsWith(q) ? 0 : n.split(/\s+/).some(w => w.startsWith(q)) ? 1 : n.includes(q) ? 2 : found.has(t.app.get_id()) ? 3 : 9;
            };
            list = list.map(t => [rank(t), t]).filter(r => r[0] < 9).sort((a, b) => a[0] - b[0]).map(r => r[1]);
        } else {
            list = list.filter(t => this._in(t.app, GROUPS()[this._group][1]));
        }
        const often = plain ? this._often : [];
        let top = 0;
        const put = tiles => {
            tiles.forEach((t, n) => {
                t.show();
                t.set_position((rtl() ? this._cols - 1 - n % this._cols : n % this._cols) * CELL_W * sf, top + Math.floor(n / this._cols) * CELL_H * sf);
            });
            top += Math.ceil(tiles.length / this._cols) * CELL_H * sf;
        };
        for (const t of [...this._all, ...this._often]) {
            if (!list.includes(t) && !often.includes(t))
                t.hide();
        }
        this._rule.visible = often.length > 0;
        if (often.length) {
            put(often);
            this._rule.set_position(12 * sf, top + 7 * sf);
            this._rule.set_size((this._cols * CELL_W - 24) * sf, 1);
            top += 15 * sf;
        }
        put(list);
        this._none.visible = list.length === 0;
        if (!list.length) {
            this._none.set_position(0, 90 * sf);
            this._none.set_width(this._cols * CELL_W * sf);
            top = 200 * sf;
        }
        this._grid.set_height(top);
        this._scroll.vadjustment.value = 0;
        this._shown = [...often, ...list];
        this._select(q ? 0 : -1);
    }

    _select(n) {
        this._shown[this._sel]?.remove_style_pseudo_class('selected');
        this._sel = n;
        const t = this._shown[n];
        if (!t)
            return;
        t.add_style_pseudo_class('selected');
        const adj = this._scroll.vadjustment;
        if (t.y < adj.value)
            adj.value = t.y;
        else if (t.y + t.height > adj.value + adj.page_size)
            adj.value = t.y + t.height - adj.page_size;
    }

    _key(sym) {
        const n = this._shown.length, s = this._sel, c = this._cols;
        const go = i => {
            this._select(Math.max(0, Math.min(n - 1, i)));
            return Clutter.EVENT_STOP;
        };
        // row steps go by place, because the first row may be short
        const step = d => {
            const t = this._shown[s];
            if (!t)
                return go(0);
            const rows = this._shown.map((o, i) => [i, o]).filter(([, o]) => d > 0 ? o.y > t.y : o.y < t.y);
            if (!rows.length)
                return Clutter.EVENT_STOP;
            const y = d > 0 ? Math.min(...rows.map(r => r[1].y)) : Math.max(...rows.map(r => r[1].y));
            const row = rows.filter(r => r[1].y === y);
            return go((row.find(r => rtl() ? r[1].x <= t.x : r[1].x >= t.x) ?? row.at(-1))[0]);
        };
        switch (sym) {
        case Clutter.KEY_Escape:
            if (this._entry.text)
                this._entry.text = '';
            else
                this.close();
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Return:
        case Clutter.KEY_KP_Enter:
            if (this._shown[Math.max(0, s)])
                this.launch(this._shown[Math.max(0, s)].app);
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Down: return step(1);
        case Clutter.KEY_Up: return step(-1);
        case Clutter.KEY_Tab: return go(s + 1);
        case Clutter.KEY_ISO_Left_Tab: return go(s - 1);
        case Clutter.KEY_Right: return s < 0 ? Clutter.EVENT_PROPAGATE : go(rtl() ? s - 1 : s + 1);
        case Clutter.KEY_Left: return s < 0 ? Clutter.EVENT_PROPAGATE : go(rtl() ? s + 1 : s - 1);
        }
        void c;
        return Clutter.EVENT_PROPAGATE;
    }

    // ---- open and close
    _place() {
        const m = Main.layoutManager.primaryMonitor, sf = this.sf;
        this._cols = Math.max(4, Math.min(7, Math.floor((m.width / sf - 160) / CELL_W)));
        const w = (this._cols * CELL_W + 2 * SIDE) * sf;
        const top = Main.panel.height, room = m.height - top - (this.dock.position === 'bottom' ? this.dock.thickness + 7 : 0);
        const h = Math.min(520 * sf, room - (FIELD + GAP + 56) * sf);
        const total = h + (FIELD + GAP) * sf;
        this.actor.set_position(m.x, m.y);
        this.actor.set_size(m.width, m.height);
        this._frame.set_position(Math.round((m.width - w) / 2), Math.round(top + (room - total) / 2));
        this._frame.set_size(w, total);
        const fw = Math.round(w * 0.62);
        this._entry.set_position(Math.round((w - fw) / 2), 0);
        this._entry.set_size(fw, FIELD * sf);
        this._sheet.set_position(0, (FIELD + GAP) * sf);
        this._sheet.set_size(w, h);
    }

    canvasOf(surface) {
        const p = 44;
        return [this.actor.x + this._frame.x + surface.x - p, this.actor.y + this._frame.y + surface.y - p,
            surface.width + 2 * p, surface.height + 2 * p];
    }

    toggle() {
        if (this.isOpen)
            this.close();
        else
            this.open();
    }

    open() {
        if (this.isOpen)
            return;
        if (Main.overview.visible) {
            const id = Main.overview.connect('hidden', () => {
                Main.overview.disconnect(id);
                this.open();
            });
            Main.overview.hide();
            return;
        }
        const start = GLib.get_monotonic_time();
        this._place();
        this.actor.show();
        this._collect();
        this._entry.text = '';
        this._fill();
        this._grab = Main.pushModal(modalActor(this.actor), {actionMode: Shell.ActionMode.POPUP});
        this.isOpen = true;
        this.dock.hold();
        this._entry.grab_key_focus();
        const took = (GLib.get_monotonic_time() - start) / 1000;
        if (took > 50)
            console.log(`PharOS: the launcher took ${Math.round(took)} ms to open`);
        this._frame.remove_all_transitions();
        this._frame.set({opacity: 0, scale_x: 0.95, scale_y: 0.95});
        this._frame.ease({opacity: 255, scale_x: 1, scale_y: 1, duration: 190, mode: EASE});
    }

    close(animate = true) {
        if (!this.isOpen)
            return;
        this.isOpen = false;
        Main.popModal(this._grab);
        this._grab = null;
        this._frame.remove_all_transitions();
        if (animate)
            this._frame.ease({opacity: 0, scale_x: 0.97, scale_y: 0.97, duration: 130, mode: EASE, onComplete: () => this.actor.hide()});
        else
            this.actor.hide();
    }

    launch(app) {
        this.close();
        this.dock.launchFrom(app);
    }

    destroy() {
        this.close(false);
        if (this._later)
            GLib.source_remove(this._later);
        this._later = 0;
        for (const [o, id] of this._signals)
            o.disconnect(id);
        this.dock.launcher = null;
        Main.layoutManager.removeChrome(this.actor);
        this.actor.destroy();
    }
}
