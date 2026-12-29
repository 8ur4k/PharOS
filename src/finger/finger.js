#!/usr/bin/gjs -m
// PharOS Fingerprint: adds fingers, tries them and removes them. The same window whether it comes by itself after the
// first login ("first", pharos-finger.service) or from Settings > Users. fprintd does the work and keeps the prints; it
// asks for the password before it lets anybody change them.
import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import Gettext from 'gettext';
import {exit} from 'system';

import {Own, PLACES, Picture} from './print.js';

Gettext.bindtextdomain('pharos', '/usr/share/pharos/locale');
const _ = text => Gettext.dgettext('pharos', text);

const FPRINT = 'net.reactivated.Fprint', DEVICE = `${FPRINT}.Device`;
// somebody has been asked; without it pharos-finger.service asks at the next login
const ASKED = GLib.build_filenamev([GLib.get_user_state_dir(), 'pharos', 'finger-asked']);
const ASKED_ENOUGH = 3;     // tries for each place

// as fprintd calls them, from the left little finger to the right one
const FINGERS = {
    'left-little-finger': _('Left little finger'),
    'left-ring-finger': _('Left ring finger'),
    'left-middle-finger': _('Left middle finger'),
    'left-index-finger': _('Left index finger'),
    'left-thumb': _('Left thumb'),
    'right-thumb': _('Right thumb'),
    'right-index-finger': _('Right index finger'),
    'right-middle-finger': _('Right middle finger'),
    'right-ring-finger': _('Right ring finger'),
    'right-little-finger': _('Right little finger'),
};
const LENGTHS = {'little-finger': 52, 'ring-finger': 74, 'middle-finger': 82, 'index-finger': 74, thumb: 62};

const WHERE = {
    middle: _('Use the middle of your finger.'),
    tip: _('Use the tip of your finger.'),
    left: _('Use the left edge of your finger.'),
    right: _('Use the right edge of your finger.'),
};
// what fprintd says after a touch that was no use; the same words for setting up and trying
const AGAIN = {
    'retry-scan': _('That touch wasn’t clear. Try again.'),
    'too-fast': _('That touch wasn’t clear. Try again.'),
    'finger-not-centered': _('Move your finger to the middle of the reader.'),
    'remove-and-retry': _('Lift your finger and try again.'),
};

const call = (path, face, method, args = null) => new Promise((ok, no) => Gio.DBus.system.call(FPRINT, path, face, method, args, null,
    Gio.DBusCallFlags.ALLOW_INTERACTIVE_AUTHORIZATION, 120000, null, (bus, res) => {
        try {
            ok(bus.call_finish(res).recursiveUnpack());
        } catch (e) {
            no(e);
        }
    }));

// the reader; "hear" gets what it tells
class Reader {
    static async find() {
        const [path] = await call('/net/reactivated/Fprint/Manager', `${FPRINT}.Manager`, 'GetDefaultDevice');
        return new Reader(path);
    }

    constructor(path) {
        this._path = path;
        Gio.DBus.system.signal_subscribe(FPRINT, DEVICE, null, path, null, Gio.DBusSignalFlags.NONE,
            (_b, _s, _p, _f, name, args) => this.hear?.(name, args));
    }

    do(method, ...text) {
        return call(this._path, DEVICE, method, text.length ? new GLib.Variant(`(${'s'.repeat(text.length)})`, text) : null);
    }

    async about(name) {
        const [value] = await call(this._path, 'org.freedesktop.DBus.Properties', 'Get', new GLib.Variant('(ss)', [DEVICE, name]));
        return value;
    }

    async fingers() {
        try {
            const [list] = await this.do('ListEnrolledFingers', '');
            return Object.keys(FINGERS).filter(f => list.includes(f));
        } catch (e) {
            if (Gio.DBusError.get_remote_error(e) === `${FPRINT}.Error.NoEnrolledPrints`)
                return [];
            throw e;
        }
    }

    // "f" while the reader belongs to us alone
    async hold(f) {
        await this.do('Claim', '');
        try {
            return await f();
        } finally {
            this.hear = null;
            await this.do('Release').catch(() => {});       // it was pulled out
        }
    }
}

// has the account a password at all?
function locked() {
    const get = (path, face, method, args) => Gio.DBus.system.call_sync('org.freedesktop.Accounts', path, face, method, args, null,
        Gio.DBusCallFlags.NONE, -1, null).recursiveUnpack()[0];
    const user = get('/org/freedesktop/Accounts', 'org.freedesktop.Accounts', 'FindUserByName', new GLib.Variant('(s)', [GLib.get_user_name()]));
    return get(user, 'org.freedesktop.DBus.Properties', 'Get', new GLib.Variant('(ss)', ['org.freedesktop.Accounts.User', 'PasswordMode'])) !== 2;
}

