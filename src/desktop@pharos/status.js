// The right end of the menu bar: network, sound and battery each have their own sign and
// their own small menu, and the control centre keeps only what belongs there.
import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';

import {run} from './util.js';

// signs that only tell what an app is doing right now stay beside the control centre
const STAY = ['_remoteAccess', '_camera', '_volumeInput', '_location', '_doNotDisturb'];
// tiles that have their place in Settings
const LEAVE = ['_system', '_powerProfiles', '_nightLight', '_darkMode', '_rfkill', '_backgroundApps'];
const MOST = 12;     // networks in the menu

const settings = (menu, text, ...panel) => {
    menu.rule();
    menu.item(text, null, () => run('gnome-control-center', ...panel));
};

function heading(menu, text, end = null) {
    const item = new PopupMenu.PopupBaseMenuItem({activate: false, hover: false, can_focus: false, style_class: 'pharos-status-title'});
    item.add_child(new St.Label({text, x_expand: true, y_align: Clutter.ActorAlign.CENTER}));
    if (end)
        item.add_child(end);
    menu.addMenuItem(item);
}

function note(menu, text) {
    menu.addMenuItem(new PopupMenu.PopupMenuItem(text, {reactive: false, style_class: 'pharos-status-note'}));
}

export class Status {
    // button(name, child, fill): makes a button of the menu bar
    constructor(glyph, button) {
        const quick = this._quick = Main.panel.statusArea.quickSettings;
        this._glyph = glyph;
        this._moved = [];            // signs taken out of the control centre's button
        this._tiles = new Map();     // tile -> whether the shell wants it to be seen
        this.buttons = {
            battery: button(_('Battery'), new St.Bin(), m => this._battery(m)),
            network: button(_('Network'), new St.Bin(), m => this._network(m)),
            sound: button(_('Sound'), new St.Bin(), m => this._sound(m)),
        };
        for (const b of Object.values(this.buttons))
            b.container.visible = false;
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
        // GNOME's word for the cable is too long for the tile in some languages; a Mac says Ethernet in all of them
        const wired = quick._network._wiredToggle;
        this._cable = {tile: wired, label: this._label(wired)};
        const name = () => {
            const {label} = this._cable;
            if (label && label.text !== _('Ethernet'))
                label.text = _('Ethernet');
        };
        this._cable.label?.connectObject('notify::text', name, this);
        name();
        // GNOME has no word for this one in some languages
        this._quiet = quick._doNotDisturb?.quickSettingsItems[0] ?? null;
        this._quietName = this._quiet?.title;
        if (this._quiet)
            this._quiet.title = _('Do Not Disturb');
        // a name that is too long for its tile goes on in a second line, as on the Mac
        this._names = quick.menu._grid.get_children().map(tile => tile._title ?? this._label(tile)).filter(label => label);
        for (const {clutter_text: text} of this._names)
            text.set({line_wrap: true, line_wrap_mode: Pango.WrapMode.WORD_CHAR, ellipsize: Pango.EllipsizeMode.NONE});
        for (const key of LEAVE) {
            for (const tile of quick[key]?.quickSettingsItems ?? []) {
                this._tiles.set(tile, tile.visible);
                tile.hide();
                tile.connectObject('notify::visible', () => {
                    if (tile.visible) {
                        this._tiles.set(tile, true);
                        tile.hide();
                    }
                }, this);
            }
        }
    }

    _label(tile) {
        return tile?._box?.get_first_child()?._title ?? null;
    }

    _battery(menu) {
        heading(menu, _('Battery'), new St.Label({text: this._toggle.title ?? '', style_class: 'pharos-status-value'}));
        settings(menu, _('Battery Settings…'), 'power');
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
                    note(menu, _('No Networks Found'));
                wifi._scanDevices().catch(logError);
            }
            settings(menu, _('Wi-Fi Settings…'), 'wifi');
            return;
        }
        heading(menu, _('Network'));
        for (const [toggle, name] of [[wired, _('Ethernet')], [vpn, _('VPN')]]) {
            if (!toggle.visible)
                continue;
            const item = new PopupMenu.PopupSwitchMenuItem(name, toggle.checked);
            item.connect('toggled', () => toggle.activate());
            menu.addMenuItem(item);
        }
        settings(menu, _('Network Settings…'), 'network');
    }

    _sound(menu) {
        const out = this._quick._volumeOutput._output;
        heading(menu, _('Sound'));
        const row = new PopupMenu.PopupBaseMenuItem({activate: false, hover: false, style_class: 'pharos-status-slider'});
        const slider = new Slider(0);
        slider.accessible_name = _('Sound');
        slider.maximum_value = out.slider.maximum_value;
        out.slider.bind_property('value', slider, 'value', GObject.BindingFlags.SYNC_CREATE | GObject.BindingFlags.BIDIRECTIONAL);
        // the short sound comes once, when the handle is let go
        slider.connect('drag-begin', () => (out._inDrag = true));
        slider.connect('drag-end', () => {
            out._inDrag = false;
            out._notifyVolumeChange();
        });
        const sign = name => new St.Icon({icon_name: name, style_class: 'popup-menu-icon'});
        row.add_child(sign('audio-volume-low-symbolic'));
        row.add_child(slider);
        row.add_child(sign('audio-volume-high-symbolic'));
        menu.addMenuItem(row);
        if (out._deviceItems.size) {
            menu.rule();
            heading(menu, _('Output'));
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
        settings(menu, _('Sound Settings…'), 'sound');
    }

    destroy() {
        const {_quick: quick} = this, box = quick._indicators;
        box.disconnectObject(this);
        if (this._later)
            this._laters.remove(this._later);
        this._toggle?.disconnectObject(this);
        for (const [tile, seen] of this._tiles) {
            tile.disconnectObject(this);
            tile.visible = seen;
        }
        if (this._quiet)
            this._quiet.title = this._quietName;
        for (const {clutter_text: text} of this._names ?? [])
            text.set({line_wrap: false, ellipsize: Pango.EllipsizeMode.END});
        if (this._cable?.label) {
            this._cable.label.disconnectObject(this);
            this._cable.label.text = this._cable.tile.title ?? '';
        }
        for (const part of this._moved) {
            part.disconnectObject(this);
            part.get_parent()?.remove_child(part);
            box.add_child(part);
        }
        this._shelf?.destroy();
        this._glyph.destroy();
    }
}
