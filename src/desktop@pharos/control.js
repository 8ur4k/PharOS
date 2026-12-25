// The control centre: round signs and cards on a grid of four columns, as on a Mac. The shell's own tiles stay hidden
// behind it and do the work; what is shown here is written anew each time it opens.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {showScreenRecordingUI, showScreenshotUI} from 'resource:///org/gnome/shell/ui/screenshot.js';
import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';

import {fanCard, hasFans} from './fans.js';
import {LivePage} from './livemenu.js';

const COLUMNS = 4;
const {CENTER} = Clutter.ActorAlign;
const {VERTICAL} = Clutter.Orientation;

const first = part => part?.quickSettingsItems[0];
const text = (words, style) => new St.Label({text: words, style_class: style, y_align: CENTER});
const press = tile => tile.toggle_mode ? (tile.checked = !tile.checked) : tile.emit('clicked', 0);

function round(icon_name, name, action) {
    const button = new St.Button({icon_name, style_class: 'pharos-round', accessible_name: name, can_focus: true, x_align: CENTER, y_align: CENTER});
    button.connect('clicked', action);
    return button;
}

export class ControlCentre {
    // pages: what opens behind a name, as functions that fill a menu; "volume" and "fan" make a slider and a picture
    constructor(quick, pages) {
        this._quick = quick;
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
        this._grid?.destroy();
        this._page?.destroy();
        this._grid = this._page = null;
    }

    // while it is open, "tell" runs again whenever the tile changes
    _follow(actor, tile, tell) {
        const id = tile.connect('notify', tell);
        actor.connect('destroy', () => tile.disconnect(id));
        tell();
    }

    _fill() {
        this._clear();
        const {_quick: q} = this, {_wirelessToggle: wifi, _wiredToggle: wired, _vpnToggle: vpn} = q._network;
        const layout = new Clutter.GridLayout({column_homogeneous: true, column_spacing: 10, row_spacing: 10});
        this._grid = new St.Widget({style_class: 'pharos-control', layout_manager: layout});
        this._menu.box.add_child(this._grid);

        const pills = [], blue = first(q._bluetooth), plane = first(q._rfkill);
        if (wifi.visible)
            pills.push(this._pill(wifi, _('Wi-Fi'), () => wifi.subtitle, this._pages.network));
        if (wired.visible || !wifi.visible)
            pills.push(this._pill(wired, _('Ethernet'), () => wired.checked ? _('Connected') : _('Not Connected')));
        if (blue?.visible)
            pills.push(this._pill(blue, _('Bluetooth'), () => blue.subtitle, this._pages.bluetooth));
        if (vpn.visible)
            pills.push(this._pill(vpn, _('VPN'), () => vpn.subtitle));
        if (plane.visible)
            pills.push(this._pill(plane, plane.title));
        pills.push(this._pill(first(q._doNotDisturb), _('Do Not Disturb')));

        const signs = [first(q._darkMode), first(q._nightLight), first(q._autoRotate)].filter(tile => tile.visible).map(tile => this._sign(tile));
        const leave = action => () => {
            this._menu.close();
            action();
        };
        signs.push(round('camera-photo-symbolic', _('Screenshot'), leave(showScreenshotUI)));
        if (Main.screenshotUI._screencastSupported)
            signs.push(round('camera-video-symbolic', _('Screen Recording'), leave(showScreenRecordingUI)));

        layout.attach(this._playing(), 2, 0, 2, 2);
        pills.splice(0, 2).forEach((pill, n) => layout.attach(pill, 0, n, 2, 1));
        let row = this._rest(layout, pills, signs);

        const light = first(q._brightness), keys = first(q._backlight);
        if (light.visible)
            layout.attach(this._card(_('Display'), this._linked(light.slider, _('Display')), 'display-brightness-symbolic', 'display-brightness-symbolic'), 0, row++, COLUMNS, 1);
        if (keys.visible)
            layout.attach(this._card(_('Keyboard Brightness'), this._keyboard(keys), 'keyboard-brightness-symbolic', 'keyboard-brightness-symbolic'), 0, row++, COLUMNS, 1);
        const sound = this._card(_('Sound'), this._pages.volume(), 'audio-volume-low-symbolic', 'audio-volume-high-symbolic');
        sound.add_child(round('audio-speakers-symbolic', _('Output'), () => this._show(this._pages.sound)));
        layout.attach(sound, 0, row++, COLUMNS, 1);
        if (hasFans())
            layout.attach(fanCard(this._pages.fan()), 0, row, COLUMNS, 1);
    }