class Window {
    constructor(reader, first) {
        this._reader = reader;
        this._first = first;
        this._picture = new Picture();
        const middle = {wrap: true, justify: Gtk.Justification.CENTER};
        this._title = new Gtk.Label({...middle, css_classes: ['title-1']});
        this._text = new Gtk.Label(middle);
        this._note = new Gtk.Label({...middle, css_classes: ['dim-label', 'caption']});
        this._middle = new Adw.Bin();
        this._buttons = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 8, halign: Gtk.Align.CENTER, margin_top: 12});
        const box = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 14, valign: Gtk.Align.CENTER, vexpand: true,
            margin_top: 12, margin_bottom: 28, margin_start: 24, margin_end: 24});
        for (const w of [this._picture, this._title, this._text, this._middle, this._note, this._buttons])
            box.append(w);
        const view = new Adw.ToolbarView({content: new Gtk.ScrolledWindow({
            child: new Adw.Clamp({child: box, maximum_size: 460}), hscrollbar_policy: Gtk.PolicyType.NEVER,
        })});
        view.add_top_bar(new Adw.HeaderBar({show_title: false}));
        this._win = new Adw.ApplicationWindow({application: app, title: _('Fingerprint'), content: view,
            default_width: 560, default_height: 700, width_request: 360, height_request: 420});
        // whoever closes the window in the middle leaves nothing half done: fprintd drops what is not complete
        this._win.connect('close-request', () => {
            this._closed = true;
            this._stop?.();
        });
        if (first)
            this._win.fullscreen();
        this._win.present();
    }

    // buttons: [text, what it does], the first one is the one that is meant
    _show(title, text, {picture = false, middle = null, note = '', buttons = []} = {}) {
        this._title.label = title;
        this._picture.visible = picture;
        for (const [label, words] of [[this._text, text], [this._note, note]]) {
            label.label = words;
            label.visible = !!words;
        }
        this._middle.visible = !!middle;
        this._middle.child = middle;
        while (this._buttons.get_first_child())
            this._buttons.remove(this._buttons.get_first_child());
        buttons.forEach(([name, action], i) => {
            const button = new Gtk.Button({label: name, css_classes: i ? ['pill', 'flat'] : ['pill', 'suggested-action']});
            button.connect('clicked', () => action());
            this._buttons.append(button);
            if (!i)
                button.grab_focus();
        });
    }

    say(text) {
        this._text.visible = true;
        this._text.label = text;
        this._win.get_child().announce(text, Gtk.AccessibleAnnouncementPriority.MEDIUM);
    }

    _again(what) {
        this.say(this._swipe ? _('Swipe more slowly.') : AGAIN[what] ?? AGAIN['retry-scan']);
    }

    // the first page
    async open() {
        if (!locked()) {
            this._show(_('Set a password first'), _('A fingerprint takes the place of your password, so your account needs one.'), {buttons: [
                [_('Open Settings'), () => {
                    Gio.Subprocess.new(['gnome-control-center', 'system', 'users'], Gio.SubprocessFlags.NONE);
                    this._win.close();
                }]]});
            return;
        }
        const fingers = await this._reader.fingers();
        this.some = fingers.length > 0;
        if (this.some) {
            this._list(fingers);
            return;
        }
        this._picture.start();
        this._picture.fill(1);
        const buttons = [[_('Set Up'), () => this._choose([])]];
        if (this._first)
            buttons.push([_('Set Up Later'), () => this._win.close()]);
        this._show(_('Fingerprint'), _('Unlock your screen and confirm changes with a touch instead of your password.'), {picture: true, buttons,
            note: _('Your fingerprint stays on this computer. After a restart, you need your password once.')});
    }

    _list(fingers) {
        const group = new Adw.PreferencesGroup();
        for (const finger of fingers) {
            const row = new Adw.ActionRow({title: FINGERS[finger]});
            const button = new Gtk.Button({icon_name: 'user-trash-symbolic', tooltip_text: _('Remove'), valign: Gtk.Align.CENTER, css_classes: ['flat']});
            button.connect('clicked', () => this._remove(finger));
            row.add_suffix(button);
            group.add(row);
        }
        const buttons = [[_('Done'), () => this._win.close()]];
        if (fingers.length < Object.keys(FINGERS).length)
            buttons.push([_('Add Fingerprint'), () => this._choose(fingers)]);
        this._show(_('Fingerprint'), _('Unlock your screen and confirm changes with a touch instead of your password.'), {middle: group, buttons});
    }

    _remove(finger) {
        const dialog = new Adw.AlertDialog({heading: _('Remove this fingerprint?'), body: FINGERS[finger]});
        dialog.add_response('no', _('Cancel'));
        dialog.add_response('yes', _('Remove'));
        dialog.set_response_appearance('yes', Adw.ResponseAppearance.DESTRUCTIVE);
        dialog.connect('response', async (_d, answer) => {
            if (answer !== 'yes')
                return;
            await this._reader.hold(() => this._reader.do('DeleteEnrolledFinger', finger)).catch(e => printerr(`finger: ${e.message}`));
            this.open();
        });
        dialog.present(this._win);
    }

    // two hands: four fingers on a palm, the thumb beside it
    _choose(had) {
        const names = Object.keys(FINGERS), hands = new Gtk.Box({spacing: 30, halign: Gtk.Align.CENTER, margin_top: 12});
        const name = new Gtk.Label({css_classes: ['heading']}), buttons = {};
        let chosen = null;
        const one = finger => {
            const thumb = finger.endsWith('thumb');
            const button = new Gtk.ToggleButton({height_request: LENGTHS[finger.replace(/^[a-z]+-/, '')], width_request: 30, valign: Gtk.Align.END,
                margin_bottom: thumb ? 22 : 0, tooltip_text: FINGERS[finger], css_classes: ['pharos-finger'], sensitive: !had.includes(finger),
                group: buttons[names[0]] ?? null});
            button.update_property([Gtk.AccessibleProperty.LABEL], [FINGERS[finger]]);
            button.connect('toggled', () => {
                if (button.active) {
                    chosen = finger;
                    name.label = FINGERS[finger];
                }
            });
            buttons[finger] = button;
            return button;
        };
        for (const five of [names.slice(0, 5), names.slice(5)]) {
            const hand = new Gtk.Box({spacing: 5}), palm = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 5}), row = new Gtk.Box({spacing: 5});
            for (const box of [hands, hand, row])
                box.set_direction(Gtk.TextDirection.LTR);       // a left hand is on the left everywhere
            for (const finger of five) {
                if (finger.endsWith('thumb'))
                    hand.append(one(finger));
                else
                    row.append(one(finger));
            }
            palm.append(row);
            palm.append(new Gtk.Box({css_classes: ['pharos-palm'], height_request: 64}));
            if (five[0].endsWith('thumb'))
                hand.append(palm);
            else
                hand.prepend(palm);
            hands.append(hand);
        }
        // the one most people touch a reader with, if it is free
        buttons[['right-index-finger', 'left-index-finger', 'right-thumb', 'left-thumb', ...names].find(f => !had.includes(f))].active = true;
        const box = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 18});
        box.append(hands);
        box.append(name);
        this._show(_('Which finger do you want to add?'), '', {middle: box, buttons: [[_('Continue'), () => this._add(chosen)],
            [_('Cancel'), () => this._first ? this._win.close() : this.open()]]});
    }

    async _add(finger) {
        try {
            await this._reader.hold(async () => {
                this._swipe = await this._reader.about('scan-type') === 'swipe';
                // once more from the start
                const fingers = await this._reader.fingers();
                if (fingers.includes(finger)) {
                    await this._reader.do('DeleteEnrolledFinger', finger);
                    this.some = fingers.length > 1;
                }
                if (await this._enrol(finger))
                    await this._try(finger);
            });
        } catch (e) {
            if (this._closed)
                return;
            printerr(`finger: ${e.message}`);
            // nobody confirmed with the password
            if (Gio.DBusError.get_remote_error(e) === `${FPRINT}.Error.PermissionDenied`)
                this.open();
            else
                this._failed('', finger);
        }
    }

    _failed(why, finger) {
        this._show(_('The fingerprint couldn’t be added'), why, {buttons: [[_('Try Again'), () => this._add(finger)], [_('Cancel'), () => this.open()]]});
    }

    // one answer of the reader after the other, until "hear" gives something else than undefined
    _listen(hear) {
        return new Promise((ok, no) => {
            this._stop = () => ok(null);
            this._reader.hear = (name, args) => {
                try {
                    const said = hear(name, args);
                    if (said !== undefined)
                        ok(said);
                } catch (e) {
                    no(e);
                }
            };
        });
    }

    // true once fprintd has the finger
    async _enrol(finger) {
        const stages = await this._reader.about('num-enroll-stages'), own = new Own();
        let done = 0, real = false, over = false, work = Promise.resolve();
        // laying a touch over the others takes a second; what comes after it waits for it
        const then = f => void (work = work.then(() => this._closed || over ? null : f()).catch(e => logError(e, 'finger')));
        this._picture.start();
        this._show(this._swipe ? _('Swipe your finger across the reader') : _('Place your finger on the reader'), this._where(null, 0),
            {picture: true, note: ' '});
        const answer = this._listen((name, args) => {
            if (name === 'Picture') {
                const [w, h, fine] = args.recursiveUnpack(), bytes = args.get_child_value(3).get_data_as_bytes().toArray();
                then(async () => {
                    if (await own.add(w, h, fine, bytes)) {
                        real = true;
                        this._picture.show_own(own);
                    }
                });
                return undefined;
            }
            if (name !== 'EnrollStatus')
                return undefined;
            const [result, last] = args.deepUnpack(), what = result.replace(/^enroll-/, '');
            this._picture.touched();
            if (last) {
                over = true;
                return what;
            }
            if (what === 'stage-passed') {
                done++;
                this._picture.fill(done / stages);
                then(() => {
                    this.say(this._where(real ? own.seen() : null, done / stages));
                    this._note.label = real ? _('This is your own fingerprint. The empty parts are still missing.')
                        : _('This reader keeps your print to itself. The picture shows how far you have come, not your own print.');
                });
            } else {
                this._again(what);
            }
            return undefined;
        });
        await this._reader.do('EnrollStart', finger);
        const result = await answer;
        await this._reader.do('EnrollStop').catch(() => {});
        if (this._closed)
            return false;
        if (result === 'completed') {
            this._picture.fill(1);
            this.some = true;
            return true;
        }
        this._failed({
            duplicate: _('This finger is already set up.'),
            'data-full': _('The reader has no room left. Remove a fingerprint first.'),
        }[result] ?? '', finger);
        return false;
    }

    // which part comes next: the one that is seen least, or, if nothing is seen, first the middle and then around it
    _where(seen, part) {
        if (this._swipe)
            return _('Swipe slowly and evenly, a little further to one side each time.');
        if (seen)
            return WHERE[Object.keys(PLACES).reduce((a, b) => seen[b] < seen[a] ? b : a)];
        return WHERE[part < 0.5 ? 'middle' : ['tip', 'left', 'right'][Math.min(Math.floor((part - 0.5) * 6), 2)]];
    }

    // What the reader says about its own work is not enough: every part has to open the lock once.
    async _try(finger) {
        const places = Object.keys(PLACES).filter(p => !this._swipe || p !== 'tip'), missed = [];
        this._show(_('Let’s make sure it works'), '', {picture: true, note: ' '});
        for (const place of places) {
            let well = false;
            this._picture.ask(place);
            this.say(WHERE[place]);
            for (let i = 0; i < ASKED_ENOUGH && !well; i++) {
                const answer = this._listen((name, args) => {
                    if (name !== 'VerifyStatus')
                        return undefined;
                    const [result, over] = args.deepUnpack(), what = result.replace(/^verify-/, '');
                    this._picture.touched();
                    if (over)
                        return what;
                    this._again(what);
                    return undefined;
                });
                await this._reader.do('VerifyStart', finger);
                const result = await answer;
                await this._reader.do('VerifyStop').catch(() => {});
                if (this._closed)
                    return;
                if (!['match', 'no-match'].includes(result))
                    throw new Error(`the reader said ${result}`);
                well = result === 'match';
                this._note.label = well ? _('Recognized') : _('Not recognized. Try once more.');
            }
            this._picture.tried(place, well);
            if (!well)
                missed.push(place);
        }
        this._picture.ask(null);
        if (missed.length) {
            this._show(_('Some parts weren’t recognized'), _('Start over, so that it works however you touch the reader.'), {picture: true, buttons: [
                [_('Start Over'), () => this._add(finger)], [_('Keep It Anyway'), () => this._ready()]]});
        } else {
            this._show(_('Your fingerprint is ready'), _('Every part was recognized.'), {picture: true, buttons: [
                [_('Done'), () => this._ready()], [_('Add Another Finger'), async () => this._choose(await this._reader.fingers())]]});
        }
    }

    _ready() {
        if (this._first)
            this._win.close();
        else
            this.open();
    }
}

async function start(first) {
    let reader = null;
    try {
        reader = await Reader.find();
    } catch (e) {
        printerr(`finger: ${e.message}`);
    }
    if (first) {
        GLib.mkdir_with_parents(GLib.path_get_dirname(ASKED), 0o700);
        GLib.file_set_contents(ASKED, '');
        if (!reader || !locked() || (await reader.fingers()).length)
            return;
    }
    if (reader) {
        shown = new Window(reader, first);
        await shown.open();
    }
}

let shown = null;
// for the desktop it is a window of Settings
const app = new Adw.Application({application_id: 'org.gnome.Settings', flags: Gio.ApplicationFlags.NON_UNIQUE});
app.connect('activate', () => {
    app.hold();
    start(ARGV[0] === 'first').catch(e => logError(e, 'finger')).finally(() => app.release());
});
app.run([]);
// Settings asks whether there is a finger now
if (ARGV[0] !== 'first' && !shown?.some)
    exit(1);
