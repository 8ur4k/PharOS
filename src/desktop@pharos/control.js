// The control centre: round signs and cards on a grid of four columns, as on a Mac. The shell's own tiles stay hidden
// behind it and do the work; what is shown here is written anew each time it opens. What can stand in it is told by
// controls.js, what does by the setting "controls". "Edit Controls" moves, resizes, removes and adds, also to and from the
// menu bar above (status.js).
import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {build, controls, picture, round, wrapped} from './controls.js';
import {LivePage} from './livemenu.js';
import {Recorders} from './recorders.js';
import {EASE, rtl} from './util.js';

const COLUMNS = 4, SHELF = 3;       // of the grid, of the controls that can be added
const SPAN = {s: [1, 1], m: [2, 1], l: [4, 1], q: [2, 2]}, GAP = 10;
// in the bar the network has one sign, whichever way it comes
const IN_BAR = {wifi: 'network', ethernet: 'network'};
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

const holds = (actor, x, y) => {
    const [, px, py] = actor.transform_stage_point(x, y);
    return px >= 0 && py >= 0 && px < actor.width && py < actor.height;
};

// to be looked at only
const still = actor => {
    actor.can_focus = false;
    actor.get_children().forEach(still);
    return actor;
};

// what is in it keeps its full height; otherwise it would be squeezed before it is scrolled
const Column = GObject.registerClass(class PharosColumn extends St.BoxLayout {
    vfunc_get_preferred_height(width) {
        // whole, or a bar to scroll appears for less than a pixel
        const natural = Math.ceil(super.vfunc_get_preferred_height(width)[1]);
        return [natural, natural];
    }
});

