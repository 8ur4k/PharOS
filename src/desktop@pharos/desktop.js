// The files on the desktop: columns from the right edge, with previews, drag and drop,
// renaming in place and the usual menu.
import Clutter from 'gi://Clutter';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GnomeDesktop from 'gi://GnomeDesktop?version=4.0';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {gettext as _, ngettext} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as DND from 'resource:///org/gnome/shell/ui/dnd.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {WindowDrop} from './drop.js';
import {Flyout} from './flyout.js';
import {EASE, Signals, meets, openUri, run} from './util.js';

const CELL_W = 118, CELL_H = 114, ICON = 60, EDGE = 14;
const ATTRIBUTES = 'standard::name,standard::display-name,standard::icon,standard::content-type,standard::type,standard::size,standard::is-hidden,time::modified,thumbnail::path';
const PLACES = GLib.build_filenamev([GLib.get_user_data_dir(), 'pharos', 'desktop.json']);

const nameOrder = (a, b) => a.label.localeCompare(b.label, undefined, {numeric: true});
const ORDERS = {
    name: nameOrder,
    kind: (a, b) => a.kind.localeCompare(b.kind) || nameOrder(a, b),
    date: (a, b) => b.date - a.date,
    size: (a, b) => b.size - a.size,
};

const Tile = GObject.registerClass({GTypeName: 'PharosDesktopTile'}, class extends St.Widget {
    _init(desktop, item) {
        super._init({style_class: 'pharos-file', reactive: true, track_hover: false, layout_manager: new Clutter.BoxLayout({orientation: Clutter.Orientation.VERTICAL})});
        this.desktop = desktop;
        this.item = item;
        this._delegate = this;
        this.set_size(CELL_W * desktop.sf, CELL_H * desktop.sf);
        this.picture = new St.Bin({style_class: 'pharos-file-picture', x_align: Clutter.ActorAlign.CENTER});
        this.add_child(this.picture);
        this.label = new St.Label({style_class: 'pharos-file-name', x_align: Clutter.ActorAlign.CENTER});
        this.label.clutter_text.line_alignment = Pango.Alignment.CENTER;
        this.label.connect('style-changed', () => this.measure());
        this.add_child(this.label);
        this.update(item);

        const press = new Clutter.ClickGesture({required_button: Clutter.BUTTON_PRIMARY, recognize_on_press: true});
        press.connect('recognize', () => {
            const mods = global.get_pointer()[2];
            desktop.pick(this, !!(mods & (Clutter.ModifierType.CONTROL_MASK | Clutter.ModifierType.SHIFT_MASK)));
        });
        this.add_action(press);
        const twice = new Clutter.ClickGesture({required_button: Clutter.BUTTON_PRIMARY, n_clicks_required: 2});
        twice.connect('recognize', () => desktop.openItems());
        this.add_action(twice);
        const menu = new Clutter.ClickGesture({required_button: Clutter.BUTTON_SECONDARY, recognize_on_press: true});
        menu.connect('recognize', () => {
            if (!desktop.chosen.has(this))
                desktop.pick(this, false);
            desktop.menuFor(this);
        });
        this.add_action(menu);
        this._drag = DND.makeDraggable(this, {dragActorOpacity: 200});
        // choosing a file on press must not end a drag or a double click before they begin
        press.can_not_cancel(this._drag.startGesture ?? this._drag._dndGesture);
        press.can_not_cancel(twice);
        this._drag.connect('drag-begin', () => {
            if (!desktop.chosen.has(this))
                desktop.pick(this, false);
            this._from = global.get_pointer().slice(0, 2);
            desktop.drop.look();
            desktop.held = this._drag;
            for (const s of desktop.chosen)
                s.opacity = 90;
        });
        this._drag.connect('drag-end', () => {
            desktop.target = desktop.held = null;
            desktop.tiles.forEach(s => (s.opacity = 255));
        });
    }

    // others recognise dragged files by this
    get desktopFiles() {
        return this.desktop.chosenFiles;
    }

    get dragStart() {
        return this._from;
    }

    getDragActor() {
        return new St.Bin({child: this.desktop.icon(this.item), style_class: 'pharos-file-picture'});
    }

    getDragActorSource() {
        return this.picture;
    }

    _takes(source) {
        return this.item.folder && source?.desktopFiles && !this.desktop.chosen.has(this);
    }

    handleDragOver(source) {
        if (!this._takes(source))
            return DND.DragMotionResult.CONTINUE;
        this.desktop.target = this;
        return DND.DragMotionResult.MOVE_DROP;
    }

    acceptDrop(source) {
        if (!this._takes(source))
            return false;
        this.desktop.move(source.desktopFiles, this.item.file);
        return true;
    }

    update(item) {
        this.item = item;
        this.label.text = item.label;
        this._measured = null;
        this.accessible_name = item.label;
        this.picture.set_child(this.desktop.icon(item));
    }

    // A name takes one line, or two if it has to; what still does not fit is left out in the
    // middle, so that the ending stays readable. The broken lines are kept with the name.
    measure() {
        if (!this.get_stage() || this._styling)
            return;
        // the font may only be known once the style is
        this._styling = true;
        this.label.ensure_style();
        this._styling = false;
        const {sf} = this.desktop, most = (CELL_W - 8) * sf, name = this.item.label;
        const key = `${name}@${most}@${this.label.get_theme_node().get_font().to_string()}`;
        if (this._measured === key)
            return;
        this._measured = key;
        const fits = text => {
            this.label.text = text;
            return this.label.get_preferred_width(-1)[1] <= most;
        };
        if (fits(name))
            return;
        const all = [...name];
        // the largest n in lo..hi for which ok(n) holds
        const largest = (lo, hi, ok) => {
            while (lo < hi) {
                const n = Math.ceil((lo + hi) / 2);
                if (ok(n))
                    lo = n;
                else
                    hi = n - 1;
            }
            return lo;
        };
        let cut = largest(1, all.length, n => fits(all.slice(0, n).join('')));
        // rather between two words than inside one
        for (let n = cut; n > cut / 2; n--) {
            if (/[\s\-_]/.test(all[n - 1])) {
                cut = n;
                break;
            }
        }
        const first = all.slice(0, cut).join('').trimEnd(), rest = all.slice(cut);
        let second = rest.join('').trimStart();
        if (!fits(second)) {
            const tail = rest.slice(-8).join('');
            second = `${rest.slice(0, largest(0, rest.length - 8, n => fits(`${rest.slice(0, n).join('')}…${tail}`))).join('')}…${tail}`;
        }
        this.label.text = `${first}\n${second}`;
    }

    set chosen(on) {
        if (on)
            this.add_style_pseudo_class('selected');
        else
            this.remove_style_pseudo_class('selected');
    }

    rename() {
        const entry = new St.Entry({style_class: 'pharos-file-entry', text: this.item.label, can_focus: true, x_align: Clutter.ActorAlign.CENTER});
        this.label.hide();
        this.add_child(entry);
        const text = entry.clutter_text;
        let over = false;
        const end = save => {
            if (over)
                return;
            over = true;
            const name = entry.text.trim();
            this.label.show();
            const focus = global.stage.key_focus, mine = !!focus && entry.contains(focus);
            entry.destroy();
            if (mine)
                this.desktop.actor.grab_key_focus();
            if (save && name && name !== this.item.label)
                this.desktop.rename(this, name);
        };
        text.connect('activate', () => end(true));
        text.connect('key-focus-out', () => end(true));
        const keys = new Clutter.KeyController();
        keys.connect('key-press', () => {
            if (keys.get_key()[1] !== Clutter.KEY_Escape)
                return Clutter.EVENT_PROPAGATE;
            end(false);
            return Clutter.EVENT_STOP;
        });
        entry.add_action_full('pharos-rename', Clutter.EventPhase.CAPTURE, keys);
        entry.grab_key_focus();
        // the name without its ending
        const dot = this.item.folder ? -1 : this.item.label.lastIndexOf('.');
        text.set_selection(0, dot > 0 ? dot : -1);
    }
});

