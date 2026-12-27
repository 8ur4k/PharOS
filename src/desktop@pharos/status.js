// The right end of the menu bar: the controls that stand there each have their own sign and their own small menu, or are
// switched by a press. The setting "bar" tells which, by the names of controls.js, and "Edit Controls" (control.js) moves them.
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';

import {ControlCentre} from './control.js';
import {controls, picture} from './controls.js';
import {LivePage} from './livemenu.js';
import {Mixer} from './mixer.js';

// signs that only tell what an app is doing right now stay beside the control centre
const STAY = ['_remoteAccess', '_camera', '_volumeInput', '_location', '_doNotDisturb'];
// those the shell draws a sign of its own for, which also tells how strong, loud or full
const DRAWN = {battery: '_system', network: '_network', sound: '_volumeOutput'};
const MOST = 12;     // networks in the menu

export class Status {
    // icon(name): a picture of ours; button(name, child, fill, press): makes a button of the menu bar
    // save: keeps the last minutes of the screen (replay.js); sharing: who sees the screen
    constructor(icon, button, settings, save, sharing) {
        const quick = this._quick = Main.panel.statusArea.quickSettings;
        const glyph = this._glyph = icon('control-center');
        this._icon = icon;
        this._button = button;
        this._save = save;
        this._sharing = sharing;
        this._settings = settings;
        this._moved = [];            // signs taken out of the control centre's button
        this._bar = new Map();       // the buttons that stand in the bar, by the names of their controls
        // the language of the keyboard in capitals and a frame, as on a Mac
        this._keys = Main.panel.statusArea.keyboard;
        this._keys._container.add_style_class_name('pharos-keys');
        this._keys._container.connectObject('child-added', (_b, label) => {
            const raise = () => (label.text = label.text.toUpperCase());
            label.connect('notify::text', raise);
            raise();
        }, this);
        this._keys._keymapChanged();
        quick._indicators.add_child(glyph);
        // the shell makes these parts a little after the start, all of them in one go
        quick._indicators.connectObject('child-added', (_b, child) => child !== glyph && this._soon(), this);
        this._soon();
    }

