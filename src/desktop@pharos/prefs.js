import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences, gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

export default class PharOSPrefs extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const s = this.getSettings();
        window.set_title(_('Dock Settings'));
        window.set_default_size(560, 640);
        const page = new Adw.PreferencesPage({title: 'Dock', icon_name: 'view-app-grid-symbolic'});
        window.add(page);

        const slider = (title, key, lo, hi) => {
            const row = new Adw.ActionRow({title});
            const scale = new Gtk.Scale({
                adjustment: new Gtk.Adjustment({lower: lo, upper: hi, step_increment: 2, value: s.get_int(key)}),
                hexpand: true, width_request: 260, draw_value: false, valign: Gtk.Align.CENTER,
            });
            s.bind(key, scale.adjustment, 'value', Gio.SettingsBindFlags.DEFAULT);
            row.add_suffix(scale);
            return row;
        };
        const toggle = (title, key, subtitle = '') => {
            const row = new Adw.SwitchRow({title, subtitle});
            s.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
            return row;
        };

        const look = new Adw.PreferencesGroup({title: _('Size and Position')});
        look.add(slider(_('Size'), 'dock-size', 28, 112));
        const keys = ['left', 'bottom', 'right'];
        const where = new Adw.ComboRow({title: _('Position on screen'), model: Gtk.StringList.new([_('Left'), _('Bottom'), _('Right')])});
        where.selected = keys.indexOf(s.get_string('dock-position'));
        where.connect('notify::selected', () => s.set_string('dock-position', keys[where.selected]));
        s.connect('changed::dock-position', () => (where.selected = keys.indexOf(s.get_string('dock-position'))));
        look.add(where);
        page.add(look);

        const lens = new Adw.PreferencesGroup({title: _('Magnification')});
        lens.add(toggle(_('Magnify icons'), 'dock-magnify', _('While the pointer passes over them')));
        const amount = slider(_('Magnified size'), 'dock-magnify-size', 40, 160);
        s.bind('dock-magnify', amount, 'sensitive', Gio.SettingsBindFlags.GET);
        lens.add(amount);
        page.add(lens);

        const act = new Adw.PreferencesGroup({title: _('Behaviour')});
        act.add(toggle(_('Hide automatically'), 'dock-autohide', _('Appears when the pointer reaches the edge of the screen. When off, it stays until a window covers it.')));
        act.add(toggle(_('Bounce while opening'), 'dock-bounce'));
        act.add(toggle(_('Show a dot for open apps'), 'dock-dots'));
        page.add(act);

        const desk = new Adw.PreferencesGroup({title: _('Desktop')});
        desk.add(toggle(_('Show files on the desktop'), 'desktop-icons'));
        page.add(desk);

        const icons = new Adw.PreferencesGroup({title: _('Icons')});
        icons.add(toggle(_('Frame installed apps'), 'icon-plates', _('Icons of apps you add take the same shape as the others.')));
        page.add(icons);
    }
}
