// What the menus of the bar have in common.
import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {rtl, run} from './util.js';

// While a menu of the bar is open: a click on another sign goes on to that one, a click anywhere else closes it.
export function goTo(actor) {
    const {menuManager: manager} = Main.panel, {activeMenu: menu} = manager, to = manager._findMenuForSource(actor);
    if (!to || to === menu) {
        menu.close();
    } else if (to.sourceActor.press) {
        menu.close();
        to.sourceActor.press();
    } else {
        manager._changeMenu(to);
    }
}

// The shell opens the next menu as soon as the pointer passes over its sign. Here it takes a click. Gives back what
// undoes it.
export function openByClick() {
    const {menuManager: manager} = Main.panel, stock = manager._clickGesture;
    const click = new Clutter.ClickGesture({recognize_on_press: true});
    const under = () => global.stage.get_event_actor(click.get_point_event(0));
    click.connect('may-recognize', () => !manager.activeMenu.actor.contains(under()));
    click.connect('recognize', () => goTo(under()));
    manager.activeMenu?.close();
    manager._clickGesture = click;
    manager._checkHoveredMenu = () => {};
    return () => {
        manager.activeMenu?.close();
        manager._clickGesture = stock;
        delete manager._checkHoveredMenu;
    };
}

// shows all of its text, on several lines if need be
export function wrap(label) {
    label.clutter_text.set({line_wrap: true, line_wrap_mode: Pango.WrapMode.WORD_CHAR, ellipsize: Pango.EllipsizeMode.NONE});
    return label;
}

const live = Base => class extends Base {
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

    heading(text, end = null) {
        const item = new PopupMenu.PopupBaseMenuItem({activate: false, hover: false, can_focus: false, style_class: 'pharos-status-title'});
        item.add_child(new St.Label({text, x_expand: true, y_align: Clutter.ActorAlign.CENTER}));
        if (end)
            item.add_child(end);
        this.addMenuItem(item);
    }

    // long: a sentence that may take several lines
    note(text, long = false) {
        const item = new PopupMenu.PopupMenuItem(text, {reactive: false, style_class: `pharos-status-note ${long ? 'pharos-status-long' : ''}`});
        if (long)
            wrap(item.label);
        this.addMenuItem(item);
    }

    // the last line: the page in Settings
    settings(text, ...panel) {
        this.rule();
        this.item(text, null, () => run('gnome-control-center', ...panel));
    }
};

// A menu that is written anew each time it opens, so it always tells the truth.
export class LiveMenu extends live(PopupMenu.PopupMenu) {
    constructor(source, fill) {
        super(source, 0, St.Side.TOP);
        this._fill = fill;
        this.actor.add_style_class_name('pharos-bar-menu');
        this.setSourceAlignment(rtl() ? 1 : 0);
    }

    open(params) {
        this.removeAll();
        this._fill(this);
        super.open(params);
    }
}

// the same inside another menu
export class LivePage extends live(PopupMenu.PopupMenuSection) {}
