// What opens under the clock: the notifications, and below them a small month.
// The parts are those of the shell; only their arrangement is ours.
import Clutter from 'gi://Clutter';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {EASE, rtl} from './util.js';

export class NotificationCentre {
    constructor() {
        const date = this._date = Main.panel.statusArea.dateMenu, {menu, _messageList: list} = date;
        this._list = list;
        this._area = list.get_parent();
        this._stock = {orientation: this._area.orientation, alignment: menu._arrowAlignment};
        this._area.orientation = Clutter.Orientation.VERTICAL;
        menu._arrowAlignment = 1;
        // the source side is not mirrored by the shell, the arrow side is
        menu.setSourceAlignment(rtl() ? 0 : 1);
        menu.actor.add_style_class_name('pharos-notes');

        // the heading says it when there is nothing, so the big empty sign can go
        this._title = new St.Label({style_class: 'pharos-notes-title', x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        this._controls = list._clearButton.get_parent();
        this._controls.insert_child_at_index(this._title, 0);
        this._box = this._controls.get_parent();
        this._box.set_child_at_index(this._controls, 0);
        list._clearButton.x_expand = false;

        // today and the month stay; events, world clocks and weather go
        this._gone = [date._date, date._displaysSection, list._placeholder];
        for (const part of this._gone) {
            part.hide();
            part.connectObject('notify::visible', () => part.visible && part.hide(), this);
        }

        // GNOME writes 01, 02 in some languages; a calendar on the Mac says 1, 2
        const month = this._month = date._calendar, plain = month._rebuildCalendar;
        month._rebuildCalendar = function () {
            plain.call(this);
            for (const day of this._buttons)
                day.label = day.label.replace(/^[0\u0660\u06f0](?=.)/, '');
        };
        month._rebuildCalendar();
        month._update();

        this._empty = list._messageView.connect('notify::empty', () => this._sync());
        this._sync();

        // it comes in from the edge of the screen
        this._open = menu.connect('open-state-changed', (_m, open) => {
            if (!open || !St.Settings.get().enable_animations)
                return;
            const {box} = menu, side = box.text_direction === Clutter.TextDirection.RTL ? -1 : 1;
            box.translation_x = 60 * side;
            box.ease({translation_x: 0, duration: 260, mode: EASE});
        });
    }

    _sync() {
        const {empty} = this._list._messageView;
        this._title.text = empty ? _('No New Notifications') : _('Notifications');
        this._list._scrollView.visible = this._list._clearButton.visible = !empty;
    }

    destroy() {
        const {_date: date, _list: list, _stock: stock} = this, {menu} = date;
        menu.disconnect(this._open);
        menu.box.remove_transition('translation_x');
        menu.box.translation_x = 0;
        list._messageView.disconnect(this._empty);
        this._gone.forEach(part => part.disconnectObject(this));
        delete this._month._rebuildCalendar;
        this._month._rebuildCalendar();
        this._month._update();
        date._date.show();
        date._displaysSection.visible = Main.sessionMode.allowSettings;
        this._title.destroy();
        this._box.set_child_at_index(this._controls, -1);
        list._clearButton.x_expand = true;
        list._scrollView.show();
        list._placeholder.visible = list._messageView.empty;
        this._area.orientation = stock.orientation;
        menu._arrowAlignment = stock.alignment;
        menu.setSourceAlignment(0.5);
        menu.actor.remove_style_class_name('pharos-notes');
    }
}
