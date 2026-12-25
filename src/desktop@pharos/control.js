// The control centre: round signs and cards on a grid of four columns, as on a Mac. The shell's own tiles stay hidden
// behind it and do the work; what is shown here is written anew each time it opens. What can stand in it is told by
// controls.js, what does by the setting "controls". "Edit Controls" moves, resizes, removes and adds.
import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {build, controls, picture, round, wrapped} from './controls.js';
import {LivePage} from './livemenu.js';
import {EASE, rtl} from './util.js';

const COLUMNS = 4, SHELF = 3;       // of the grid, of the controls that can be added
const SPAN = {s: [1, 1], m: [2, 1], l: [4, 1], q: [2, 2]};
const {CENTER, START, END} = Clutter.ActorAlign;
const {VERTICAL} = Clutter.Orientation;

// each one takes the first place that is wide enough, from where reading starts: [column, row]
function places(sizes) {
    const taken = new Set();
    return sizes.map(size => {
        const [width, height] = SPAN[size];
        for (let spot = 0; ; spot++) {
            const column = spot % COLUMNS, row = Math.floor(spot / COLUMNS), cells = [];
            for (let x = 0; x < width; x++) {
                for (let y = 0; y < height; y++)
                    cells.push((row + y) * COLUMNS + column + x);
            }
            if (column + width > COLUMNS || cells.some(cell => taken.has(cell)))
                continue;
            cells.forEach(cell => taken.add(cell));
            return [rtl() ? COLUMNS - width - column : column, row];
        }
    });
}

// what is in it keeps its full height; otherwise it would be squeezed before it is scrolled
const Column = GObject.registerClass(class PharosColumn extends St.BoxLayout {
    vfunc_get_preferred_height(width) {
        const [, natural] = super.vfunc_get_preferred_height(width);
        return [natural, natural];
    }
});

export class ControlCentre {
    // pages: what opens behind a name, as functions that fill a menu; "volume" makes a slider, "icon" a picture of ours
    constructor(quick, settings, pages) {
        this._quick = quick;
        this._settings = settings;
        this._pages = pages;
        const menu = this._menu = quick.menu;
        // its layer for the menus of tiles follows the grid and can't be placed without it
        this._stock = [menu._grid, menu._overlay];
        this._stock.forEach(part => part.hide());
        menu.open = params => {
            this._fill();
            Object.getPrototypeOf(menu).open.call(menu, params);
        };
        this._closed = menu.connect('menu-closed', () => this._clear());
    }

    _clear() {
        this._body?.destroy();
        this._page?.destroy();
        this._scroll?.destroy();
        this._body = this._page = this._scroll = this._shelf = null;
    }

