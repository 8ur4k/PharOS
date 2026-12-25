// What covers the screen until everything under it is ready: first black, which follows
// the name on the boot screen, then the login screen or, where nobody is asked for a password, one that looks the same;
// at last the same picture with its light turning, until the desktop is complete and the light opens it.
import AccountsService from 'gi://AccountsService';
import Clutter from 'gi://Clutter';
import Gdm from 'gi://Gdm';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Mtk from 'gi://Mtk';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as LoginManager from 'resource:///org/gnome/shell/misc/loginManager.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {Card, Front, places} from './front.js';
import {Beam, Shore, setOut, untilHidden} from './scene.js';

// Between the login screen and the desktop (see boot/bridge): s = a session starts, o<ms>; = the
// light has been turning since then, u = the desktop shell is up, r = it is ready.
const TALK = '/run/pharos/state', GLASS = 'desktop@pharos', ACTIVE = 1, FADE = 250;

const wait = ms => new Promise(ok => GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, ms, ok));
const read = path => new TextDecoder().decode(GLib.file_get_contents(path)[1]);
const now = () => GLib.get_monotonic_time() / 1000;

export const bridged = () => GLib.file_test('/run/pharos/bridge', GLib.FileTest.EXISTS);
export const heard = () => read(TALK);
export const say = what => {
    const out = Gio.File.new_for_path(TALK).append_to(Gio.FileCreateFlags.NONE, null);
    out.write_all(new TextEncoder().encode(what), null);
    out.close(null);
};

// Lies over everything, on every monitor.
export class Curtain {
    constructor() {
        this.actor = new Clutter.Actor({name: 'pharosOpening'});
        this._layers = [];
        this._beams = [];
        this.origin = null;
        global.stage.add_child(this.actor);
        // the pictures are cut to the monitors, so another monitor needs others
        Main.layoutManager.connectObject('monitors-changed', () => {
            if (this._beams.some(b => b.passing))
                this.destroy();
            else
                this._layers.forEach(l => this._fill(l));
        }, this.actor);
        this.actor.connect('destroy', () => {
            if (this._grab)
                Main.popModal(this._grab);
            this._grab = null;
            this.gone = true;
        });
    }

    // make(monitor): an actor or nothing. A layer lies above those before it.
    add(make) {
        const layer = {make, box: new Clutter.Actor()};
        this._layers.push(layer);
        this.actor.add_child(layer.box);
        this._fill(layer);
        return layer;
    }

    _fill({make, box}) {
        box.destroy_all_children();
        for (const m of Main.layoutManager.monitors) {
            const a = make(m);
            if (!a)
                continue;
            a.set_position(m.x, m.y);
            box.add_child(a);
        }
    }

    // everything below a layer has done its work
    _only(layer) {
        for (const l of this._layers) {
            if (l !== layer)
                l.box.destroy();
        }
        this._layers = [layer];
    }

    // The name on the boot screen is not shown a second time: the screen goes dark for a moment when it changes hands.
    dark() {
        return this.add(m => new St.Widget({style: 'background-color: #000;', reactive: true, width: m.width, height: m.height}));
    }

    // the dark goes, from above whatever has come since
    fade(layer, then) {
        this.actor.set_child_above_sibling(layer.box, null);
        layer.box.ease({
            opacity: 0, duration: 700, mode: Clutter.AnimationMode.EASE_IN_OUT_QUAD,
            onComplete: () => {
                this._layers = this._layers.filter(l => l !== layer);
                layer.box.destroy();
                then();
            },
        });
    }

    shore() {
        const shores = new Map();
        this.add(m => {
            const s = new Shore(m);
            shores.set(m.index, s);
            return s.actor;
        });
        return shores;
    }

    // Keys and clicks belong to the curtain as long as it is there.
    hold() {
        this._grab = Main.pushModal(this.actor, {actionMode: Shell.ActionMode.LOCK_SCREEN});
    }

