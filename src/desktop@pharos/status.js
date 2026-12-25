// The right end of the menu bar: network, sound, the mixer, battery and the language of the keyboard each have
// their own sign and their own small menu; the control centre (control.js) has the rest.
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';

import {ControlCentre} from './control.js';
import {Mixer} from './mixer.js';

// signs that only tell what an app is doing right now stay beside the control centre
const STAY = ['_remoteAccess', '_camera', '_volumeInput', '_location', '_doNotDisturb'];
const MOST = 12;     // networks in the menu

export class Status {
    // icon(name): a picture of ours; button(name, child, fill): makes a button of the menu bar
    constructor(icon, button, settings) {
        const quick = this._quick = Main.panel.statusArea.quickSettings;
        const glyph = this._glyph = icon('control-center'), mixer = new Mixer();
        this._icon = icon;
        this._settings = settings;
        this._moved = [];            // signs taken out of the control centre's button
        this.buttons = {
            battery: button(_('Battery'), new St.Bin(), m => this._battery(m)),
            network: button(_('Network'), new St.Bin(), m => this._network(m)),
            sound: button(_('Sound'), new St.Bin(), m => this._sound(m)),
        };
        for (const b of Object.values(this.buttons))
            b.container.visible = false;
        this.buttons.mixer = button(_('Sound Mixer'), icon('mixer'), m => mixer.fill(m));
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
        const home = new Map([[quick._system, 'battery'], [quick._network, 'network'], [quick._volumeOutput, 'sound']]);
        for (const part of box.get_children()) {
            if (stay.has(part) || !Object.keys(quick).some(k => quick[k] === part))
                continue;
            this._moved.push(part);
            box.remove_child(part);
            const button = this.buttons[home.get(part)];
            if (!button) {
                this._shelf.add_child(part);
                continue;
            }
            button.get_first_child().set_child(part);
            const see = () => (button.container.visible = part !== quick._system ? part.visible : this._toggle.visible);
            if (part === quick._system) {
                this._toggle = part._systemItem.powerToggle;
                this._toggle.connectObject('notify::visible', see, this);
            } else {
                part.connectObject('notify::visible', see, this);
            }
            see();
        }
        const mixer = new Mixer();
        this._control = new ControlCentre(quick, this._settings, {
            network: m => this._network(m), bluetooth: m => this._bluetooth(m), sound: m => this._sound(m), volume: () => this._volume(),
            battery: m => this._battery(m), mixer: m => mixer.fill(m), icon: this._icon,
        });
    }

    _battery(menu) {
        menu.heading(_('Battery'), new St.Label({text: this._toggle.title ?? '', style_class: 'pharos-status-value'}));
        menu.settings(_('Battery Settings…'), 'power');
    }

    _network(menu) {
        const {_wirelessToggle: wifi, _wiredToggle: wired, _vpnToggle: vpn} = this._quick._network, client = wifi._client;
        const devices = [...wifi._items.values()];
        if (devices.length && client) {
            const on = client.wireless_enabled, sign = new PopupMenu.PopupSwitchMenuItem(_('Wi-Fi'), on);
            sign.add_style_class_name('pharos-status-title');
            sign.connect('toggled', () => wifi._toggleWirelessEnabled().catch(logError));
            menu.addMenuItem(sign);
            if (on) {
                menu.rule();
                const near = devices.flatMap(d => [...d._itemSorter]).map(i => i.network).filter(n => n.hasAccessPoints());
                near.sort((a, b) => b.is_active - a.is_active);
                for (const net of near.slice(0, MOST)) {
                    const item = new PopupMenu.PopupImageMenuItem(net.name, net.icon_name);
                    item.label.x_expand = true;
                    item.label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
                    if (net.secure)
                        item.add_child(new St.Icon({icon_name: 'network-wireless-encrypted-symbolic', style_class: 'popup-menu-icon'}));
                    item.setOrnament(net.is_active ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE);
                    item.connect('activate', () => !net.is_active && net.activate());
                    menu.addMenuItem(item);
                }
                if (!near.length)
                    menu.note(_('No Networks Found'));
                wifi._scanDevices().catch(logError);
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
        this._toggle?.disconnectObject(this);
        this._control?.destroy();
        this._keys._container.disconnectObject(this);
        this._keys._container.remove_style_class_name('pharos-keys');
        this._keys._keymapChanged();
        for (const part of this._moved) {
            part.disconnectObject(this);
            part.get_parent()?.remove_child(part);
            box.add_child(part);
        }
        this._shelf?.destroy();
        this._glyph.destroy();
    }
}