    // never higher than the screen; what does not fit is scrolled. rest: what the menu needs besides
    _scrolled(child, rest = 110) {
        const {scale_factor: scale} = St.ThemeContext.get_for_stage(global.stage), {height} = Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex);
        const box = new St.BoxLayout(), column = new Column({orientation: VERTICAL, x_expand: true});
        column.add_child(child);
        box.add_child(column);
        return new St.ScrollView({child: box, hscrollbar_policy: St.PolicyType.NEVER, overlay_scrollbars: true, style: `max-height: ${Math.floor(height / scale) - rest}px;`});
    }

    _fill(editing = false) {
        this._clear();
        this._editing = editing;
        this._items = this._settings.get_string('controls').split(' ').filter(entry => entry).map(entry => entry.split(':')).map(([id, size]) => ({id, size}));
        const show = page => this._show(page);
        const leave = action => {
            this._menu.close();
            action();
        };
        this._all = controls(this._quick, this._pages, leave, show);

        this._body = new St.BoxLayout({style_class: 'pharos-control-body'});
        const side = new St.BoxLayout({style_class: 'pharos-control', orientation: VERTICAL}), foot = new St.BoxLayout({style_class: 'pharos-control-foot', x_align: CENTER});
        this._holder = new St.BoxLayout({orientation: VERTICAL});
        side.add_child(this._scrolled(this._holder));
        const button = (words, action) => {
            const key = new St.Button({label: words, style_class: 'pharos-control-key', can_focus: true});
            key.connect('clicked', action);
            foot.add_child(key);
        };
        if (editing) {
            this._body.add_child(this._gallery());
            button(_('Reset'), () => {
                this._settings.reset('controls');
                this._fill(true);
            });
            button(_('Done'), () => this._fill());
        } else {
            button(_('Edit Controls'), () => this._fill(true));
        }
        side.add_child(foot);
        this._body.add_child(side);
        this._menu.box.add_child(this._body);
        this._lay();
    }

    // the grid with what this computer has
    _lay() {
        this._holder.destroy_all_children();
        const layout = new Clutter.GridLayout({column_homogeneous: true, column_spacing: 10, row_spacing: 10});
        this._grid = new St.Widget({layout_manager: layout, x_expand: true, y_expand: false});
        this._holder.add_child(this._grid);
        for (const item of this._shown()) {
            const part = build(this._all[item.id], item.size, page => this._show(page));
            item.actor = this._editing ? this._frame(item, part) : part;
        }
        const spots = places(this._shown().map(item => item.size));
        this._shown().forEach((item, n) => layout.attach(item.actor, ...spots[n], ...SPAN[item.size]));
    }

    _shown() {
        return this._items.filter(item => this._all[item.id]?.here);
    }

    _save() {
        this._settings.set_string('controls', this._items.map(({id, size}) => `${id}:${size}`).join(' '));
    }

    // ---- editing
    // a control that does nothing but be moved, with signs to remove and to resize it
    _frame(item, part) {
        const {name, sizes} = this._all[item.id], frame = new St.Widget({layout_manager: new Clutter.BinLayout(), x_expand: true, y_expand: true});
        const still = actor => {
            actor.can_focus = false;
            actor.get_children().forEach(still);
        };
        still(part);
        frame.add_child(part);
        const cover = new St.Widget({reactive: true, x_expand: true, y_expand: true});
        const pan = new Clutter.PanGesture({begin_threshold: 3});
        let from;
        pan.connect('recognize', () => {
            from = global.get_pointer();
            this._over = null;
            this._grid.set_child_above_sibling(frame, null);
            frame.opacity = 200;
        });
        pan.connect('pan-update', () => {
            const [x, y] = global.get_pointer();
            // where it lies changes with its neighbours, so its place is remembered in the moving itself
            frame.set({translation_x: frame.translation_x + x - from[0], translation_y: frame.translation_y + y - from[1]});
            from = [x, y];
            this._drag(item, x, y);
        });
        const drop = () => {
            frame.opacity = 255;
            frame.ease({translation_x: 0, translation_y: 0, duration: 200, mode: EASE});
            this._save();
        };
        pan.connect('end', drop);
        pan.connect('cancel', drop);
        cover.add_action(pan);
        frame.add_child(cover);
        const corner = (icon_name, words, align, action) => {
            const key = new St.Button({icon_name, style_class: 'pharos-control-corner', accessible_name: `${words} ${name}`, can_focus: true, x_align: align, y_align: align, x_expand: true, y_expand: true});
            key.connect('clicked', () => {
                action();
                this._save();
                this._lay();
                this._offers();
            });
            frame.add_child(key);
        };
        corner('list-remove-symbolic', _('Remove'), START, () => this._items.splice(this._items.indexOf(item), 1));
        if (sizes.length > 1)
            corner('view-fullscreen-symbolic', _('Size'), END, () => (item.size = sizes[(sizes.indexOf(item.size) + 1) % sizes.length]));
        return frame;
    }

    // the one that is held takes the place of the one it is moved onto, and the others make room
    _drag(item, x, y) {
        const [, px, py] = this._grid.transform_stage_point(x, y);
        const over = this._shown().find(({actor}) => {
            const box = actor.get_allocation_box();
            return px >= box.x1 && px < box.x2 && py >= box.y1 && py < box.y2;
        });
        if (over === this._over)
            return;
        this._over = over;
        if (!over || over === item)
            return;
        const to = this._items.indexOf(over);
        this._items.splice(this._items.indexOf(item), 1);
        this._items.splice(to, 0, item);
        const shown = this._shown(), spots = places(shown.map(({size}) => size)), old = new Map(shown.map(({actor}) => [actor, actor.get_allocation_box()]));
        shown.forEach(({actor}, n) => {
            this._grid.layout_manager.child_set_property(this._grid, actor, 'left-attach', spots[n][0]);
            this._grid.layout_manager.child_set_property(this._grid, actor, 'top-attach', spots[n][1]);
        });
        for (const [actor, was] of old) {
            const now = actor.get_allocation_box();
            actor.translation_x += was.x1 - now.x1;
            actor.translation_y += was.y1 - now.y1;
            if (actor !== item.actor)
                actor.ease({translation_x: 0, translation_y: 0, duration: 200, mode: EASE});
        }
    }

    // what can be added, beside the grid
    _gallery() {
        const box = new St.BoxLayout({style_class: 'pharos-gallery', orientation: VERTICAL});
        this._search = new St.Entry({
            style_class: 'search-entry pharos-gallery-search', hint_text: _('Search'), can_focus: true,
            primary_icon: new St.Icon({icon_name: 'edit-find-symbolic', style_class: 'popup-menu-icon'}),
        });
        this._search.clutter_text.connect('text-changed', () => this._offers());
        this._shelf = new St.BoxLayout({orientation: VERTICAL, style_class: 'pharos-gallery-list'});
        box.add_child(this._search);
        box.add_child(this._scrolled(this._shelf, 140));
        this._offers();
        return box;
    }

    _offers() {
        this._shelf.destroy_all_children();
        const word = this._search.text.trim().toLocaleLowerCase(), groups = new Map();
        for (const [id, control] of Object.entries(this._all)) {
            if (!control.here || this._items.some(item => item.id === id) || !`${control.name} ${control.group}`.toLocaleLowerCase().includes(word))
                continue;
            if (!groups.has(control.group))
                groups.set(control.group, []);
            groups.get(control.group).push([id, control]);
        }
        for (const [name, list] of groups) {
            this._shelf.add_child(new St.Label({text: name, style_class: 'pharos-gallery-group'}));
            while (list.length) {
                const line = new St.BoxLayout({style_class: 'pharos-gallery-line'});
                list.splice(0, SHELF).forEach(offer => line.add_child(this._offer(...offer)));
                this._shelf.add_child(line);
            }
        }
        if (!groups.size)
            this._shelf.add_child(wrapped(word ? _('No Results') : _('All controls have been added'), 'pharos-pill-state'));
    }

    _offer(id, {name, icon, sizes}) {
        const box = new St.BoxLayout({orientation: VERTICAL, style_class: 'pharos-offer-box'}), words = wrapped(name, 'pharos-offer-name');
        words.set({x_align: CENTER});
        words.clutter_text.set({line_alignment: 1});
        box.add_child(new St.Bin({style_class: 'pharos-round', child: picture(icon), x_align: CENTER}));
        box.add_child(words);
        const offer = new St.Button({child: box, style_class: 'pharos-offer', accessible_name: name, can_focus: true, y_align: START});
        offer.connect('clicked', () => {
            this._items.push({id, size: sizes[0]});
            this._save();
            this._lay();
            this._offers();
        });
        return offer;
    }

    // ---- a page in place of the grid, with an arrow that leads back
    _show(fill) {
        const page = this._page = new LivePage();
        page.actor.add_style_class_name('pharos-control-page');
        fill(page);
        const back = round('go-previous-symbolic', _('Back'), () => this._fill());
        back.style_class = 'pharos-back';
        page.firstMenuItem.setOrnament(PopupMenu.Ornament.HIDDEN);
        page.firstMenuItem.insert_child_at_index(back, 0);
        this._body.destroy();
        this._body = null;
        this._menu.addMenuItem(page);
        this._menu.box.remove_child(page.actor);
        this._scroll = this._scrolled(page.actor);
        this._menu.box.add_child(this._scroll);
        back.grab_key_focus();
    }

    destroy() {
        this._menu.disconnect(this._closed);
        delete this._menu.open;
        this._clear();
        this._stock.forEach(part => part.show());
    }
}