export class Desktop {
    constructor(settings, windows) {
        this._settings = settings;
        this._windows = windows;
        this._signals = new Signals();
        this.tiles = [];
        this.chosen = new Set();
        this._thumbs = GnomeDesktop.DesktopThumbnailFactory.new(GnomeDesktop.DesktopThumbnailSize.LARGE);
        this._tried = new Set();
        this.dir = Gio.File.new_for_path(GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DESKTOP) ?? GLib.build_filenamev([GLib.get_home_dir(), 'Desktop']));
        try {
            this._places = JSON.parse(new TextDecoder().decode(GLib.file_get_contents(PLACES)[1]));
        } catch {
            this._places = {};
        }

        // the compositor keeps groups of this kind under every window, right above the wallpaper
        this._layer = new Meta.BackgroundGroup();
        global.window_group.insert_child_above(this._layer, Main.layoutManager._backgroundGroup);
        this.actor = new St.Widget({name: 'pharosDesktop', reactive: true, can_focus: true, layout_manager: new Clutter.FixedLayout()});
        this.actor._delegate = this;
        this._layer.add_child(this.actor);
        this._band = new St.Widget({style_class: 'pharos-band', visible: false});
        this.actor.add_child(this._band);
        this._bands();
        const menu = new Clutter.ClickGesture({required_button: Clutter.BUTTON_SECONDARY, recognize_on_press: true});
        menu.connect('recognize', () => {
            this.pick(null);
            this.menuFor(null);
        });
        this.actor.add_action(menu);
        const keys = new Clutter.KeyController();
        keys.connect('key-press', () => this._key(...keys.get_key()));
        this.actor.add_action(keys);
        this._signals.on(global.stage, 'notify::key-focus', () => this._focus());

