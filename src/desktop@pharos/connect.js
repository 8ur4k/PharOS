// PharOS Connect on the desktop: the edges of the screen that lead to the computer beside this one, the light that shows
// how hard somebody pushes, our mouse and keyboard while they are over there, the clipboard, the files in the hand, the
// sign in the menu bar and the question of a computer that wants to connect. It also starts the program that lends
// loudspeakers, microphone and camera to linked computers and brings theirs here; the service ends it. The line to the others,
// and their pointer
// and keys here, belong to the service in system/connect; without it, or while it is off, nothing of this is there.
import Clutter from 'gi://Clutter';
import Cairo from 'gi://cairo';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {getMixerControl} from 'resource:///org/gnome/shell/ui/status/volume.js';

import {Flyout} from './flyout.js';
import {CONNECT, listen, whileConnecting} from './link.js';
import {BarButton} from './menubar.js';
import {Notice} from './notice.js';
import {EASE, Signals, run, typeKeys} from './util.js';
import {FILES as MANAGER} from './windows.js';

const {CENTER} = Clutter.ActorAlign;
const {SELECTION_CLIPBOARD: CLIPBOARD, SELECTION_DND: DRAG} = Meta.SelectionType;
const PROGRAM = '/usr/local/libexec/pharos/pharos-connect';
const LIBRARY = '/usr/local/libexec/pharos/connect';      // system/connect/shell.c
const STAGING = GLib.build_filenamev([GLib.get_user_cache_dir(), 'pharos', 'connect']);
const PATIENCE = 10000;     // ms before a program that has ended is started again
const TOUCH = 60;           // of 1000: below this it is a touch, not a push
const REST = 180;           // ms without a push until the light sinks away
const [DEPTH, LENGTH] = [44, 420];      // of the light
const PICTURE = 64;         // the files in the hand
const [REACH, STAY] = [76, 8000];       // of the lines that show where two screens meet, and how long they are seen (ms)
// what is copied, by the names of the files it travels in
const FORMS = {
    'text.txt': ['text/plain;charset=utf-8', 'UTF8_STRING', 'text/plain'], 'text.html': ['text/html'], 'text.rtf': ['text/rtf', 'application/rtf'], 'image.png': ['image/png'],
};
const FILES = 'x-special/gnome-copied-files', URIS = 'text/uri-list', SECRET = 'x-kde-passwordManagerHint';
// a button of ours > its number on the line
const BUTTONS = {[Clutter.BUTTON_PRIMARY]: 0, [Clutter.BUTTON_SECONDARY]: 1, [Clutter.BUTTON_MIDDLE]: 2, 8: 3, 9: 4};

Gio._promisify(Meta.Selection.prototype, 'transfer_async', 'transfer_finish');
Gio._promisify(Gio.Subprocess.prototype, 'wait_check_async');
Gio._promisify(Gio.File.prototype, 'query_info_async');

const holds = () => global.get_pointer()[2] & Clutter.ModifierType.BUTTON1_MASK;
const warp = (x, y) => global.stage.context.get_backend().get_default_seat().warp_pointer(Math.round(x), Math.round(y));
const upright = side => side === 'left' || side === 'right';
const size = () => [global.stage.width, global.stage.height];
// whether this computer's own mouse moved last, not that of another one
const ours = () => global.backend.get_last_input_device()?.name !== 'PharOS Connect pointer';
const encode = words => new TextEncoder().encode(words);
const path = (...parts) => GLib.build_filenamev(parts);

const decode = bytes => new TextDecoder().decode(bytes.get_data() ?? new Uint8Array());
const folderOf = where => GLib.get_user_special_dir(where) ?? GLib.get_home_dir();
const within = folder => [...Gio.File.new_for_path(folder).enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null)].map(info => Gio.File.new_for_path(path(folder, info.get_name())));

// What a file looks like, as the picture that travels ahead of it: PNG in letters. The service carries 32 KB in one piece.
async function portrait(file) {
    try {
        const info = await file.query_info_async('standard::icon,thumbnail::path', Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, null);
        const from = info.get_attribute_byte_string('thumbnail::path') ?? new St.IconTheme().lookup_by_gicon(info.get_icon(), PICTURE * 2, 0).get_filename();
        for (const most of [PICTURE * 2, PICTURE * 1.5, PICTURE]) {
            const [, bytes] = GdkPixbuf.Pixbuf.new_from_file_at_scale(from, most, most, true).save_to_bufferv('png', [], []);
            if (bytes.length <= 24000)
                return GLib.base64_encode(bytes);
        }
    } catch {
        // the other one shows a plain file
    }
    return '';
}

let swept = false;          // what an earlier session has left is gone