    // below the first two rows: a wide one beside two round ones, sides changing; if that does not come out even,
    // the round ones share a row and the last wide one takes what is left of its own
    _rest(layout, pills, signs) {
        let row = 2, column = 0;
        const put = (part, width) => {
            layout.attach(part, column, row, width, 1);
            column = (column + width) % COLUMNS;
            row += !column;
        };
        if ((pills.length * 2 + signs.length) % COLUMNS || !pills.length) {
            const line = new St.Widget({layout_manager: new Clutter.BoxLayout({homogeneous: true}), x_expand: true});
            signs.splice(0).forEach(sign => {
                sign.x_expand = true;
                line.add_child(sign);
            });
            put(line, COLUMNS);
            pills.forEach((pill, n) => put(pill, n === pills.length - 1 && !column ? COLUMNS : 2));
            return row;
        }
        pills.forEach((pill, n) => {
            const pair = signs.splice(0, 2);
            for (const part of n % 2 ? [...pair, pill] : [pill, ...pair])
                put(part, part === pill ? 2 : 1);
        });
        signs.forEach(sign => put(sign, 1));
        return row;
    }

    // a round sign that switches, and beside it the name and the state, which open the page behind it
    _pill(tile, name, state = () => null, page = null) {
        const pill = new St.BoxLayout({style_class: 'pharos-pill', x_expand: true, reactive: true, track_hover: true});
        const sign = round('', name, () => press(tile)), lines = new St.BoxLayout({orientation: VERTICAL, y_align: CENTER, x_expand: true});
        const title = text(name, 'pharos-pill-name'), below = text('', 'pharos-pill-state');
        title.clutter_text.set({line_wrap: true, line_wrap_mode: Pango.WrapMode.WORD_CHAR, ellipsize: Pango.EllipsizeMode.NONE});
        lines.add_child(title);
        lines.add_child(below);
        const label = new St.Button({child: lines, x_expand: true, y_expand: true, can_focus: !!page, accessible_name: name});
        label.connect('clicked', () => page ? this._show(page) : press(tile));
        pill.add_child(sign);
        pill.add_child(label);
        this._follow(pill, tile, () => {
            sign.icon_name = tile.icon_name;
            sign.checked = tile.checked;
            sign.reactive = label.reactive = tile.visible;
            below.text = (tile.checked && state()) || (tile.checked ? _('On') : tile.visible ? _('Off') : state() ?? _('Off'));
        });
        return pill;
    }

    _sign(tile) {
        const sign = round('', tile.title, () => press(tile));
        this._follow(sign, tile, () => {
            sign.icon_name = tile.icon_name;
            sign.checked = tile.checked;
        });
        return sign;
    }

