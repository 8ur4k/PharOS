// Everything that can stand in the control centre. "Edit Controls" offers all of it by itself, so whatever PharOS can
// switch, set or tell and is worth having at hand belongs in this list.
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import Clutter from 'gi://Clutter';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as SystemActions from 'resource:///org/gnome/shell/misc/systemActions.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {showScreenRecordingUI, showScreenshotUI} from 'resource:///org/gnome/shell/ui/screenshot.js';
import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';

import {fanCard, hasFans} from './fans.js';
import {hasHeat, heatPage} from './heat.js';
import {CONNECT, listen, reachable} from './link.js';
import {wrap} from './livemenu.js';
import {hasLight} from './lux.js';
import {findApp} from './util.js';

const {CENTER} = Clutter.ActorAlign;
const {VERTICAL} = Clutter.Orientation;
const DPI = '/run/pharos-dpi.sock', OURS = 'org.gnome.shell.extensions.pharos';

const text = (words, style) => new St.Label({text: words, style_class: style, y_align: CENTER});

export const wrapped = (words, style) => wrap(text(words, style));

export function round(icon, name, action) {
    const button = new St.Button({style_class: 'pharos-round', accessible_name: name, can_focus: true, x_align: CENTER, y_align: CENTER, child: picture(icon)});
    button.connect('clicked', action);
    return button;
}

// icon: a name or a picture of ours
export const picture = icon => new St.Icon(typeof icon === 'string' ? {icon_name: icon} : {gicon: icon});

const first = part => part?.quickSettingsItems[0];