// The light at an edge. It swells where the pointer is; on the side that gets the pointer it comes out bit by bit.
class Light {
    constructor(arriving) {
        this._arriving = arriving;
        this.actor = new St.DrawingArea({visible: false, reactive: false});
        this.actor.connect('repaint', () => this._draw());
        global.stage.add_child(this.actor);
    }

    show(side, place, strength) {
        const {actor} = this;
        if (!strength) {
            if (actor.visible)
                actor.ease({opacity: 0, duration: 220, mode: EASE, onComplete: () => actor.hide()});
            return;
        }
        const k = this._scale = St.ThemeContext.get_for_stage(global.stage).scale_factor, [w, h] = size(), [depth, long] = [DEPTH * k, LENGTH * k];
        const from = place - long / 2;
        this._side = side;
        this._strength = strength / 1000;
        actor.remove_all_transitions();
        actor.set_size(...upright(side) ? [depth, long] : [long, depth]);
        actor.set_position(...{left: [0, from], right: [w - depth, from], top: [from, 0], bottom: [from, h - depth]}[side]);
        actor.opacity = 255;
        actor.show();
        global.stage.set_child_above_sibling(actor, null);
        actor.queue_repaint();
    }

    _draw() {
        const cr = this.actor.get_context(), k = this._scale, s = this._strength, long = LENGTH / 2;
        cr.scale(k, k);
        cr.save();
        // from here on the edge is at the bottom, and up leads into the screen
        const turn = {left: [0, 0, Math.PI / 2], right: [DEPTH, LENGTH, -Math.PI / 2], top: [LENGTH, 0, Math.PI], bottom: [0, DEPTH, 0]}[this._side];
        cr.translate(turn[0], turn[1]);
        cr.rotate(turn[2]);
        const hill = (height, half) => {
            cr.moveTo(long - half, 0);
            cr.curveTo(long - half * 0.45, 0, long - half * 0.4, -height, long, -height);
            cr.curveTo(long + half * 0.4, -height, long + half * 0.45, 0, long + half, 0);
            cr.closePath();
        };
        for (let n = 6; n > 0; n--) {
            cr.setSourceRGBA(0.66, 0.52, 1, 0.11);
            hill(3 + 11 * s + 2.4 * n, 60 + 110 * s + 6 * n);
            cr.fill();
        }
        cr.setSourceRGBA(0.97, 0.95, 1, 0.95);
        hill(3 + 11 * s, 60 + 110 * s);
        cr.fill();
        cr.restore();
        if (this._arriving && s > 0.35)
            this._pointer(cr, -20 + 30 * (s - 0.35) / 0.65);
        cr.$dispose();
    }

    // the arrow of the pointer, as far out of the edge as it has got
    _pointer(cr, out) {
        const long = LENGTH / 2;
        cr.translate(...{left: [out, long], right: [DEPTH - out - 10, long], top: [long, out], bottom: [long, DEPTH - out - 10]}[this._side]);
        for (const [x, y] of [[0, 0], [0, 16.5], [3.9, 12.9], [6.5, 19], [9.3, 17.8], [6.7, 11.8], [12, 11.8]])
            cr.lineTo(x, y);
        cr.closePath();
        cr.setLineJoin(Cairo.LineJoin.ROUND);
        cr.setSourceRGB(1, 1, 1);
        cr.setLineWidth(2.4);
        cr.strokePreserve();
        cr.setSourceRGB(0, 0, 0);
        cr.fill();
    }

    destroy() {
        this.actor.destroy();
    }
}

// The lines 1 to 3 at an edge while somebody arranges the screens. The other screen shows the same three, so where they
// go on in a straight line the pointer does too.
class Marks {
    constructor() {
        this.actor = new St.DrawingArea({visible: false, reactive: false});
        this.actor.connect('repaint', () => this._draw());
        global.stage.add_child(this.actor);
    }

    show(side, places) {
        const {actor} = this, [w, h] = size(), deep = REACH * St.ThemeContext.get_for_stage(global.stage).scale_factor;
        this._side = side;
        this._places = places;
        actor.remove_all_transitions();
        actor.set_size(...upright(side) ? [deep, h] : [w, deep]);
        actor.set_position(side === 'right' ? w - deep : 0, side === 'bottom' ? h - deep : 0);
        actor.opacity = 255;
        actor.show();
        global.stage.set_child_above_sibling(actor, null);
        actor.queue_repaint();
        actor.ease({opacity: 0, delay: STAY, duration: 400, mode: EASE, onComplete: () => actor.hide()});
    }

