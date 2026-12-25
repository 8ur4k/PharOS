// A line of a menu with another menu beside it, as on a Mac: it opens as soon as the pointer rests on the line.
import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {rtl} from './util.js';

const REST = 100;       // ms on the line until the menu opens
const DETOUR = 300;     // ms the pointer may rest on another line on its way into the menu
const CAPTURE = Clutter.EventPhase.CAPTURE;

export class Flyout extends PopupMenu.PopupBaseMenuItem {
    static {
        GObject.registerClass({GTypeName: 'PharosFlyout'}, this);
        for (const key of [Clutter.KEY_Left, Clutter.KEY_Right])
            this.get_binding_pool().install_closure('open', key, 0, line => line._enter(key));
    }

    _init(text) {
        super._init();
        this.label = new St.Label({text, x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        this.label_actor = this.label;
        this.add_child(this.label);
        this.add_child(PopupMenu.arrowIcon(St.Side.RIGHT));
        this.add_accessible_state(Atk.StateType.EXPANDABLE);

        const menu = this.menu = new PopupMenu.PopupMenu(this, 0, rtl() ? St.Side.RIGHT : St.Side.LEFT);
        menu.actor.add_style_class_name('pharos-bar-menu');
        menu.actor.add_style_class_name('pharos-flyout');
        menu.setSourceAlignment(0);
        menu.actor.hide();
        Main.uiGroup.add_child(menu.actor);
        menu.itemActivated = () => this._closeAll();
        menu.connect('open-state-changed', (_m, open) => (open ? this._opened() : this._closed()));

        // While it is open it gets all input, also what happens over the menu it belongs to.
        const keys = new Clutter.KeyController();
        keys.connect('key-press', () => this._key(keys.get_key()[1]));
        menu.actor.add_action_full('pharos-flyout-keys', CAPTURE, keys);
        const motion = new Clutter.MotionController();
        for (const signal of ['enter', 'motion'])
            motion.connect(signal, (_c, sprite) => this._moved(sprite));
        menu.actor.add_action_full('pharos-flyout-motion', CAPTURE, motion);
        const click = new Clutter.ClickGesture({recognize_on_press: true});
        const under = () => global.stage.get_event_actor(click.get_point_event(0));
        click.connect('may-recognize', () => !menu.actor.contains(under()) && !this.contains(under()));
        click.connect('recognize', () => (this._top.actor.contains(under()) ? menu.close() : this._closeAll()));
        menu.actor.add_action_full('pharos-flyout-click', CAPTURE, click);

        this.connect('notify::hover', () => {
            this._wait(this.hover && !menu.isOpen ? REST : 0, () => this._getTopMenu().isOpen && this._open());
        });
        this.connect('destroy', () => {
            this._wait(0);
            menu.destroy();
        });
    }

    _open() {
        const {actor, box} = this.menu;
        this.menu.open();
        // its first line stands at the height of this one; half a pixel, as the place is rounded down
        const line = this.get_theme_node().get_content_box(this.get_allocation_box()), edge = box.get_theme_node();
        const above = edge.get_border_width(St.Side.TOP) + edge.get_padding(St.Side.TOP) + line.y1 - 0.5;
        actor.setPosition(this, above / actor.get_preferred_height(-1)[1]);
    }

    // a click or Return opens it at once, and the menu around it stays
    activate() {
        this._open();
    }

    // one thing at a time that happens later, or nothing any more
    _wait(ms, then) {
        if (this._timer)
            GLib.source_remove(this._timer);
        this._timer = ms && GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this._timer = 0;
            then();
            return GLib.SOURCE_REMOVE;
        });
    }

    _opened() {
        const {menu} = this;
        this._wait(0);
        this._top = this._getTopMenu();
        this._top.connectObject('open-state-changed', () => menu.close(), this);
        this._grab = Main.pushModal(menu.actor, {actionMode: Shell.ActionMode.POPUP});
        this._left = null;
        this.add_style_class_name('pharos-flyout-open');
        this.add_accessible_state(Atk.StateType.EXPANDED);
    }

    _closed() {
        this._wait(0);
        this._top.disconnectObject(this);
        Main.popModal(this._grab);
        // the keyboard goes where the pointer is, not back to this line
        if (this._top.isOpen)
            (this._top._getMenuItems().find(i => i.hover) ?? this._top.actor).grab_key_focus();
        this.remove_style_class_name('pharos-flyout-open');
        this.remove_accessible_state(Atk.StateType.EXPANDED);
    }

    _closeAll() {
        this.menu.close();
        this._top.close();
    }

    // the arrow key that points to the side where menus open
    _enter(key) {
        if (key !== (rtl() ? Clutter.KEY_Left : Clutter.KEY_Right))
            return Clutter.EVENT_PROPAGATE;
        this._open();
        this.menu.actor.navigate_focus(null, St.DirectionType.TAB_FORWARD, false);
        return Clutter.EVENT_STOP;
    }

    _key(key) {
        const {actor} = this.menu, inside = global.stage.get_key_focus() !== actor && actor.contains(global.stage.get_key_focus());
        if (key === Clutter.KEY_Escape) {
            this._closeAll();
        } else if (key === (rtl() ? Clutter.KEY_Right : Clutter.KEY_Left)) {
            this.menu.close();
            this.grab_key_focus();
        } else if (!inside && [Clutter.KEY_Down, Clutter.KEY_Up, Clutter.KEY_Left, Clutter.KEY_Right].includes(key)) {
            actor.navigate_focus(null, St.DirectionType.TAB_FORWARD, false);
        } else {
            return Clutter.EVENT_PROPAGATE;
        }
        return Clutter.EVENT_STOP;
    }

    _moved(sprite) {
        const {menu} = this, {x, y} = sprite.get_coords(), {menuManager} = Main.panel;
        this._wait(0);
        let at = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
        if (!at || menu.actor.contains(at))
            return;
        if (this.contains(at)) {
            this._left = [x, y];
            return;
        }
        // another title in the menu bar, or another line of the menu around it
        if (Main.panel.contains(at)) {
            menu.close();
            if (menuManager.activeMenu === this._top)
                menuManager._checkHoveredMenu(sprite);
            return;
        }
        if (!this._top.actor.contains(at))
            return;
        while (at !== this._top.actor && !(at instanceof PopupMenu.PopupBaseMenuItem))
            at = at.get_parent();
        if (at === this._top.actor)
            return;
        if (this._onTheWay(x, y))
            this._wait(DETOUR, () => menu.close());
        else
            menu.close();
    }

    // between the place where the pointer left the line and the near edge of the menu
    _onTheWay(x, y) {
        if (!this._left)
            return false;
        const [x0, y0] = this._left, {origin, size} = this.menu.actor.get_transformed_extents();
        const near = origin.x > x0 ? origin.x : origin.x + size.width, way = (x - x0) / (near - x0);
        return way > 0 && y > y0 + (origin.y - y0) * way && y < y0 + (origin.y + size.height - y0) * way;
    }
}