// Each has: group, name, icon (for the round sign), here: whether this computer has it, sizes: the first is the usual one.
// part: the item of the shell that shows and hides it, if there is one.
// Then either build(size), or what a switch needs:
//   press(), page (what opens behind the name), follow(actor, tell): calls tell({icon, on, state, able}) now and at each change;
//   state null: there is nothing to be on or off
// leave(action): closes the menu before the action; show(page): opens a page in the control centre
export function controls(quick, pages, leave, show) {
    const {_wirelessToggle: wifi, _wiredToggle: wired, _vpnToggle: vpn} = quick._network, blue = first(quick._bluetooth), power = first(quick._powerProfiles);
    const light = first(quick._brightness), keys = first(quick._backlight), battery = quick._system._systemItem.powerToggle, input = quick._volumeInput._input;
    const actions = SystemActions.getDefault(), ours = pages.icon;

    // a tile of the shell, which stays hidden and does the work
    const tile = (group, part, name, icon, sizes, {here = part?.visible, state, page, on = () => part.checked, press, sign = () => part.icon_name || icon} = {}) => ({
        group, name, icon, sizes, here, page, part,
        press: press ?? (() => part.toggle_mode ? (part.checked = !part.checked) : part.emit('clicked', 0)),
        follow(actor, tell) {
            const look = () => tell({icon: sign(), on: on(), state: state?.(), able: part.visible});
            part.connectObject('notify', look, actor);
            look();
        },
    });
    // a key of the settings; values: for off and on
    const key = (group, schema, id, name, icon, values = [false, true], here = true) => {
        const settings = new Gio.Settings({schema_id: schema}), on = () => settings.get_value(id).recursiveUnpack() === values[1];
        return {
            group, name, icon, sizes: 'sm', here,
            press: () => typeof values[0] === 'string' ? settings.set_string(id, values[+!on()]) : settings.set_boolean(id, values[+!on()]),
            follow(actor, tell) {
                const look = () => tell({on: on()});
                settings.connectObject(`changed::${id}`, look, actor);
                look();
            },
        };
    };
    // can: whether it is possible, where the shell learns that only later or it changes, and who tells
    const action = (group, name, icon, press, can = () => true, teller = null) => ({
        group, name, icon, sizes: 'sm', here: can(), press: () => leave(press),
        follow(actor, tell) {
            const look = () => tell({state: null, able: can()});
            teller?.connectObject('notify', look, actor);
            look();
        },
    });
    // nothing to switch, only a page
    const opens = (group, name, icon, sizes, page, here = true) => ({
        group, name, icon, sizes, here, page, press: () => show(page), follow: (_actor, tell) => tell({state: null, able: here}),
    });
    const level = (group, name, icon, [less, more], slider, part, end) => ({
        group, name, icon, sizes: 'lm', part, here: part.visible,
        build(size) {
            const card = levelCard(name, slider(), less, more);
            if (end && size === 'l')
                card.add_child(end());
            return card;
        },
    });

    const network = _('Network'), display = _('Display'), sound = _('Sound'), system = _('System'), access = _('Accessibility');
    const applications = 'org.gnome.desktop.a11y.applications';
    const automatic = key(display, OURS, 'auto-brightness', _('Automatic Brightness'), ours('automatic').gicon, undefined, hasLight());
    return {
        wifi: tile(network, wifi, _('Wi-Fi'), 'network-wireless-symbolic', 'ms', {state: () => wifi.subtitle, page: pages.network}),
        ethernet: tile(network, wired, _('Ethernet'), 'network-wired-symbolic', 'ms', {
            here: wired.visible || !wifi.visible, state: () => wired.checked ? _('Connected') : _('Not Connected'),
        }),
        bluetooth: tile(network, blue, _('Bluetooth'), 'bluetooth-active-symbolic', 'ms', {state: () => blue.subtitle, page: pages.bluetooth}),
        vpn: tile(network, vpn, _('VPN'), 'network-vpn-symbolic', 'ms', {state: () => vpn.subtitle}),
        airplane: tile(network, first(quick._rfkill), first(quick._rfkill).title, 'airplane-mode-symbolic', 'ms'),
        dpi: {group: network, name: _('DPI Bypass'), icon: 'security-high-symbolic', sizes: 'ms', here: reachable(DPI), page: dpiPage, ...serviceSwitch(DPI, 'enabled')},
        connect: {group: network, name: 'PharOS Connect', icon: 'computer-symbolic', sizes: 'ms', here: reachable(CONNECT), ...serviceSwitch(CONNECT, 'on')},

        brightness: level(display, _('Display'), 'display-brightness-symbolic', ['display-brightness-symbolic', 'display-brightness-symbolic'],
            () => linked(light.slider, _('Display')), light, automatic.here && (() => build(automatic, 's'))),
        automatic,
        keys: level(display, _('Keyboard Brightness'), 'keyboard-brightness-symbolic', ['keyboard-brightness-symbolic', 'keyboard-brightness-symbolic'],
            () => keyboard(keys), keys),
        dark: tile(display, first(quick._darkMode), first(quick._darkMode).title, 'dark-mode-symbolic', 'sm'),
        night: tile(display, first(quick._nightLight), first(quick._nightLight).title, 'night-light-symbolic', 'sm'),
        rotate: tile(display, first(quick._autoRotate), first(quick._autoRotate).title, 'object-rotate-right-symbolic', 'sm'),
        screenshot: action(display, _('Screenshot'), 'camera-photo-symbolic', showScreenshotUI),
        recording: action(display, _('Screen Recording'), 'camera-video-symbolic', showScreenRecordingUI,
            () => Main.screenshotUI._screencastSupported, Main.screenshotUI._castButton),
        replay: key(display, `${OURS}.replay`, 'enabled', 'Replay Buffer', 'pharos-replay-symbolic'),
        clip: action(display, _('Save Clip'), 'edit-cut-symbolic', pages.save),
        privacy: key(display, `${OURS}.privacy`, 'enabled', _('Screen Privacy'), 'view-conceal-symbolic'),

        sound: level(sound, _('Sound'), 'audio-volume-high-symbolic', ['audio-volume-low-symbolic', 'audio-volume-high-symbolic'], pages.volume, quick._volumeOutput,
            () => round('audio-speakers-symbolic', _('Output'), () => show(pages.sound))),
        media: {group: sound, name: _('Now Playing'), icon: 'media-playback-start-symbolic', sizes: 'q', here: true, build: () => playing(leave)},
        connectsound: {group: sound, name: _('Main Computer’s Sound'), icon: 'audio-speakers-symbolic', sizes: 'ms', here: reachable(CONNECT), ...serviceSwitch(CONNECT, 'follow')},
        connectmic: {group: sound, name: _('Share Microphone'), icon: 'microphone-sensitivity-high-symbolic', sizes: 'ms', here: reachable(CONNECT), ...serviceSwitch(CONNECT, 'microphone')},
        connectcamera: {group: sound, name: _('Share Camera'), icon: 'camera-web-symbolic', sizes: 'ms', here: reachable(CONNECT), ...serviceSwitch(CONNECT, 'camera')},
        microphone: {
            group: sound, name: _('Microphone'), icon: 'audio-input-microphone-symbolic', sizes: 'sm', here: !!input.stream,
            press: () => input.stream.change_is_muted(!input.stream.is_muted),
            follow(actor, tell) {
                let followed;
                const look = () => {
                    const {stream} = input, muted = !stream || stream.is_muted;
                    tell({icon: `microphone-sensitivity-${muted ? 'muted' : 'high'}-symbolic`, on: !muted, state: muted ? _('Muted') : _('On'), able: !!stream});
                };
                const change = () => {
                    followed?.disconnectObject(actor);
                    followed = input.stream;
                    followed?.connectObject('notify::is-muted', look, actor);
                    look();
                };
                input.connectObject('stream-updated', change, actor);
                change();
            },
        },
        mixer: opens(sound, _('Sound Mixer'), ours('mixer').gicon, 'sm', pages.mixer),

        dnd: tile(system, first(quick._doNotDisturb), _('Do Not Disturb'), 'weather-clear-night-symbolic', 'ms'),
        fans: {group: system, name: _('Fan Speed'), icon: ours('fan').gicon, sizes: 'l', here: hasFans(), build: () => fanCard(ours('fan'))},
        heat: opens(system, _('Temperatures'), 'temperature-symbolic', 'lms', heatPage, hasHeat()),
        battery: tile(system, battery, _('Battery'), 'battery-level-80-symbolic', 'ms', {
            state: () => battery.title, page: pages.battery, on: () => false, press: () => show(pages.battery),
        }),
        saver: tile(system, power, _('Low Power Mode'), 'power-profile-power-saver-symbolic', 'sm', {
            sign: () => 'power-profile-power-saver-symbolic', on: () => power._proxy.ActiveProfile === 'power-saver',
            press: () => (power._proxy.ActiveProfile = power._proxy.ActiveProfile === 'power-saver' ? 'balanced' : 'power-saver'),
        }),
        lock: action(system, _('Lock Screen'), 'system-lock-screen-symbolic', () => actions.activateLockScreen(), () => actions.canLockScreen, actions),
        sleep: action(system, _('Sleep'), 'weather-clear-night-symbolic', () => actions.activateSuspend(), () => actions.canSuspend, actions),
        dock: key(system, OURS, 'dock-autohide', _('Hide the Dock'), 'user-desktop-symbolic'),
        location: key(system, 'org.gnome.system.location', 'enabled', _('Location Services'), 'find-location-symbolic'),
        settings: action(system, _('System Settings'), 'org.gnome.Settings-symbolic', () => findApp('org.gnome.Settings.desktop').activate()),
        update: action(system, _('Software Update'), 'software-update-available-symbolic', () => findApp('org.pharos.Update.desktop').activate()),

        magnifier: key(access, applications, 'screen-magnifier-enabled', _('Magnifier'), 'zoom-in-symbolic'),
        reader: key(access, applications, 'screen-reader-enabled', _('Screen Reader'), 'orca-symbolic'),
        board: key(access, applications, 'screen-keyboard-enabled', _('On-Screen Keyboard'), 'input-keyboard-symbolic'),
        contrast: key(access, 'org.gnome.desktop.a11y.interface', 'high-contrast', _('Increase Contrast'), 'preferences-desktop-accessibility-symbolic'),
        motion: key(access, 'org.gnome.desktop.a11y.interface', 'reduced-motion', _('Reduce Motion'), 'media-playback-pause-symbolic', ['no-preference', 'reduce']),
    };
}