    // The login screen without its questions, its light ready to turn. It comes up over whatever
    // there was; then() runs once nothing else can be seen.
    beam(then = null) {
        const layer = this.add(m => {
            const beam = new Beam(m, this.origin);
            if (m.index === Main.layoutManager.primaryIndex)
                beam.scene.add_child(Front(m));
            this._beams[m.index] = beam;
            beam.actor.connect('destroy', () => {
                if (this._beams[m.index] === beam)
                    delete this._beams[m.index];
            });
            if (this._opening)
                beam.open(() => this.destroy());
            return beam.actor;
        });
        if (!then)
            return;
        // as one picture: where it is the same as what lies under it, nothing changes
        layer.box.set({opacity: 0, offscreen_redirect: Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY});
        layer.box.ease({
            opacity: 255, duration: FADE, mode: Clutter.AnimationMode.EASE_IN_OUT_QUAD,
            onComplete: () => {
                this._only(layer);
                then();
            },
        });
    }

    turn(origin) {
        this.origin = origin;
        this._beams.forEach(b => b.turn(origin));
    }

    // the next pass of the light opens the screen
    open() {
        this._opening = true;
        this._beams.forEach(b => b.open(() => this.destroy()));
    }

    // Straight on to the opening, with the first pass of the light. under(): puts the desktop in its
    // place; nothing moves until that is done.
    openOver(under = null) {
        this.beam(() => {
            under?.();
            GLib.idle_add_once(GLib.PRIORITY_LOW, () => {
                this.turn(setOut());
                this.open();
            });
        });
    }

    // the shaders and pictures of the light are made ready before anybody looks
    rehearse() {
        const {width, height} = global.stage;
        const paint = () => global.stage.paint_to_content(new Mtk.Rectangle({x: 0, y: 0, width, height}), 1, null, Clutter.PaintFlag.NO_CURSORS);
        if (this._beams.length) {
            this._beams.forEach(b => b.rehearse(paint));
            return;
        }
        for (const m of Main.layoutManager.monitors) {
            const beam = new Beam(m, null);
            beam.actor.set_position(m.x, m.y);
            this.actor.insert_child_at_index(beam.actor, 0);
            beam.rehearse(paint);
            beam.actor.destroy();
        }
    }

    destroy() {
        if (!this.gone)
            this.actor.destroy();
    }
}

// Nothing waits for the processor or the disk any more: the kernel counts such waiting itself.
export async function quiet(end) {
    const waited = () => ['cpu', 'io'].reduce((sum, what) => sum + Number(/total=(\d+)/.exec(read(`/proc/pressure/${what}`))[1]), 0);
    let before = waited(), calm = 0;
    while (calm < 2 && now() < end) {
        await wait(200);
        const after = waited();
        calm = after - before < 20000 ? calm + 1 : 0;       // a tenth of the time
        before = after;
    }
}

// The shell was started without the screen, and only knows how to do without it after having
// had it: the bridge gives it the session for a moment. Nothing has been drawn yet.
async function settle(me) {
    let had = false, id = 0;
    const gone = new Promise(ok => {
        id = me.connect('g-properties-changed', () => {
            if (me.Active)
                had = true;
            else if (had)
                ok(true);
        });
    });
    say('u');
    const fine = await Promise.race([gone, wait(6000).then(() => false)]);
    me.disconnect(id);
    return fine;
}

// the curtain of the login screen, for extension.js to open
export const state = {curtain: null, dark: null};