    _soon() {
        const {_quick: quick} = this;
        quick._indicators.set_child_above_sibling(this._glyph, null);
        if (this._ready || !quick._system)
            return;
        this._ready = true;
        this._laters = global.compositor.get_laters();
        this._later = this._laters.add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._later = 0;
            this._take();
            return false;
        });
    }

    _take() {
        const {_quick: quick} = this, box = quick._indicators, stay = new Set([this._glyph, ...STAY.map(k => quick[k])]);
        this._shelf = new St.Widget({visible: false});
        box.add_child(this._shelf);
        stay.add(this._shelf);
        for (const part of box.get_children()) {
            if (stay.has(part) || !Object.keys(quick).some(k => quick[k] === part))
                continue;
            this._moved.push(part);
            box.remove_child(part);
            this._shelf.add_child(part);
        }
        this._sharing.show(quick);
        this._toggle = quick._system._systemItem.powerToggle;
        const pages = {
            network: m => this._network(m), bluetooth: m => this._bluetooth(m), sound: m => this._sound(m), volume: () => this._volume(),
            battery: m => this._battery(m), mixer: m => new Mixer().fill(m), icon: this._icon, save: this._save, sharing: this._sharing,
        };
        this._all = controls(quick, pages, action => {
            Main.panel.menuManager.activeMenu?.close();
            action();
        });
        Object.assign(this._all, {network: {name: _('Network'), page: pages.network}, sound: {name: _('Sound'), page: pages.sound}});
        this.lay(this._settings.get_string('bar').split(' '));
        this._control = new ControlCentre(quick, this._settings, pages, this);
    }

    // ---- what stands in the bar
    // ids: from where reading starts
    lay(ids) {
        for (const id of [...this._bar.keys()].filter(old => !ids.includes(old)))
            this._remove(id);
        const {statusArea, _rightBox: box} = Main.panel;
        for (const id of ids.filter(name => this._all[name])) {
            if (!this._bar.has(id))
                this._add(id);
            box.set_child_below_sibling(this._bar.get(id).container, statusArea.pharosSearch.container);
        }
    }

    // the buttons that can be seen: [name, button]
    get seen() {
        return Main.panel._rightBox.get_children().flatMap(container => [...this._bar].filter(([, button]) => button.container === container && container.visible));
    }

    _add(id) {
        const {name, icon, page, press, follow, part, build, here} = this._all[id], drawn = this._quick[DRAWN[id]];
        const sign = drawn ? new St.Bin() : picture(icon);
        const button = this._button(name, sign, page ?? (build && (menu => card(menu, build))), press);
        this._bar.set(id, button);
        Main.panel.addToStatusArea(`pharos-${id}`, button, 0, 'right');
        const seen = visible => (button.container.visible = visible);
        if (drawn) {
            this._shelf.remove_child(drawn);
            sign.set_child(drawn);
        } else {
            sign.style_class = 'system-status-icon';
        }
        if (drawn || build) {
            // the battery's sign is there without one, its tile is not
            const teller = id === 'battery' ? this._toggle : drawn ?? part;
            teller?.connectObject('notify::visible', () => seen(teller.visible), button);
            seen(teller?.visible ?? here);
            return;
        }
        follow(button, ({icon: now, on = false, state, able = true}) => {
            if (now)
                sign.icon_name = now;
            sign.opacity = on || state === null ? 255 : 130;
            seen(able);
        });
    }

    _remove(id) {
        const button = this._bar.get(id), drawn = this._quick[DRAWN[id]];
        if (drawn) {
            button.get_first_child().set_child(null);
            this._shelf.add_child(drawn);
        }
        this._bar.delete(id);
        button.destroy();
    }

    // ---- the menus
    _battery(menu) {
        menu.heading(_('Battery'), new St.Label({text: this._toggle.title ?? '', style_class: 'pharos-status-value'}));
        menu.settings(_('Battery Settings…'), 'power');
    }

    _network(menu) {
        const {_wirelessToggle: wifi, _wiredToggle: wired, _vpnToggle: vpn} = this._quick._network, client = wifi._client;
        if (wifi._items.size && client) {
            const on = client.wireless_enabled, sign = new PopupMenu.PopupSwitchMenuItem(_('Wi-Fi'), on);
            sign.add_style_class_name('pharos-status-title');
            sign.connect('toggled', () => wifi._toggleWirelessEnabled().catch(logError));
            menu.addMenuItem(sign);
            if (on) {
                menu.rule();
                this._near(menu, wifi._items);
            }
            menu.settings(_('Wi-Fi Settings…'), 'wifi');
            return;
        }
        menu.heading(_('Network'));
        for (const [toggle, name] of [[wired, _('Ethernet')], [vpn, _('VPN')]]) {
            if (!toggle.visible)
                continue;
            const item = new PopupMenu.PopupSwitchMenuItem(name, toggle.checked);
            item.connect('toggled', () => toggle.activate());
            menu.addMenuItem(item);
        }
        menu.settings(_('Network Settings…'), 'network');
    }

    // The networks around. A scan takes the radio off its channel for some seconds and holds up all that goes over it, above
    // all the mouse of a linked computer. So while there is a connection it takes a press on "Other Networks".
    _near(menu, items) {
        const list = new LivePage(), devices = [...items.keys()];
        const write = all => {
            list.removeAll();
            const near = [...items.values()].flatMap(d => [...d._itemSorter]).map(i => i.network)
                .filter(n => n.hasAccessPoints() && (all || n.is_active || n.hasConnections()));
            near.sort((a, b) => b.is_active - a.is_active);
            for (const net of near.slice(0, MOST)) {
                const item = new PopupMenu.PopupImageMenuItem(net.name, net.icon_name);
                item.label.x_expand = true;
                item.label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
                if (net.secure)
                    item.add_child(new St.Icon({icon_name: 'network-wireless-encrypted-symbolic', style_class: 'popup-menu-icon'}));
                item.setOrnament(net.is_active ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE);
                item.connect('activate', () => !net.is_active && net.activate());
                list.addMenuItem(item);
            }
            if (all && !near.length)
                list.note(_('No Networks Found'));
        };
        const scan = () => {
            write(true);
            for (const device of devices) {
                device.connectObject('notify::last-scan', () => write(true), list.actor);
                device.request_scan_async(null).catch(logError);
            }
        };
        menu.addMenuItem(list);
        if (!devices.some(d => d.active_access_point)) {
            scan();
            return;
        }
        write(false);
        const more = new PopupMenu.PopupMenuItem(_('Other Networks'));
        more.label.x_expand = true;
        more.add_child(PopupMenu.arrowIcon(St.Side.BOTTOM));
        more.setOrnament(PopupMenu.Ornament.HIDDEN);
        // the menu stays open
        more.activate = () => {
            scan();
            list.actor.navigate_focus(null, St.DirectionType.TAB_FORWARD, false);
            more.hide();
        };
        menu.addMenuItem(more);
    }

    _bluetooth(menu) {
        const tile = this._quick._bluetooth.quickSettingsItems[0], client = tile._client, on = client.active;
        const sign = new PopupMenu.PopupSwitchMenuItem(_('Bluetooth'), on);
        sign.add_style_class_name('pharos-status-title');
        sign.connect('toggled', () => client.toggleActive());
        menu.addMenuItem(sign);
        if (on) {
            menu.rule();
            const devices = tile._getSortedDevices();
            for (const device of devices) {
                const item = new PopupMenu.PopupImageMenuItem(device.alias, device.icon);
                item.label.x_expand = true;
                item.label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
                item.setOrnament(device.connected ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE);
                item.connect('activate', () => client.toggleDevice(device));
                menu.addMenuItem(item);
            }
            if (!devices.length)
                menu.note(_('No Devices'));
        }
        menu.settings(_('Bluetooth Settings…'), 'bluetooth');
    }

    // a slider that moves with the volume of the computer
    _volume() {
        const out = this._quick._volumeOutput._output, slider = new Slider(0);
        slider.accessible_name = _('Sound');
        slider.maximum_value = out.slider.maximum_value;
        out.slider.bind_property('value', slider, 'value', GObject.BindingFlags.SYNC_CREATE | GObject.BindingFlags.BIDIRECTIONAL);
        // the short sound comes once, when the handle is let go
        slider.connect('drag-begin', () => (out._inDrag = true));
        slider.connect('drag-end', () => {
            out._inDrag = false;
            out._notifyVolumeChange();
        });
        return slider;
    }

    _sound(menu) {
        const out = this._quick._volumeOutput._output;
        menu.heading(_('Sound'));
        const row = new PopupMenu.PopupBaseMenuItem({activate: false, hover: false, style_class: 'pharos-status-slider'});
        const sign = name => new St.Icon({icon_name: name, style_class: 'popup-menu-icon'});
        row.add_child(sign('audio-volume-low-symbolic'));
        row.add_child(this._volume());
        row.add_child(sign('audio-volume-high-symbolic'));
        menu.addMenuItem(row);
        if (out._deviceItems.size) {
            menu.rule();
            menu.heading(_('Output'));
            for (const [id, old] of out._deviceItems) {
                const item = new PopupMenu.PopupMenuItem(old.label.text);
                item.label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
                item.setOrnament(old._ornament === PopupMenu.Ornament.CHECK ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE);
                item.connect('activate', () => {
                    const device = out._lookupDevice(id);
                    if (device)
                        out._activateDevice(device);
                });
                menu.addMenuItem(item);
            }
        }
        menu.settings(_('Sound Settings…'), 'sound');
    }

    destroy() {
        const {_quick: quick} = this, box = quick._indicators;
        box.disconnectObject(this);
        if (this._later)
            this._laters.remove(this._later);
        this._control?.destroy();
        [...this._bar.keys()].forEach(id => this._remove(id));
        this._keys._container.disconnectObject(this);
        this._keys._container.remove_style_class_name('pharos-keys');
        this._keys._keymapChanged();
        for (const part of this._moved) {
            part.get_parent().remove_child(part);
            box.add_child(part);
        }
        this._shelf?.destroy();
        this._glyph.destroy();
    }
}

// a control that is more than a switch, in a menu of its own
function card(menu, build) {
    const item = new PopupMenu.PopupBaseMenuItem({activate: false, hover: false, can_focus: false, style_class: 'pharos-bar-card'});
    item.add_child(build('l'));
    menu.addMenuItem(item);
}