    _playing() {
        const card = new St.BoxLayout({style_class: 'pharos-card pharos-playing', orientation: VERTICAL, x_expand: true, y_expand: true});
        const source = Main.panel.statusArea.dateMenu._messageList._messageView._mediaSource;
        const show = () => {
            card.destroy_all_children();
            const {players} = source, player = players.find(p => p.status === 'Playing') ?? players[0];
            const top = new St.BoxLayout({style_class: 'pharos-playing-top', y_expand: true});
            const cover = player?.trackCoverUrl;
            top.add_child(new St.Icon({
                style_class: `pharos-cover ${cover ? '' : 'pharos-no-cover'}`, y_align: CENTER,
                ...cover ? {gicon: new Gio.FileIcon({file: Gio.File.new_for_uri(cover)})} : {icon_name: 'audio-x-generic-symbolic'},
            }));
            const lines = new St.BoxLayout({orientation: VERTICAL, y_align: CENTER, x_expand: true});
            lines.add_child(text(player?.trackTitle || player?.source.title || _('Not Playing'), 'pharos-pill-name'));
            if (player?.trackArtists.length)
                lines.add_child(text(player.trackArtists.join(', '), 'pharos-pill-state'));
            const open = new St.Button({child: lines, x_expand: true, reactive: !!player});
            open.connect('clicked', () => {
                this._menu.close();
                player.raise();
            });
            top.add_child(open);
            card.add_child(top);
            const keys = new St.BoxLayout({style_class: 'pharos-playing-keys', x_align: CENTER});
            for (const [icon_name, name, able, action] of [
                ['media-skip-backward-symbolic', _('Previous'), player?.canGoPrevious, () => player.previous()],
                [`media-playback-${player?.status === 'Playing' ? 'pause' : 'start'}-symbolic`, _('Play or Pause'), !!player, () => player.playPause()],
                ['media-skip-forward-symbolic', _('Next'), player?.canGoNext, () => player.next()],
            ]) {
                const key = new St.Button({icon_name, accessible_name: name, reactive: !!able, can_focus: !!able, style_class: 'pharos-playing-key'});
                key.connect('clicked', action);
                keys.add_child(key);
            }
            card.add_child(keys);
        };
        let followed = [];
        const free = () => followed.forEach(player => player.disconnectObject(card));
        const follow = () => {
            free();
            followed = source.players;
            followed.forEach(player => player.connectObject('changed', show, card));
            show();
        };
        source.connectObject('player-added', follow, 'player-removed', follow, card);
        follow();
        return card;
    }

    // title above, slider between two signs below; the caller may add a button at the end
    _card(name, slider, less, more) {
        const card = new St.BoxLayout({style_class: 'pharos-card pharos-level', x_expand: true}), box = new St.BoxLayout({orientation: VERTICAL, x_expand: true, y_align: CENTER});
        const line = new St.BoxLayout({style_class: 'pharos-level-line'}), sign = icon_name => new St.Icon({icon_name, style_class: 'popup-menu-icon', y_align: CENTER});
        slider.x_expand = true;
        line.add_child(sign(less));
        line.add_child(slider);
        line.add_child(sign(more));
        box.add_child(text(name, 'pharos-pill-name'));
        box.add_child(line);
        card.add_child(box);
        return card;
    }

    _linked(other, accessible_name) {
        const slider = new Slider(0);
        slider.accessible_name = accessible_name;
        other.bind_property('value', slider, 'value', GObject.BindingFlags.SYNC_CREATE | GObject.BindingFlags.BIDIRECTIONAL);
        return slider;
    }

    _keyboard(tile) {
        const slider = new Slider(tile._proxy.Brightness / 100);
        slider.accessible_name = _('Keyboard Brightness');
        slider.connect('notify::value', () => (tile._proxy.Brightness = Math.round(slider.value * 100)));
        return slider;
    }

    // a page in place of the grid, with an arrow that leads back
    _show(fill) {
        const page = this._page = new LivePage();
        page.actor.add_style_class_name('pharos-control-page');
        page.actor.width = this._grid.width;
        fill(page);
        const back = new St.Button({icon_name: 'go-previous-symbolic', style_class: 'pharos-back', accessible_name: _('Back'), can_focus: true, y_align: CENTER});
        back.connect('clicked', () => this._fill());
        page.firstMenuItem.setOrnament(PopupMenu.Ornament.HIDDEN);
        page.firstMenuItem.insert_child_at_index(back, 0);
        this._grid.destroy();
        this._grid = null;
        this._menu.addMenuItem(page);
        back.grab_key_focus();
    }

    destroy() {
        this._menu.disconnect(this._closed);
        delete this._menu.open;
        this._clear();
        this._stock.forEach(part => part.show());
    }
}