export class ControlCentre {
    // pages: what opens behind a name, as functions that fill a menu; "volume" makes a slider, "icon" a picture of ours
    // bar: what lays out the menu bar (lay) and tells what can be seen there (seen)
    constructor(quick, settings, pages, bar) {
        this._bar = bar;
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
        if (this._pan)
            this._still();
        this._body?.destroy();
        this._page?.destroy();
        this._scroll?.destroy();
        this._body = this._page = this._scroll = null;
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
        this._ids = this._settings.get_string('bar').split(' ').filter(id => id);
        this._items = this._settings.get_string('controls').split(' ').filter(entry => entry).map(entry => entry.split(':')).map(([id, size]) => ({id, size}));
        const show = page => this._show(page);
        const leave = action => {
            this._menu.close();
            action();
        };
        this._all = controls(this._quick, this._pages, leave, show);

        this._body = new St.BoxLayout({style_class: 'pharos-control-body'});
        const side = new St.BoxLayout({style_class: 'pharos-control', orientation: VERTICAL}), foot = new St.BoxLayout({style_class: 'pharos-control-foot', x_align: CENTER});
        this._grid = new St.Widget({layout_manager: new Clutter.GridLayout({column_homogeneous: true, column_spacing: GAP, row_spacing: GAP}), x_expand: true, y_expand: false});
        const column = new St.BoxLayout({orientation: VERTICAL, x_expand: true});
        if (!editing)
            column.add_child(new Recorders(this._quick, this._pages.sharing).actor);
        column.add_child(this._grid);
        const view = this._scrolled(column);
        side.add_child(view);
        const button = (words, action) => {
            const key = new St.Button({label: words, style_class: 'pharos-control-key', can_focus: true});
            key.connect('clicked', action);
            foot.add_child(key);
        };
        if (editing) {
            this._body.add_child(this._gallery());
            // area: where something can be dropped, view: where something can be taken
            this._places.grid = {area: side, view};
            button(_('Reset'), () => {
                this._settings.reset('controls');
                this._settings.reset('bar');
                this._bar.lay(this._settings.get_string('bar').split(' '));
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
        if (editing)
            this._move();
    }

    // the grid with what this computer has; what was there before glides to its new place
    _lay() {
        const {_grid: grid} = this, layout = grid.layout_manager, shown = this._shown(), spots = places(shown.map(item => item.size)), old = new Map();
        const place = ({actor}) => {
            const box = actor.get_allocation_box();
            return [box.x1, box.y1];
        };
        grid.get_children().filter(actor => !shown.some(item => item.actor === actor)).forEach(actor => actor.destroy());
        for (const item of shown.filter(({actor}) => actor)) {
            const [x, y] = place(item);
            old.set(item, [x + item.actor.translation_x, y + item.actor.translation_y]);
        }
        shown.forEach((item, n) => {
            const [column, row] = spots[n];
            if (old.has(item)) {
                layout.child_set_property(grid, item.actor, 'left-attach', column);
                layout.child_set_property(grid, item.actor, 'top-attach', row);
                return;
            }
            const part = build(this._all[item.id], item.size, page => this._show(page));
            item.actor = this._editing ? this._frame(item, part) : part;
            item.actor.connect('destroy', () => (item.actor = null));
            layout.attach(item.actor, column, row, ...SPAN[item.size]);
        });
        if (!old.size)
            return;
        // only the grid knows yet that something has changed; asked for its own place it also gives the parts their new ones
        grid.get_allocation_box();
        for (const [item, [x, y]] of old) {
            const now = place(item);
            item.actor.remove_all_transitions();
            item.actor.set({translation_x: x - now[0], translation_y: y - now[1]});
            item.actor.ease({translation_x: 0, translation_y: 0, duration: 200, mode: EASE});
        }
    }

    _shown(items = this._items) {
        return items.filter(item => this._all[item.id]?.here);
    }

    // after each change
    _save() {
        this._settings.set_string('controls', this._items.map(({id, size}) => `${id}:${size}`).join(' '));
        this._settings.set_string('bar', this._ids.join(' '));
        this._offers();
    }

    // ---- editing
    // a control that does nothing but be moved, with signs to remove and to resize it
    _frame(item, part) {
        const {name, sizes} = this._all[item.id], frame = new St.Widget({layout_manager: new Clutter.BinLayout(), x_expand: true, y_expand: true});
        frame.add_child(still(part));
        frame.add_child(new St.Widget({reactive: true, x_expand: true, y_expand: true}));
        const corner = (icon_name, words, align, action) => {
            const key = new St.Button({icon_name, style_class: 'pharos-control-corner', accessible_name: `${words} ${name}`, can_focus: true, x_align: align, y_align: align, x_expand: true, y_expand: true});
            key.connect('clicked', () => {
                action();
                this._lay();
                this._save();
            });
            frame.add_child(key);
        };
        corner('list-remove-symbolic', _('Remove'), START, () => this._items.splice(this._items.indexOf(item), 1));
        if (sizes.length > 1) {
            corner('view-fullscreen-symbolic', _('Size'), END, () => this._items.splice(this._items.indexOf(item), 1,
                {id: item.id, size: sizes[(sizes.indexOf(item.size) + 1) % sizes.length]}));
        }
        return frame;
    }

    // Everything is moved by one gesture, so that what is held may come and go below it. What is held hangs on the pointer as
    // a picture of its own, always at the point where it was taken; in the grid or the bar a gap shows where it would stand.
    _move() {
        const pan = this._pan = new Clutter.PanGesture({begin_threshold: 3}), {box} = this._menu;
        let found;
        pan.connect('may-recognize', () => {
            const {x, y} = pan.get_begin_centroid_abs();
            found = this._pick(x, y);
            return !!found;
        });
        pan.connect('recognize', () => {
            this._land();
            const {x, y} = pan.get_begin_centroid_abs(), {sign, ...what} = found, [left, top] = sign.get_transformed_position();
            const part = (at, size) => Math.min(1, Math.max(0, at / size));
            this._held = {...what, items: [...this._items], ids: [...this._ids], grab: [part(x - left, sign.width), part(y - top, sign.height)]};
            this._carry();
        });
        pan.connect('pan-update', () => this._carry());
        pan.connect('end', () => this._drop());
        pan.connect('cancel', () => {
            this._put(null);
            this._drop();
        });
        box.reactive = true;         // else it hears nothing
        // before the lists, which would scroll when the first movement is a big one
        box.add_action_full('pharos-move', Clutter.EventPhase.CAPTURE, pan);

        // the menu keeps the pointer for itself, so the bar is taken hold of through a pane that belongs to the menu
        const layer = this._layer = new St.Widget({layout_manager: new Clutter.FixedLayout(), width: 0, height: 0});
        const pane = new St.Widget({style_class: 'pharos-bar-pane', reactive: true, width: Main.panel.width, height: Main.panel.height});
        const click = new Clutter.ClickGesture();
        click.connect('recognize', () => this._menu.close());
        pane.add_action(click);
        layer.add_child(pane);
        const follow = () => {
            const [x, y] = layer.get_transformed_position(), [left, top] = Main.panel.get_transformed_position();
            pane.set({translation_x: left - x, translation_y: top - y});
        };
        layer.connect('notify::allocation', follow);
        this._menu.actor.connectObject('notify::allocation', follow, layer);
        box.add_child(layer);
    }

    _still() {
        const pan = this._pan;
        this._pan = null;
        if (this._held && !this._held.done)
            this._put(null);
        this._land();
        this._menu.box.remove_action(pan);
        this._menu.box.reactive = false;
        this._layer.destroy();
    }

    _zone(x, y) {
        if (holds(Main.panel, x, y))
            return 'bar';
        return Object.keys(this._places).find(name => holds(this._places[name].area, x, y)) ?? null;
    }

    // what lies there: id, size, where it is from, the actor it is seen by
    _pick(x, y) {
        const from = this._zone(x, y);
        if (from === 'bar') {
            const [id, sign] = this._bar.seen.find(([, button]) => holds(button.container, x, y)) ?? [];
            const own = id === 'network' ? ['wifi', 'ethernet'].find(name => this._all[name].here) : id;
            return own && {id: own, size: this._items.find(item => item.id === own)?.size ?? this._all[own].sizes[0], from, sign};
        }
        if (!from || !holds(this._places[from].view, x, y))
            return null;
        if (from === 'grid') {
            const item = this._shown().find(({actor}) => holds(actor, x, y));
            return item && {id: item.id, size: item.size, from, sign: item.actor.get_first_child()};
        }
        const [id, offer] = [...this._offered].find(([, button]) => holds(button, x, y)) ?? [];
        return id && {id, size: this._all[id].sizes[0], from, sign: offer.child.get_first_child()};
    }

    _carry() {
        const held = this._held, [x, y] = global.get_pointer(), zone = this._zone(x, y);
        if (!held.copy || zone !== held.zone)
            this._dress(zone ?? held.from);
        const {copy, grab} = held, [left, top] = [x - grab[0] * copy.width, y - grab[1] * copy.height];
        copy.set_position(Math.round(left), Math.round(top));
        this._put(zone, zone === 'bar' ? x : [left, top]);
    }

    // the picture of what is held, as it looks in that place
    _dress(place) {
        const held = this._held, control = this._all[held.id], [width, height] = SPAN[held.size], [column, row] = this._cells();
        held.copy?.destroy();
        let part;
        if (place === 'grid') {
            part = still(build(control, held.size));
            if (held.size !== 's')
                part.set({width: width * column - GAP, height: height * row - GAP});
        } else {
            part = picture(control.icon);
            if (place === 'list')
                part = new St.Bin({style_class: 'pharos-round', child: part});
        }
        held.copy = new St.Bin({child: part, style_class: `pharos-held ${place === 'bar' ? 'pharos-held-bar' : ''}`});
        Main.uiGroup.add_child(held.copy);
    }

    // how far it is from one column and from one row of the grid to the next
    _cells() {
        const {width} = this._places.grid.area, {height} = this._grid, shown = this._shown(), spots = places(shown.map(({size}) => size));
        const rows = Math.max(0, ...spots.map(([, row], n) => row + SPAN[shown[n].size][1]));
        return [(width + GAP) / COLUMNS, rows ? (height + GAP) / rows : (width + GAP) / COLUMNS];
    }

    // Everything as it was when the thing was taken, and the thing itself in its new place. Outside of all places
    // it goes back to where it came from. at: the pointer in the bar, the corner of the picture in the grid
    _put(zone, at) {
        const held = this._held, {id, size, from} = held, mark = IN_BAR[id] ?? id;
        let {items, ids} = held;
        held.zone = zone;
        if (zone) {
            if (zone === 'grid' || from === 'grid')
                items = items.filter(item => item.id !== id);
            if (zone === 'bar' || from === 'bar')
                ids = ids.filter(name => name !== mark);
            if (zone === 'grid') {
                const own = this._items.find(item => item.id === id) ?? {id, size};
                items = items.toSpliced(this._spot(items, own, at), 0, own);
            } else if (zone === 'bar') {
                // before the first one whose middle lies behind the pointer
                const next = this._bar.seen.find(([name, button]) => {
                    const middle = button.container.get_transformed_position()[0] + button.container.width / 2;
                    return name !== mark && (rtl() ? middle < at : middle > at);
                });
                ids = ids.toSpliced(next ? ids.indexOf(next[0]) : ids.length, 0, mark);
            }
        }
        if (items.length !== this._items.length || items.some((item, n) => item !== this._items[n])) {
            this._items = items;
            this._lay();
        }
        if (ids.join() !== this._ids.join()) {
            this._ids = ids;
            this._bar.lay(ids);
        }
        this._veil(true);
    }

    // of all places it could take in the grid, the one that is nearest to the picture
    _spot(items, own, [left, top]) {
        const [column, row] = this._cells(), [, x, y] = this._grid.transform_stage_point(left, top), shown = this._shown(items), now = this._shown().indexOf(own);
        let best = null;
        for (let n = 0; n <= shown.length; n++) {
            const spot = places(shown.map(({size}) => size).toSpliced(n, 0, own.size))[n], far = Math.round(Math.hypot(spot[0] * column - x, spot[1] * row - y));
            if (!best || far < best.far || (far === best.far && n === now))
                best = {n, far};
        }
        return shown[best.n] ? items.indexOf(shown[best.n]) : items.length;
    }

    // where what is held really is by now: in the grid, in the bar, in the list
    _targets() {
        const {id} = this._held;
        return {
            grid: this._shown().find(item => item.id === id)?.actor, list: this._offered.get(id),
            bar: this._bar.seen.find(([name]) => name === (IN_BAR[id] ?? id))?.[1],
        };
    }

    // on: only the picture of what is held can be seen, not the thing itself
    _veil(on) {
        const {zone, from} = this._held, targets = this._targets();
        for (const [place, actor] of Object.entries(targets))
            actor?.set({opacity: on && place === (zone ?? from) ? 0 : 255});
        if (on && zone && from === 'list' && targets.list)
            targets.list.opacity = 90;
    }

    // the picture glides to where the thing now stands
    _drop() {
        const held = this._held, {copy} = held;
        held.done = true;
        this._save();
        this._veil(true);
        const place = held.zone ?? held.from, target = this._targets()[place], sign = place === 'list' ? target?.child.get_first_child() : place === 'grid' ? target?.get_first_child() : target;
        if (!sign) {
            this._land();
            return;
        }
        sign.get_allocation_box();
        const [x, y] = sign.get_transformed_position();
        copy.ease({
            x: Math.round(x + (sign.width - copy.width) / 2), y: Math.round(y + (sign.height - copy.height) / 2), duration: 200, mode: EASE,
            onComplete: () => this._land(),
        });
    }

    // the thing itself takes over
    _land() {
        if (!this._held)
            return;
        this._veil(false);
        this._held.copy?.destroy();
        this._held = null;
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
        const view = this._scrolled(this._shelf, 140);
        box.add_child(view);
        this._places = {list: {area: box, view}};
        this._offers();
        return box;
    }

    _offers() {
        this._shelf.destroy_all_children();
        this._offered = new Map();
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
            this._lay();
            this._save();
        });
        this._offered.set(id, offer);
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