// Called by the shell right before its first frame (boot/curtain.js).
export async function open(layout) {
    GLib.unsetenv('G_RESOURCE_OVERLAYS');       // meant for the shell alone, not for the apps it starts
    if (Main.sessionMode.isGreeter) {
        state.curtain = new Curtain();
        state.dark = state.curtain.dark();
        return;
    }
    const me = await LoginManager.getLoginManager().getCurrentSessionProxy();
    const alone = me.get_cached_property('Service')?.unpack() === 'gdm-autologin';
    const unseen = !me.Active && bridged() && await settle(me);
    const curtain = new Curtain(), dark = alone ? curtain.dark() : null;
    if (!alone) {
        curtain.turn(Number(/o(\d+);/.exec(bridged() ? heard() : '')?.[1] ?? setOut()));
        curtain.beam();
    }

    // straight to the desktop, already in place under the curtain
    const mode = Main.sessionMode, had = mode.hasOverview;
    mode.hasOverview = false;
    layout._startupAnimationSession = async function () {
        this.uiGroup.set({scale_x: 1, scale_y: 1, opacity: 255});
    };
    const up = new Promise(ok => {
        const id = layout.connect('startup-complete', () => {
            layout.disconnect(id);
            delete layout._startupAnimationSession;
            mode.hasOverview = had;
            ok();
        });
    });
    prepare(up, curtain, unseen).catch(e => logError(e, 'PharOS')).finally(() => {
        if (unseen)
            say('r');
        if (!alone)
            curtain.open();
        else if (GLib.get_user_name() === 'liveuser')       // the installation disc: there is nobody to greet
            curtain.openOver();
        else
            welcome(curtain, dark, me);
    });
}

// Everything heavy happens here, where nobody can see it: the desktop with all its parts, the
// layout, the pictures and the shaders of the first frames.
async function prepare(up, curtain, unseen) {
    await up;
    const end = now() + 12000;
    const wanted = global.settings.get_strv('enabled-extensions').includes(GLASS) && !global.settings.get_boolean('disable-user-extensions');
    const desktop = () => Main.extensionManager.lookup(GLASS);
    while (wanted && now() < end && !(desktop()?.state === ACTIVE && desktop().stateObj.complete))
        await wait(50);
    await quiet(end);
    // if this ever brings the shell down, the next start does without it
    const mark = GLib.build_filenamev([GLib.get_user_cache_dir(), 'pharos-rehearsal']);
    if (GLib.file_test(mark, GLib.FileTest.EXISTS)) {
        GLib.unlink(mark);
        console.warn('PharOS: the last rehearsal did not finish, skipping it');
        return;
    }
    // it keeps the graphics busy for a moment, also those of the login screen that shows the light
    if (unseen)
        await wait(untilHidden(curtain.origin));
    GLib.file_set_contents(mark, '1');
    Main.layoutManager.uiGroup.get_allocation_box();
    // the glass takes its measures before each frame; without them there is nothing to draw
    if (wanted)
        desktop()?.stateObj?._tick();
    curtain.rehearse();
    GLib.unlink(mark);
}

// Nobody is asked for a password on this computer. It is greeted all the same, with the desktop
// ready behind the picture.
function welcome(curtain, dark, me) {
    const people = AccountsService.UserManager.get_default(), user = people.get_user(GLib.get_user_name());
    const shores = curtain.shore();
    let left = false;
    const enter = () => {
        if (left)
            return;
        left = true;
        me.disconnectSignal(unlock);
        curtain.openOver();
    };
    const unlock = me.connectSignal('Unlock', enter);       // from the login screen, after "Switch User…"
    let card = null;
    curtain.add(m => {
        if (m.index !== Main.layoutManager.primaryIndex)
            return null;
        const {x, top} = places(m);
        const front = Front(m);
        card = Card(user, enter, people.has_multiple_users && people.can_switch() ? () => Gdm.goto_login_session_sync(null) : null);
        front.add_child(new St.Bin({y: top, width: x * 2, child: card}));
        return front;
    });
    curtain.hold();
    // the screen was left alone for so long that it locks: from now on that is the lock screen's affair
    Main.screenShield.connectObject('active-changed', () => Main.screenShield.active && curtain.destroy(), curtain.actor);
    shores.forEach(s => s.rise());
    const focus = () => card.button.grab_key_focus();
    curtain.fade(dark, focus);
    Main.layoutManager.connectObject('monitors-changed', focus, curtain.actor);
}