    _draw() {
        const {actor, _side: side} = this, cr = actor.get_context(), k = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        cr.setLineCap(Cairo.LineCap.BUTT);
        cr.selectFontFace('sans-serif', Cairo.FontSlant.NORMAL, Cairo.FontWeight.BOLD);
        cr.setFontSize(15 * k);
        this._places.forEach((place, n) => {
            // off: how far from the edge
            const at = off => ({left: [off, place + 0.5], right: [actor.width - off, place + 0.5], top: [place + 0.5, off], bottom: [place + 0.5, actor.height - off]}[side]);
            const middle = at((REACH - 16) * k);
            for (const [width, ...colour] of [[7, 0.42, 0.13, 0.85, 0.55], [2, 1, 1, 1, 1]]) {
                cr.setLineWidth(width * k);
                cr.setSourceRGBA(...colour);
                cr.moveTo(...at(0));
                cr.lineTo(...at((REACH - 16) * k));
                cr.stroke();
            }
            cr.arc(...middle, 13 * k, 0, 2 * Math.PI);
            cr.setSourceRGB(0.42, 0.13, 0.85);
            cr.fillPreserve();
            cr.setLineWidth(2 * k);
            cr.setSourceRGB(1, 1, 1);
            cr.stroke();
            const text = `${n + 1}`, box = cr.textExtents(text);
            cr.moveTo(middle[0] - box.width / 2 - box.xBearing, middle[1] - box.height / 2 - box.yBearing);
            cr.showText(text);
        });
        cr.$dispose();
    }

    destroy() {
        this.actor.destroy();
    }
}

// Takes the files of one parcel into a folder; false if they did not get here.
async function fetch(token, folder, bytes, progress = () => {}) {
    GLib.mkdir_with_parents(folder, 0o700);
    const child = Gio.Subprocess.new([PROGRAM, 'take', token, folder, bytes], Gio.SubprocessFlags.STDOUT_PIPE);
    const lines = new Gio.DataInputStream({base_stream: child.get_stdout_pipe()});
    for (let text; ([text] = await lines.read_line_async(0, null)) && text;)
        progress(+new TextDecoder().decode(text) / 100);
    return child.wait_check_async(null).catch(() => false);
}

// Files that come over with a pointer. They hang on it as a picture until the button is let go; what happens to them
// then is decided as for the files of the desktop.
class Hand {
    constructor(desktop) {
        this._desktop = desktop;
        this._tracker = global.backend.get_cursor_tracker();
    }

    // They are announced. A quick hand has let go already.
    come(token, bytes, count, name, picture) {
        const place = this._place, notice = new Notice('computer-symbolic', 'pharos-notice-connect'), folder = path(STAGING, `drag-${token}`);
        this._put();
        this._kind = Gio.content_type_guess(name, null)[0];
        this._parcel = {folder, name, notice, here: fetch(token, folder, bytes, part => (notice.progress = part))};
        this._desktop.drop.look();
        if (place)
            this._land(place);
        else
            this._show(name, count, picture);
    }

    // Our own come home again with the pointer that took them along.
    keep(files, picture) {
        const name = files[0].get_basename();
        this._put();
        this._kind = Gio.content_type_guess(name, null)[0];
        this._parcel = {files, name, here: true};
        this._desktop.drop.look();
        this._show(name, files.length, picture);
    }

    // whether somebody has let go of files that are still to come
    get isAwaited() {
        return !!this._place;
    }

    _show(name, count, picture) {
        const gicon = picture ? new Gio.BytesIcon({bytes: new GLib.Bytes(GLib.base64_decode(picture))}) : Gio.content_type_get_icon(this._kind);
        const look = this._look = new St.Widget({layout_manager: new Clutter.BinLayout(), style_class: 'pharos-file-picture', x_align: CENTER});
        look.add_child(new St.Icon({gicon, icon_size: PICTURE}));
        this._picture = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'pharos-hand'});
        this._picture.add_child(look);
        this._picture.add_child(new St.Label({text: name, style_class: 'pharos-file-name', x_align: CENTER}));
        if (count > 1)
            look.add_child(new St.Label({text: `${count}`, style_class: 'pharos-file-count', x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.START, x_expand: true, y_expand: true}));
        Main.uiGroup.add_child(this._picture);
        Shell.util_set_hidden_from_pick(this._picture, true);
        this._tracker.connectObject('position-invalidated', () => this._follow(), this);
        this._follow();
        this._desktop.drop.asked.then(() => this._picture && this._follow());
    }

    _follow() {
        const place = global.get_pointer(), {_picture: picture} = this;
        picture.set_position(place[0] - picture.width / 2, place[1] - this._look.height / 2);
        picture.opacity = this._plan(place, []) ? 200 : 90;
    }

    // what a drop of these files at this place does, or null
    _plan(place, files) {
        const {_desktop: desktop} = this, win = desktop.drop.under(place);
        if (!win)
            return () => desktop.move(files, desktop.dir);
        return desktop.drop.plan(win, {desktopFiles: files, desktop: Object.create(desktop, {chosen: {value: [{item: {kind: this._kind}}]}})})?.[1];
    }

    drop() {
        const place = global.get_pointer();
        if (this._parcel)
            this._land(place);
        else
            this._place = place;
    }

    // The pointer has gone home and took them along again.
    leave() {
        if (!this._picture)
            return;
        const {folder, here} = this._parcel;
        this._put();
        here.then(() => run('rm', '-rf', '--', folder));
    }

    async _land(place) {
        const {files: own, folder, name, notice, here} = this._parcel;
        this._put();
        if (own) {
            await this._desktop.drop.asked;
            if (this._desktop.drop.under(place) || !own[0].get_parent().equal(this._desktop.dir))
                this._plan(place, own)?.();
            return;
        }
        let late = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, 700, () => {
            late = 0;
            notice.show({title: _('Copying…'), text: name, busy: true});
        });
        const done = await here;
        if (late)
            GLib.source_remove(late);
        else
            notice.hide();
        if (!done) {
            notice.show({title: _('The files could not be copied'), text: name});
            return;
        }
        await this._desktop.drop.asked;
        const win = this._desktop.drop.under(place);
        let files = within(folder);
        // what an app opens has to stay somewhere
        if (win && this._plan(place, files) && Shell.WindowTracker.get_default().get_window_app(win)?.get_id() !== MANAGER)
            files = files.map(file => settle(file, folderOf(GLib.UserDirectory.DIRECTORY_DOWNLOAD)));
        this._plan(place, files)?.();
    }

    // nothing hangs on the pointer any more
    _put() {
        this._tracker.disconnectObject(this);
        this._picture?.destroy();
        this._picture = this._look = this._parcel = this._place = null;
    }

    destroy() {
        this._put();
    }
}