// the control for one entry above, as it looks in the control centre
export function build(control, size, show) {
    if (control.build)
        return control.build(size);
    const {name, icon, page, press, follow} = control;
    const sign = round(icon, name, press), look = ({icon: now, on = false, able = true}) => {
        if (now)
            sign.child.icon_name = now;
        sign.checked = on;
        sign.reactive = able;
    };
    if (size === 's') {
        follow(sign, look);
        return sign;
    }
    // the round sign that switches, and beside it the name and the state, which open the page behind it
    const pill = new St.BoxLayout({style_class: 'pharos-pill', x_expand: true, reactive: true, track_hover: true});
    const lines = new St.BoxLayout({orientation: VERTICAL, y_align: CENTER, x_expand: true}), below = text('', 'pharos-pill-state');
    lines.add_child(wrapped(name, 'pharos-pill-name'));
    lines.add_child(below);
    const label = new St.Button({child: lines, x_expand: true, y_expand: true, can_focus: !!page, accessible_name: name});
    label.connect('clicked', () => page ? show(page) : press());
    pill.add_child(sign);
    pill.add_child(label);
    follow(pill, now => {
        const {on = false, state, able = true} = now;
        look(now);
        label.reactive = able;
        below.visible = state !== null;
        below.text = (on || !able) && state || (on ? _('On') : _('Off'));
    });
    return pill;
}