        // The window group works out its extent before its children are shown and keeps that
        // empty result, which would leave nothing under the pointer until a window opens.
        this._signals.on(this.actor, 'notify::mapped', () => this._extent());
        this._signals.on(global.window_group, 'notify::mapped', () => this._extent());
        // names take the same ink as the menu bar, which knows the wallpaper
        const ink = () => {
            if (Main.panel.has_style_class_name('pharos-on-light'))
                this.actor.add_style_class_name('pharos-on-light');
            else
                this.actor.remove_style_class_name('pharos-on-light');
        };
        this._signals.on(Main.panel, 'notify::style-class', ink);
        ink();
        this._signals.on(Main.layoutManager, 'monitors-changed', () => this.arrange());
        this._signals.on(settings, 'changed::desktop-icons', () => this._load());
        this._signals.on(global.display, 'workareas-changed', () => this.arrange(false));
        try {
            this._monitor = this.dir.monitor_directory(Gio.FileMonitorFlags.WATCH_MOVES, null);
            this._monitor.connect('changed', () => this._soon());
        } catch {
            // no desktop folder
        }
        this.drop = new WindowDrop(this);
        this._load();
    }

    get sf() {
        return St.ThemeContext.get_for_stage(global.stage).scale_factor;
    }

    _extent() {
        this._extentLater ||= GLib.idle_add_once(GLib.PRIORITY_DEFAULT, () => {
            this._extentLater = 0;
            global.window_group.invalidate_paint_volume();
            global.window_group.queue_redraw();
        });
    }

    // ---- contents
    _soon() {
        this._timer ||= GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, 120, () => {
            this._timer = 0;
            this._load();
        });
    }

    _load() {
        if (!this._settings.get_boolean('desktop-icons')) {
            this._fill([]);
            return;
        }
        const ticket = this._ticket = {};
        this.dir.enumerate_children_async(ATTRIBUTES, Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, null, (d, res) => {
            let en;
            try {
                en = d.enumerate_children_finish(res);
            } catch {
                return;
            }
            en.next_files_async(2000, GLib.PRIORITY_DEFAULT, null, (_e, r) => {
                let infos;
                try {
                    infos = en.next_files_finish(r);
                } catch {
                    return;
                }
                en.close_async(GLib.PRIORITY_DEFAULT, null, null);
                if (this._ticket === ticket)
                    this._fill(infos.filter(i => !i.get_is_hidden()).map(i => this._item(i)));
            });
        });
    }

    _item(info) {
        const name = info.get_name(), file = this.dir.get_child(name), type = info.get_content_type() ?? '';
        const item = {
            name, file, label: info.get_display_name(), kind: type, icon: info.get_icon(), size: info.get_size(),
            folder: info.get_file_type() === Gio.FileType.DIRECTORY, date: info.get_attribute_uint64('time::modified'),
            thumb: info.get_attribute_byte_string('thumbnail::path'),
        };
        if (type === 'application/x-desktop' || name.endsWith('.desktop')) {
            // a shortcut shows the app it stands for
            try {
                const key = new GLib.KeyFile();
                key.load_from_file(file.get_path(), 0);
                item.icon = Gio.icon_new_for_string(key.get_string('Desktop Entry', 'Icon'));
                item.label = key.get_locale_string('Desktop Entry', 'Name', null);
            } catch {
                // shown as the plain file it is
            }
        }
        return item;
    }

    icon(item) {
        if (item.thumb) {
            // a picture keeps its proportions
            const [, w, h] = GdkPixbuf.Pixbuf.get_file_info(item.thumb), most = Math.max(w, h);
            if (most > 0) {
                const [tw, th] = [w, h].map(n => Math.max(8, Math.round(n * (ICON + 4) / most))), top = Math.floor((ICON - th) / 2);
                return new St.Widget({
                    style_class: 'pharos-file-thumb', x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER,
                    style: `background-image: url("${Gio.File.new_for_path(item.thumb).get_uri()}"); background-size: ${tw}px ${th}px; width: ${tw}px; height: ${th}px; margin: ${Math.max(0, top)}px 0;`,
                });
            }
        }
        return new St.Icon({gicon: item.icon, icon_size: ICON});
    }

    _fill(items) {
        const old = new Map(this.tiles.map(t => [t.item.name, t]));
        this.tiles = items.map(item => {
            const tile = old.get(item.name);
            if (tile) {
                old.delete(item.name);
                if (tile.item.date !== item.date || tile.item.thumb !== item.thumb || tile.item.label !== item.label)
                    tile.update(item);
                else
                    tile.item = item;
                return tile;
            }
            const fresh = new Tile(this, item);
            this.actor.add_child(fresh);
            fresh.opacity = 0;
            fresh.ease({opacity: 255, duration: 160, mode: EASE});
            return fresh;
        });
        for (const t of old.values()) {
            this.chosen.delete(t);
            if (this._target === t)
                this._target = null;
            t.destroy();
        }
        this.arrange();
        this._preview();
        if (this._renameNext) {
            const t = this.tiles.find(x => x.item.name === this._renameNext);
            if (t) {
                this._renameNext = null;
                this.pick(t);
                t.rename();
            }
        }
    }

    // previews are made one after the other, only for files that have none
    _preview() {
        if (this._making)
            return;
        const tile = this.tiles.find(t => !t.item.thumb && !t.item.folder && !this._tried.has(t.item.name + t.item.date));
        if (!tile)
            return;
        const {item} = tile, uri = item.file.get_uri();
        this._tried.add(item.name + item.date);
        if (!this._thumbs.can_thumbnail(uri, item.kind, item.date)) {
            this._preview();
            return;
        }
        this._making = true;
        this._thumbs.generate_thumbnail_async(uri, item.kind, null, (f, res) => {
            this._making = false;
            if (!this._thumbs)
                return;
            try {
                const pixbuf = f.generate_thumbnail_finish(res);
                f.save_thumbnail_async(pixbuf, uri, item.date, null, (g, r) => {
                    try {
                        g.save_thumbnail_finish(r);
                    } catch {
                        return;
                    }
                    this._soon();
                });
            } catch {
                // no preview for this one
            }
            this._preview();
        });
    }

    // whether files, or the frame that chooses them, reach into a part of the screen
    reaches([left, top, right, bottom]) {
        const {visible, x, y} = this.actor;
        return visible && this.actor.get_children().some(c => meets(c, [left - x, top - y, right - x, bottom - y]));
    }

    // ---- places
    _grid() {
        const m = Main.layoutManager.primaryMonitor, top = Main.layoutManager.panelBox.height, k = this.sf;
        return {
            m, top, w: CELL_W * k, h: CELL_H * k,
            cols: Math.max(1, Math.floor((m.width - 2 * EDGE * k) / (CELL_W * k))),
            rows: Math.max(1, Math.floor((m.height - top - 2 * EDGE * k) / (CELL_H * k))),
        };
    }

    _at(g, col, row) {
        return [Math.round(g.m.width - EDGE * this.sf - (col + 1) * g.w), Math.round(g.top + EDGE * this.sf + row * g.h)];
    }

    arrange(animate = true) {
        const m = Main.layoutManager.primaryMonitor;
        if (!m)
            return;
        this.actor.set_position(m.x, m.y);
        this.actor.set_size(m.width, m.height);
        const g = this._grid(), taken = new Set(), order = ORDERS[this._settings.get_string('desktop-sort')] ?? nameOrder;
        const free = [];
        const put = (tile, col, row) => {
            taken.add(`${col},${row}`);
            tile.cell = [col, row];
            const [x, y] = this._at(g, col, row);
            if (animate && tile.placed && (tile.x !== x || tile.y !== y))
                tile.ease({x, y, duration: 200, mode: EASE});
            else
                tile.set_position(x, y);
            tile.placed = true;
        };
        for (const t of this.tiles) {
            t.measure();
            const [c, r] = this._places[t.item.name] ?? [];
            if (c < g.cols && r < g.rows && !taken.has(`${c},${r}`))
                put(t, c, r);
            else
                free.push(t);
        }
        free.sort((a, b) => order(a.item, b.item));
        let n = 0;
        for (const t of free) {
            while (taken.has(`${Math.floor(n / g.rows)},${n % g.rows}`))
                n++;
            put(t, Math.floor(n / g.rows), n % g.rows);
        }
        this.actor.set_child_above_sibling(this._band, null);
        this._extent();
    }

    _keepPlaces() {
        const known = new Set(this.tiles.map(t => t.item.name));
        for (const k of Object.keys(this._places)) {
            if (!known.has(k))
                delete this._places[k];
        }
        GLib.mkdir_with_parents(GLib.path_get_dirname(PLACES), 0o700);
        GLib.file_set_contents(PLACES, JSON.stringify(this._places));
    }

    // the folder that would take the files is marked
    set target(tile) {
        if (this._target === tile)
            return;
        this._target?.remove_style_pseudo_class('drop');
        this._target = tile;
        tile?.add_style_pseudo_class('drop');
    }

    handleDragOver(source) {
        this.target = null;
        return source?.desktopFiles ? DND.DragMotionResult.MOVE_DROP : DND.DragMotionResult.CONTINUE;
    }

    acceptDrop(source) {
        if (!source?.desktopFiles)
            return false;
        const g = this._grid(), [x, y] = global.get_pointer(), [x0, y0] = source.dragStart;
        const dc = -Math.round((x - x0) / g.w), dr = Math.round((y - y0) / g.h);
        if (!dc && !dr)
            return false;
        // everybody keeps the place they have now; the chosen ones move together
        for (const t of this.tiles)
            this._places[t.item.name] = t.cell;
        const moved = [...this.chosen], still = new Set(this.tiles.filter(t => !this.chosen.has(t)).map(t => t.cell.join()));
        for (const t of moved) {
            let c = Math.max(0, Math.min(g.cols - 1, t.cell[0] + dc)), r = Math.max(0, Math.min(g.rows - 1, t.cell[1] + dr));
            for (let n = 0; still.has(`${c},${r}`) && n < g.cols * g.rows; n++) {
                r = (r + 1) % g.rows;
                if (r === 0)
                    c = (c + 1) % g.cols;
            }
            still.add(`${c},${r}`);
            this._places[t.item.name] = [c, r];
        }
        this._keepPlaces();
        this.arrange();
        return true;
    }

    // ---- choosing
    pick(tile, more = false) {
        this.actor.grab_key_focus();
        if (tile && more) {
            if (this.chosen.delete(tile))
                tile.chosen = false;
            else
                this._add(tile);
            return;
        }
        if (tile && this.chosen.has(tile))
            return;
        this.chosen.forEach(t => (t.chosen = false));
        this.chosen.clear();
        if (tile)
            this._add(tile);
    }

    pickAll() {
        this.tiles.forEach(t => this._add(t));
    }

    _add(tile) {
        this.chosen.add(tile);
        tile.chosen = true;
    }

    // a rectangle drawn over the files chooses them
    _bands() {
        const pan = new Clutter.PanGesture({begin_threshold: 3, min_n_points: 1});
        let from = null, kept = null;
        const local = () => {
            const [x, y] = global.get_pointer();
            return [x - this.actor.x, y - this.actor.y];
        };
        const press = new Clutter.ClickGesture({required_button: Clutter.BUTTON_PRIMARY, recognize_on_press: true});
        press.connect('recognize', () => {
            from = local();
            if (!(global.get_pointer()[2] & (Clutter.ModifierType.CONTROL_MASK | Clutter.ModifierType.SHIFT_MASK)))
                this.pick(null);
        });
        this.actor.add_action(press);
        press.can_not_cancel(pan);
        pan.connect('may-recognize', () => this._settings.get_boolean('desktop-icons'));
        pan.connect('recognize', () => {
            from ??= local();
            kept = new Set(this.chosen);
            this._band.set({visible: true, opacity: 255});
            this._band.set_size(0, 0);
        });
        pan.connect('pan-update', () => {
            const [x, y] = local(), l = Math.min(x, from[0]), t = Math.min(y, from[1]), w = Math.abs(x - from[0]), h = Math.abs(y - from[1]);
            this._band.set_position(l, t);
            this._band.set_size(w, h);
            for (const tile of this.tiles) {
                const hit = tile.x + 20 < l + w && tile.x + tile.width - 20 > l && tile.y + 6 < t + h && tile.y + tile.height - 16 > t;
                if (hit !== this.chosen.has(tile) && !kept.has(tile)) {
                    if (hit)
                        this._add(tile);
                    else if (this.chosen.delete(tile))
                        tile.chosen = false;
                }
            }
        });
        const end = () => {
            from = null;
            this._band.ease({opacity: 0, duration: 120, mode: EASE, onComplete: () => this._band.hide()});
        };
        pan.connect('end', end);
        pan.connect('cancel', end);
        this.actor.add_action(pan);
    }

    _focus() {
        const focus = global.stage.key_focus, mine = !!focus && (focus === this.actor || this.actor.contains(focus));
        if (mine === this._windows.desktopFocused)
            return;
        this._windows.desktopFocused = mine;
        this._windows.syncFocus();
        if (mine)
            this.actor.add_style_pseudo_class('active');
        else
            this.actor.remove_style_pseudo_class('active');
    }

    _key(_ok, sym, _code, mods) {
        const ctrl = mods & Clutter.ModifierType.CONTROL_MASK, alt = mods & Clutter.ModifierType.MOD1_MASK, one = [...this.chosen][0];
        const step = (dc, dr) => {
            if (!this.tiles.length)
                return;
            if (!one) {
                this.pick(this.tiles.find(t => t.cell[0] === 0 && t.cell[1] === 0) ?? this.tiles[0]);
                return;
            }
            const [c, r] = one.cell;
            const next = this.tiles.filter(t => t !== one && (dc ? Math.sign(t.cell[0] - c) === dc : Math.sign(t.cell[1] - r) === dr))
                .sort((a, b) => dist(a) - dist(b))[0];
            function dist(t) {
                const x = Math.abs(t.cell[0] - c), y = Math.abs(t.cell[1] - r);
                return dc ? x + 3 * y : y + 3 * x;
            }
            if (next)
                this.pick(next);
        };
        switch (sym) {
        case Clutter.KEY_Return:
        case Clutter.KEY_F2:
            if (this.chosen.size === 1)
                one.rename();
            break;
        case Clutter.KEY_Delete:
            this.trash(this.chosenFiles);
            break;
        case Clutter.KEY_Down:
            if (alt)
                this.openItems();
            else
                step(0, 1);
            break;
        case Clutter.KEY_Up: step(0, -1); break;
        case Clutter.KEY_Left: step(1, 0); break;
        case Clutter.KEY_Right: step(-1, 0); break;
        case Clutter.KEY_Escape: this.pick(null); break;
        case Clutter.KEY_o: if (ctrl) this.openItems(); break;
        case Clutter.KEY_a: if (ctrl) this.pickAll(); break;
        case Clutter.KEY_c: if (ctrl) this.copy(false); break;
        case Clutter.KEY_x: if (ctrl) this.copy(true); break;
        case Clutter.KEY_v: if (ctrl) this.paste(); break;
        case Clutter.KEY_N: if (ctrl) this.newFolder(); break;
        default: return Clutter.EVENT_PROPAGATE;
        }
        return Clutter.EVENT_STOP;
    }

    // ---- doing things with files
    get chosenFiles() {
        return [...this.chosen].map(t => t.item.file);
    }

    openItems() {
        for (const t of this.chosen)
            openUri(t.item.file.get_uri());
    }

    _freeName(name) {
        const dot = name.lastIndexOf('.'), [stem, end] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
        let file = this.dir.get_child(name);
        for (let n = 2; file.query_exists(null); n++)
            file = this.dir.get_child(`${stem} ${n}${end}`);
        return file;
    }

    newFolder() {
        const file = this._freeName(_('Untitled Folder'));
        try {
            file.make_directory(null);
            this._renameNext = file.get_basename();
        } catch (e) {
            Main.notifyError(_('The folder could not be created'), e.message);
        }
    }

    rename(tile, name) {
        const {item} = tile;
        try {
            const moved = item.file.set_display_name(name, null), now = moved.get_basename();
            this._places[now] = tile.cell;
            delete this._places[item.name];
            this._keepPlaces();
        } catch (e) {
            Main.notifyError(_('The name could not be changed'), e.message);
        }
        this._soon();
    }

    trash(files) {
        for (const f of files) {
            f.trash_async(GLib.PRIORITY_DEFAULT, null, (o, res) => {
                try {
                    o.trash_finish(res);
                } catch (e) {
                    Main.notifyError(_('“%s” could not be moved to the Trash').format(o.get_basename()), e.message);
                }
            });
        }
    }

    // Files does the work: it shows progress, asks before replacing and can undo
    _operate(method, uris, target) {
        Gio.DBus.session.call('org.gnome.Nautilus', '/org/gnome/Nautilus/FileOperations2', 'org.gnome.Nautilus.FileOperations2',
            method, new GLib.Variant('(assa{sv})', [uris, target, {}]), null, Gio.DBusCallFlags.NONE, -1, null, (c, res) => {
                try {
                    c.call_finish(res);
                } catch (e) {
                    Main.notifyError(_('The files could not be moved'), e.message);
                }
            });
    }

    move(files, folder) {
        this._operate('MoveURIs', files.map(f => f.get_uri()), folder.get_uri());
    }

    copyTo(files, folder) {
        this._operate('CopyURIs', files.map(f => f.get_uri()), folder.get_uri());
    }

    copy(cut) {
        const uris = this.chosenFiles.map(f => f.get_uri());
        if (!uris.length)
            return;
        const text = `${cut ? 'cut' : 'copy'}\n${uris.join('\n')}`;
        St.Clipboard.get_default().set_content(St.ClipboardType.CLIPBOARD, 'x-special/gnome-copied-files', new TextEncoder().encode(text));
    }

    paste() {
        St.Clipboard.get_default().get_content(St.ClipboardType.CLIPBOARD, 'x-special/gnome-copied-files', (_c, bytes) => {
            const [how, ...uris] = new TextDecoder().decode(bytes?.get_data() ?? new Uint8Array()).trim().split('\n');
            if (uris.length)
                this._operate(how === 'cut' ? 'MoveURIs' : 'CopyURIs', uris, this.dir.get_uri());
        });
    }

    _info(files) {
        Gio.DBus.session.call('org.freedesktop.FileManager1', '/org/freedesktop/FileManager1', 'org.freedesktop.FileManager1',
            'ShowItemProperties', new GLib.Variant('(ass)', [files.map(f => f.get_uri()), '']), null, Gio.DBusCallFlags.NONE, -1, null, null);
    }

    menuFor(tile) {
        this._menu?.destroy();
        const [x, y] = global.get_pointer();
        Main.layoutManager.setDummyCursorGeometry(x, y, 0, 0);
        const menu = this._menu = new PopupMenu.PopupMenu(Main.layoutManager.dummyCursor, 0, St.Side.TOP);
        menu.actor.add_style_class_name('pharos-bar-menu');
        Main.uiGroup.add_child(menu.actor);
        menu.actor.hide();
        this._manager ??= new PopupMenu.PopupMenuManager(this.actor);
        this._manager.addMenu(menu);
        const rule = () => menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        if (tile) {
            const files = this.chosenFiles;
            menu.addAction(_('Open'), () => this.openItems());
            rule();
            menu.addAction(_('Move to Trash'), () => this.trash(files));
            rule();
            menu.addAction(_('Get Info'), () => this._info(files));
            if (files.length === 1)
                menu.addAction(_('Rename'), () => tile.rename());
            rule();
            menu.addAction(files.length > 1 ? ngettext('Copy %d Item', 'Copy %d Items', files.length).format(files.length) : _('Copy “%s”').format(tile.item.label), () => this.copy(false));
        } else {
            menu.addAction(_('New Folder'), () => this.newFolder());
            menu.addAction(_('Paste'), () => this.paste());
            rule();
            menu.addAction(_('Show Desktop Folder'), () => openUri(this.dir.get_uri()));
            const sort = new Flyout(_('Sort By')), now = this._settings.get_string('desktop-sort');
            for (const [k, t] of [['name', _('Name')], ['kind', _('Kind')], ['date', _('Date Modified')], ['size', _('Size')]]) {
                sort.menu.addAction(t, () => {
                    this._settings.set_string('desktop-sort', k);
                    this._places = {};
                    this._keepPlaces();
                    this.arrange();
                }).setOrnament(now === k ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE);
            }
            menu.addMenuItem(sort);
            rule();
            menu.addAction(_('Change Wallpaper…'), () => run('gnome-control-center', 'background', 'wallpaper'));
            menu.addAction(_('Display Settings…'), () => run('gnome-control-center', 'display'));
        }
        menu.open();
    }

    destroy() {
        this._ticket = null;
        if (this._timer)
            GLib.source_remove(this._timer);
        this._monitor?.cancel();
        this.drop.destroy();
        this._signals.clear();
        this._menu?.destroy();
        this._thumbs = null;
        this._windows.desktopFocused = false;
        this._layer.destroy();
        if (this._extentLater)
            GLib.source_remove(this._extentLater);
    }
}