// moves a file into a folder, under a name that is free there
function settle(file, folder) {
    const [, base, end] = /^(.+?)(\.[^.]*)?$/.exec(file.get_basename());
    let to = Gio.File.new_for_path(path(folder, base + (end ?? '')));
    for (let n = 2; to.query_exists(null); n++)
        to = Gio.File.new_for_path(path(folder, `${base} ${n}${end ?? ''}`));
    file.move(to, Gio.FileCopyFlags.NONE, null, null);
    return to;
}

export class Connect {
    // windows: tells the key daemon who gets the keys
    constructor(windows, desktop) {
        this._windows = windows;
        this._desktop = desktop;
        this._names = new St.Label({y_align: CENTER});
        const box = new St.BoxLayout({style_class: 'pharos-connect-sign'});
        box.add_child(new St.Icon({icon_name: 'computer-symbolic', style_class: 'system-status-icon'}));
        box.add_child(this._names);
        this._button = new BarButton('PharOS Connect', box, menu => this._menu(menu));
        this._button.container.hide();
        Main.panel.addToStatusArea('pharosConnect', this._button, 0, 'right');
        this._monitor = whileConnecting(() => this._start(), () => this._stop());
    }

    _start() {
        if (this._signals)
            return;
        Gio.io_modules_scan_all_in_directory(LIBRARY);
        const type = GObject.type_from_name('PharosMouse');
        if (!type)
            return;     // a GNOME this version of PharOS does not know
        this._ours = null;
        this._mice = GObject.Object.new_with_properties(type, [], []);
        this._mice.connect('moved', (_m, x, y) => this._say(`move ${x} ${y}`));
        this._mice.connect('pressed', (_m, button, down) => this._press(button, down));
        this._mice.connect('rolled', (_m, x, y) => this._say(`scroll ${Math.round(x * 120)} ${Math.round(-y * 120)}`));
        this._near = new Light(false);
        this._far = new Light(true);
        this._marks = new Marks();
        this._hand = new Hand(this._desktop);
        this._notice = new Notice('computer-symbolic', 'pharos-notice-connect');
        this._signals = new Signals();
        this._peers = [];
        this._heard = [];
        this._barriers = [];
        this._owed = new Set();     // computers that have not got yet what was copied before they were linked
        this._strength = this._number = this._stirred = 0;
        this._has = null;           // until the service answers
        this._begun = -PATIENCE;
        if (!swept) {
            swept = true;
            this._sweep('');
        }
        this._say = listen(CONNECT, this._near.actor, {
            me: () => {
                this._tell();
                if (this._has === null) {
                    this._say('lock 0');
                    this._has = 0;
                }
                this._count();
            },
            clip: on => (this._clip = on === '1'),
            lends: on => (this._shares = on === '1'),
            peer: (id, _kind, online, linked, side, offset, w, h, ...name) =>
                this._heard.push({id, free: online === '1' && linked === '0', linked: online === '1' && linked === '1', side, offset: +offset, w: +w, h: +h, name: name.join(' ')}),
            asks: (id, code, _kind, ...name) => (this._asks = {id, code, name: name.join(' ')}),
            '.': () => this._sync(),
            in: id => this._comeIn(id),
            out: () => this._goOut(),
            over: id => this._gone(id),
            back: (side, place) => this._home(side, +place),
            edge: () => this._handBack(),
            marks: (side, ...places) => this._marks.show(side, places.map(Number)),
            pushed: (side, place, strength) => this._far.show(side, +place, +strength),
            data: (_id, token, kind, bytes, count, ...name) => this._take(token, kind, bytes, +count, name.join(' ')),
            picture: (token, png) => (this._seen = {token, png}),
            drop: () => this._hand.drop(),
        }, () => this._stop(), 'listen');
        this._sound = getMixerControl();
        for (const change of ['output-added', 'output-removed', 'input-added', 'input-removed', 'state-changed'])
            this._signals.on(this._sound, change, () => this._count());
        this._mouse = new Gio.Settings({schema_id: 'org.gnome.desktop.peripherals.mouse'});
        this._signals.on(this._mouse, 'changed::natural-scroll', () => this._tell());
        this._signals.on(Main.layoutManager, 'monitors-changed', () => {
            this._tell();
            this._fence();
        });
        this._signals.on(global.display.get_selection(), 'owner-changed', (_s, what, source) => {
            if (what === CLIPBOARD && source && source !== this._ours)
                this._give(this._linked);
        });
    }