// title above, slider between two signs below; the caller may add a button at the end
function levelCard(name, slider, less, more) {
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

function linked(other, accessible_name) {
    const slider = new Slider(0);
    slider.accessible_name = accessible_name;
    other.bind_property('value', slider, 'value', GObject.BindingFlags.SYNC_CREATE | GObject.BindingFlags.BIDIRECTIONAL);
    return slider;
}

function keyboard(tile) {
    const slider = new Slider(tile._proxy.Brightness / 100);
    slider.accessible_name = _('Keyboard Brightness');
    slider.connect('notify::value', () => (tile._proxy.Brightness = Math.round(slider.value * 100)));
    return slider;
}

function playing(leave) {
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
        lines.add_child(player ? text(player.trackTitle || player.source.title, 'pharos-pill-name') : wrapped(_('Not Playing'), 'pharos-pill-name'));
        if (player?.trackArtists.length)
            lines.add_child(text(player.trackArtists.join(', '), 'pharos-pill-state'));
        const open = new St.Button({child: lines, x_expand: true, reactive: !!player});
        open.connect('clicked', () => leave(() => player.raise()));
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

// DPI Bypass and PharOS Connect run as services of their own (system/dpi, system/connect); they are asked only while their
// control or their page can be seen. key: what tells whether it is on
function serviceSwitch(socket, key) {
    let say = null, on = false;
    return {
        press: () => say(`set ${key} ${+!on}`),
        follow(actor, tell) {
            say = listen(socket, actor, {
                [key](now) {
                    on = now === '1';
                    tell({on});
                },
            }, () => {}, 'listen');
            tell({able: false});     // until the first words have come
        },
    };
}

function dpiPage(menu) {
    const item = new PopupMenu.PopupSwitchMenuItem(_('DPI Bypass'), false);
    item.add_style_class_name('pharos-status-title');
    menu.addMenuItem(item);
    menu.note(_('Gets past blocks of internet providers without a VPN.'), true);
    menu.settings(_('Network Settings…'), 'network');
    const say = listen(DPI, item, {enabled: now => item.setToggleState(now === '1')});
    item.connect('toggled', (_i, on) => say(`set enabled ${+on}`));
}
