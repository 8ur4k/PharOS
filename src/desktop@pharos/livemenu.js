// What the menus of the bar have in common.
import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {rtl, run} from './util.js';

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