    _stop() {
        if (!this._signals)
            return;
        if (this._soon)
            GLib.source_remove(this._soon);
        this._soon = 0;
        this._home();
        this._free();
        this._guest = null;
        this._appear();
        this._signals.clear();
        this._signals = null;
        this._peers = [];
        this._fence();
        this._button.container.hide();
        this._notice.hide(true);
        this._hand.destroy();
        this._far.destroy();
        this._marks.destroy();
        this._near.destroy();       // the line to the service ends with it
        this._question = null;
    }

    _tell() {
        const {primaryIndex, primaryMonitor: main} = Main.layoutManager;
        const screen = global.backend.get_monitor_manager().get_logical_monitors().find(m => m.get_number() === primaryIndex)?.get_monitors()[0].get_connector();
        this._say(`screen ${size().join(' ')} ${+this._mouse.get_boolean('natural-scroll')} ${screen ? `${screen} ${main.width} ${main.height}` : ''}`);
    }

    // the program for the loudspeakers and microphones, as long as somebody is linked
    _lend() {
        if (this._soon || this._shares || !this._linked.length)
            return;
        const now = GLib.get_monotonic_time() / 1000, wait = this._begun + PATIENCE - now;
        if (wait > 0) {
            this._soon = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, wait, () => {
                this._soon = 0;
                this._lend();
            });
            return;
        }
        this._begun = now;
        run(PROGRAM, 'share', _('%s Speakers'), _('%s Microphone'), _('%s Camera'));
    }

    // which devices of its own this computer can lend: 1 loudspeakers, 2 a microphone
    _count() {
        const real = streams => streams.some(s => !/^(connect\.|pharos-|auto_null)/.test(s.get_name()));
        const has = real(this._sound.get_sinks()) + 2 * real(this._sound.get_sources());
        if (this._has !== null && has !== this._has)
            this._say(`has ${this._has = has}`);
    }

    get _linked() {
        return this._peers.filter(p => p.linked);
    }

    // all has been told
    _sync() {
        const before = new Set(this._linked.map(p => p.id)), {_asks: asks} = this;
        this._peers = this._heard;
        this._heard = [];
        this._asks = null;
        const linked = this._linked;
        this._owed = new Set(linked.map(p => p.id).filter(id => !before.has(id) || this._owed.has(id)));
        this._names.text = linked.map(p => p.name).join(', ');
        this._button.container.visible = linked.length > 0;
        if (!linked.length)
            this._begun = -PATIENCE;
        this._lend();
        this._fence();
        if (asks?.code !== this._question)
            this._ask(asks);
    }

    _ask(asks) {
        this._question = asks?.code;
        if (!asks) {
            this._notice.hide();
            return;
        }
        const answer = word => {
            this._notice.hide();
            this._say(`answer ${asks.id} ${word}`);
        };
        this._notice.show({
            title: _('“%s” wants to connect').format(asks.name), stays: true, closed: () => this._say(`answer ${asks.id} no`),
            text: _('It will share its mouse, keyboard and clipboard with this computer. Accept only if it shows the same code: %s').format(asks.code.replace(/^.../, '$&\u00a0')),
            keys: [[_('Accept'), () => answer('yes'), true], [_('Decline'), () => answer('no')], [_('Block'), () => answer('block')]],
        });
    }

    _menu(menu) {
        for (const {id, name, side, w, h} of this._linked) {
            menu.heading(name);
            const where = new Flyout(_('Position')), [width, height] = size();
            for (const [place, text] of [['left', _('Left')], ['right', _('Right')], ['top', _('Top')], ['bottom', _('Bottom')]]) {
                const middle = Math.round(upright(place) ? (height - h) / 2 : (width - w) / 2);
                where.menu.addAction(text, () => this._say(`place ${id} ${place} ${middle}`)).setOrnament(place === side ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE);
            }
            menu.addMenuItem(where);
            menu.item(_('Disconnect'), null, () => this._say(`unlink ${id}`));
            menu.rule();
        }
        const clip = new PopupMenu.PopupSwitchMenuItem(_('Share Clipboard'), this._clip);
        clip.connect('toggled', (_i, on) => this._say(`set clip ${+on}`));
        menu.addMenuItem(clip);
        menu.settings(_('PharOS Connect Settings…'), 'privacy', 'pharos-connect');
    }

    // ---- the edges
    // Where a computer stands the pointer goes over at once. While one is there that is not linked, every edge gives way
    // to a push.
    _fence() {
        const free = this._peers.some(p => p.free), linked = this._linked, [width, height] = size();
        const shape = JSON.stringify([free, linked.map(p => [p.side, p.offset, p.w, p.h]), Main.layoutManager.monitors.map(m => [m.x, m.y, m.width, m.height])]);
        if (shape === this._shape)
            return;
        this._shape = shape;
        this._barriers.forEach(b => b.destroy());
        this._barriers = [];
        const {POSITIVE_X, NEGATIVE_X, POSITIVE_Y, NEGATIVE_Y} = Meta.BarrierDirection;
        for (const {x, y, width: w, height: h} of free || linked.length ? Main.layoutManager.monitors : []) {
            for (const [side, outside, x1, y1, x2, y2, directions] of [
                ['left', x === 0, x, y, x, y + h, POSITIVE_X], ['right', x + w === width, x + w, y, x + w, y + h, NEGATIVE_X],
                ['top', y === 0, x, y, x + w, y, POSITIVE_Y], ['bottom', y + h === height, x, y + h, x + w, y + h, NEGATIVE_Y],
            ]) {
                if (!outside || !free && linked.every(p => p.side !== side))
                    continue;
                const barrier = new Meta.Barrier({backend: global.backend, x1, y1, x2, y2, directions});
                barrier.connect('hit', (_b, event) => this._hit(side, event));
                barrier.connect('left', () => this._relax());
                this._barriers.push(barrier);
            }
        }
    }

    _hit(side, {x, y, dx, dy}) {
        const force = {left: -dx, right: dx, top: -dy, bottom: dy}[side], place = Math.round(upright(side) ? y : x);
        // the last movements of a pointer that has just gone home may still come in
        if (force <= 0 || this._grab || this._looking || !ours())
            return;
        const gate = this._linked.some(p => p.side === side && place >= p.offset && place < p.offset + (upright(side) ? p.h : p.w));
        const held = global.get_pointer()[2] & (Clutter.ModifierType.BUTTON1_MASK | Clutter.ModifierType.BUTTON2_MASK | Clutter.ModifierType.BUTTON3_MASK);
        if (gate && holds()) {
            this._files().then(files => files.length ? this._go(side, place, files) : this._stir(side, x, y)).catch(e => logError(e, 'PharOS'));
        } else if (gate && !held) {
            this._go(side, place);
        } else if (!held && this._peers.some(p => p.free)) {
            // the harder it was pushed already, the less a push brings
            this._strength += force * (3.4 - this._strength / 500);
            if (this._strength >= 1000) {
                this._go(side, place);
                return;
            }
            this._side = side;
            if (this._strength >= TOUCH) {
                this._near.show(side, place, this._strength);
                this._say(`push ${side} ${place} ${Math.round(this._strength)}`);
            }
            this._rest(REST);
        }
    }

    // An app begins its drag only when the pointer moves on. A quick hand is at the edge before that, where it cannot move
    // any more, so it goes back by a pixel and the push moves it again.
    _stir(side, x, y) {
        const now = GLib.get_monotonic_time();
        if (now < this._stirred + 60000 || global.display.is_grabbed() || global.display.get_selection().get_mimetypes(DRAG).length)
            return;
        this._stirred = now;
        const [dx, dy] = {left: [1, 0], right: [-2, 0], top: [0, 1], bottom: [0, -2]}[side];
        warp(x + dx, y + dy);
    }

    _rest(ms) {
        if (this._timer)
            GLib.source_remove(this._timer);
        this._timer = ms && GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, ms, () => {
            this._timer = 0;
            this._relax();
        });
    }

    _relax() {
        this._rest(0);
        if (this._strength >= TOUCH) {
            this._near.show(this._side, 0, 0);
            this._say(`push ${this._side} 0 0`);
        }
        this._strength = 0;
    }

    // The files the hand holds; the drag here ends, they travel on by themselves. Nothing if it holds something else.
    async _files() {
        const {held} = this._desktop;
        if (held) {
            const files = this._desktop.chosenFiles.map(f => f.get_path());
            held._cancelDrag(global.get_current_time());
            return files;
        }
        const selection = global.display.get_selection();
        if (!selection.get_mimetypes(DRAG).includes(URIS))
            return [];
        this._looking = true;
        try {
            const files = this._paths(await this._read(DRAG, URIS));
            // a quick hand may have let them go meanwhile
            if (!selection.get_mimetypes(DRAG).includes(URIS))
                return [];
            if (files.length) {
                await new Promise(done => {
                    const id = selection.connect('owner-changed', (_s, what) => {
                        if (what !== DRAG)
                            return;
                        selection.disconnect(id);
                        done();
                    });
                    typeKeys('Escape');
                });
            }
            return files;
        } finally {
            this._looking = false;
        }
    }

    // ---- our mouse and keyboard are over there
    _go(side, place, files = []) {
        this._relax();
        this._carried = this._load = files;
        this._portrait = files.length ? portrait(Gio.File.new_for_path(files[0])) : null;
        this._left = global.get_pointer();
        const [width, height] = size();
        this._cover = new St.Widget({reactive: true, width, height});
        global.stage.add_child(this._cover);
        this._cover.connect('captured-event', (_a, event) => this._key(event));
        this._grab = Main.pushModal(this._cover);
        this._down = !!holds();
        this._mice.away = true;
        global.backend.get_cursor_tracker().inhibit_cursor_visibility();
        this._say(`cross ${side} ${place}`);
        this._windows.lend(true);
        // let go while it went over
        if (files.length && !this._down)
            this._release();
    }

    // The files fall where the pointer is over there, as soon as they have come.
    _release() {
        this._carried = [];
        this._say('drop');
    }

    _gone(id) {
        if (this._load.length)
            this._send(id, this._load, this._portrait);
        this._load = [];
        if (this._owed.delete(id))
            this._give([{id}], true);
    }

    async _send(id, files, picture) {
        this._say(`picture ${await picture}`);
        run(PROGRAM, 'give', id, 'drag', ...files);
    }

    _press(button, down) {
        const number = BUTTONS[button];
        if (number === 0)
            this._down = !!down;    // the shell itself does not hear of it
        if (this._waits) {
            if (number === 0 && !down) {
                this._free();
                this._hand.drop();
            }
        } else if (number === 0 && !down && this._carried.length) {
            this._release();
        } else if (number !== undefined) {
            this._say(`button ${number} ${down}`);
        }
    }

    _key(event) {
        const type = event.type(), down = type === Clutter.EventType.KEY_PRESS;
        if (!down && type !== Clutter.EventType.KEY_RELEASE)
            return Clutter.EVENT_PROPAGATE;
        if (!(event.get_flags() & Clutter.EventFlags.FLAG_REPEATED))
            this._say(`key ${event.get_key_code() - 8} ${+down}`);
        return Clutter.EVENT_STOP;
    }

    // place: along the edge; without one the line is gone, and the pointer goes on where it left
    _home(side, place = -1) {
        if (!this._grab || this._waits)
            return;
        this._windows.lend(false);
        const [w, h] = size();
        const [x, y] = place < 0 ? this._left : {left: [1, place], right: [w - 2, place], top: [place, 1], bottom: [place, h - 2]}[side];
        warp(x, y);
        global.backend.get_cursor_tracker().uninhibit_cursor_visibility();
        // The button is still held: files have come along, and until it is let go the mouse belongs to them.
        if (place < 0 || !this._down) {
            this._free();
            return;
        }
        this._waits = true;
        if (this._carried.length) {
            const files = this._carried.map(f => Gio.File.new_for_path(f));
            this._carried = [];
            this._portrait.then(picture => this._waits && this._hand.keep(files, picture));
        }
    }

    _free() {
        if (!this._grab)
            return;
        this._mice.away = this._waits = false;
        Main.popModal(this._grab);
        this._cover.destroy();
        this._grab = this._cover = null;
    }

    // ---- the mouse of the other one is here
    _comeIn(id) {
        this._appear();
        this._guest = id;
        this._owed.delete(id);
        // when somebody moves the mouse of this computer meanwhile, the other one goes on from there
        this._whenOurs(() => this._say(`at ${global.get_pointer().slice(0, 2).join(' ')}`));
    }

    // Its pointer goes home. Ours would be left at the edge, so it hides until somebody here moves it.
    _goOut() {
        this._guest = null;
        this._hand.leave();
        global.backend.get_cursor_tracker().disconnectObject(this);
        if (this._grab)
            return;
        this._hidden = true;
        global.backend.get_cursor_tracker().inhibit_cursor_visibility();
        this._whenOurs(() => this._appear());
    }

    _appear() {
        global.backend.get_cursor_tracker().disconnectObject(this);
        if (this._hidden)
            global.backend.get_cursor_tracker().uninhibit_cursor_visibility();
        this._hidden = false;
    }

    _whenOurs(moved) {
        global.backend.get_cursor_tracker().connectObject('position-invalidated', () => ours() && moved(), this);
    }

    // it pushes against the way home with the button held: are there files in its hand?
    async _handBack() {
        const id = this._guest, files = this._looking ? [] : await this._files();
        if (!files.length || id !== this._guest)
            return;
        this._say('leave');
        this._send(id, files, portrait(Gio.File.new_for_path(files[0])));
    }

    // ---- the clipboard, and all that arrives
    async _read(selection, form) {
        const out = Gio.MemoryOutputStream.new_resizable();
        await global.display.get_selection().transfer_async(selection, form, -1, out, null);
        out.close(null);
        return out.steal_as_bytes();
    }

    _paths(bytes) {
        return decode(bytes).split(/\r?\n/).filter(line => line.startsWith('file://')).map(uri => Gio.File.new_for_uri(uri).get_path());
    }

    // again: to one that has not got it, although it went to others before
    async _give(to, again = false) {
        const forms = global.display.get_selection().get_mimetypes(CLIPBOARD);
        if (!this._clip || !to.length || forms.includes(SECRET))
            return;
        const number = ++this._number, folder = path(STAGING, `out-${number}`), files = [FILES, URIS].find(f => forms.includes(f));
        let what = 'clipfiles', paths = [];
        try {
            if (files)
                paths = this._paths(await this._read(CLIPBOARD, files));
            if (paths.length) {
                this._given = null;
            } else {
                what = 'clip';
                const found = [];
                for (const [name, known] of Object.entries(FORMS)) {
                    const form = known.find(f => forms.includes(f)), bytes = form && await this._read(CLIPBOARD, form);
                    if (bytes?.get_size())
                        found.push([name, bytes]);
                }
                // when an app ends the shell copies the plain text of what it had copied once more
                if (!again && this._given && found.every(([name, bytes]) => this._given[name]?.equal(bytes)))
                    return;
                this._given = Object.fromEntries(found);
                GLib.mkdir_with_parents(folder, 0o700);
                for (const [name, bytes] of found) {
                    GLib.file_set_contents(path(folder, name), bytes.get_data());
                    paths.push(path(folder, name));
                }
            }
        } catch {
            return;     // the app that had it has ended
        }
        if (number !== this._number || !paths.length)
            return;
        for (const {id} of to)
            run(PROGRAM, 'give', id, what, ...paths);
        this._sweep('out', folder);
    }

    _take(token, kind, bytes, count, name) {
        if (kind === 'drag') {
            // it may have gone home again before they were announced
            if (this._guest || this._waits || this._hand.isAwaited)
                this._hand.come(token, bytes, count, name, this._seen?.token === token ? this._seen.png : null);
        } else if (this._clip)
            this._copy(token, kind, bytes).catch(e => logError(e, 'PharOS'));
    }

    async _copy(token, kind, bytes) {
        const number = ++this._number, folder = path(STAGING, `in-${number}`);
        if (!await fetch(token, folder, bytes) || number !== this._number)
            return;
        const files = within(folder), forms = {};
        if (kind === 'clipfiles') {
            const uris = files.map(f => f.get_uri());
            forms[FILES] = encode(`copy\n${uris.join('\n')}`);
            forms[URIS] = encode(`${uris.join('\r\n')}\r\n`);
        } else {
            for (const file of files)
                FORMS[file.get_basename()]?.forEach(form => (forms[form] = file.load_contents(null)[1]));
        }
        this._ours = GObject.Object.new_with_properties(GObject.type_from_name('PharosCopied'), ['forms'], [new GLib.Variant('a{say}', forms)]);
        global.display.get_selection().set_owner(CLIPBOARD, this._ours);
        this._given = null;
        this._sweep('in', folder);
    }

    // only the newest is kept: what was there before can no longer be pasted
    _sweep(kind, keep = null) {
        GLib.mkdir_with_parents(STAGING, 0o700);
        const old = within(STAGING).filter(f => f.get_basename().startsWith(kind) && f.get_path() !== keep);
        if (old.length)
            run('rm', '-rf', '--', ...old.map(f => f.get_path()));
    }

    destroy() {
        this._monitor.cancel();
        // also the lock screen lands here: nobody may hear through a locked computer
        if (this._signals)
            this._say('lock 1');
        this._stop();
        this._button.destroy();
    }
}
