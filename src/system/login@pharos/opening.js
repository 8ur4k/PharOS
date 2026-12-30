// What covers the screen until everything under it is ready: first black, which follows
// the name on the boot screen, then the login screen, at last the wallpaper, which the light of that picture uncovers, until the desktop is complete.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Mtk from 'gi://Mtk';
import St from 'gi://St';

import * as LoginManager from 'resource:///org/gnome/shell/misc/loginManager.js';
import * as Background from 'resource:///org/gnome/shell/ui/background.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {Front} from './front.js';
import {Beam, Pass} from './scene.js';
import {wallpaper} from './wall.js';

// Between the login screen and the desktop (see boot/bridge): s = a session starts, u = the desktop
// shell is up, b = the light has uncovered the wallpaper, h = it had the screen for a moment, r = it is ready, numbers = the pointer.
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

const paint = () => {
    const {width, height} = global.stage;
    global.stage.paint_to_content(new Mtk.Rectangle({x: 0, y: 0, width, height}), 1, null, Clutter.PaintFlag.NO_CURSORS);
};

// The pointer of the login screen, as parts of the whole width and height, and how the desktop puts its own there.
export const sayPointer = () => {
    const [x, y] = global.get_pointer();
    say(` ${(x / global.stage.width).toFixed(5)},${(y / global.stage.height).toFixed(5)}`);
};
const placePointer = () => {
    const [x, y] = heard().match(/[\d.]+,[\d.]+/g).at(-1).split(',');
    global.stage.context.get_backend().get_default_seat().warp_pointer(Math.round(x * global.stage.width), Math.round(y * global.stage.height));
};

// Lies over everything, on every monitor.
export class Curtain {
    constructor() {
        this.actor = new Clutter.Actor({name: 'pharosOpening'});
        this._layers = [];
        this._beams = [];
        global.stage.add_child(this.actor);
        // the pictures are cut to the monitors, so another monitor needs others
        Main.layoutManager.connectObject('monitors-changed', () => {
            this._layers.forEach(l => this._fill(l));
        }, this.actor);
        this.actor.connect('destroy', () => {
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

    drop(layer) {
        this._layers = this._layers.filter(l => l !== layer);
        layer.box.destroy();
    }

    // The name on the boot screen is not shown a second time: the screen goes dark for a moment when it changes hands.
    dark() {
        return this.add(m => new St.Widget({style: 'background-color: #000;', reactive: true, width: m.width, height: m.height}));
    }

    // the dark or the wallpaper goes, from above whatever has come since
    fade(layer, duration, then) {
        this.actor.set_child_above_sibling(layer.box, null);
        layer.box.ease({
            opacity: 0, duration, mode: Clutter.AnimationMode.EASE_IN_OUT_QUAD,
            onComplete: () => {
                this.drop(layer);
                then();
            },
        });
    }

    // The login screen without its questions, its light at rest. It comes up over whatever
    // there was; then() runs once nothing else can be seen.
    beam(then = null) {
        const layer = this.add(m => {
            const beam = new Beam(m);
            if (m.index === Main.layoutManager.primaryIndex)
                beam.scene.add_child(Front(m));
            this._beams[m.index] = beam;
            beam.actor.connect('destroy', () => {
                if (this._beams[m.index] === beam)
                    delete this._beams[m.index];
            });
            return beam.actor;
        });
        if (!then)
            return layer;
        // as one picture: where it is the same as what lies under it, nothing changes
        layer.box.set({opacity: 0, offscreen_redirect: Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY});
        layer.box.ease({
            opacity: 255, duration: FADE, mode: Clutter.AnimationMode.EASE_IN_OUT_QUAD,
            onComplete: then,
        });
        return layer;
    }

    // the light sets out and opens the screen
    open(done = () => this.destroy()) {
        new Pass(this.actor, () => this._beams, done);
    }

    // Straight on to the opening. under(): puts the desktop in its place; nothing moves until that is done.
    openOver(under) {
        this.beam(() => {
            under();
            GLib.idle_add_once(GLib.PRIORITY_LOW, () => this.open());
        });
    }

    // The wallpaper of an account, unseen: only what has been drawn once is ready to be shown without a stop.
    wall(uid) {
        const style = wallpaper(uid);
        const layer = this.add(m => new St.Widget({style, width: m.width, height: m.height}));
        layer.box.opacity = 0;
        return layer;
    }

    warm(layer) {
        layer.box.opacity = 255;
        paint();
        layer.box.opacity = 0;
    }

    // the shaders and pictures of the light are made ready before anybody looks
    rehearse() {
        if (this._beams.length) {
            this._beams.forEach(b => b.rehearse(paint));
            return;
        }
        for (const m of Main.layoutManager.monitors) {
            const beam = new Beam(m);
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

// resolves as soon as test(whether the session has the screen) is true, or with false when it takes too long
function session(me, test, ms) {
    let id = 0;
    const seen = new Promise(ok => {
        id = me.connect('g-properties-changed', () => test(me.Active) && ok(true));
    });
    return Promise.race([seen, wait(ms).then(() => false)]).finally(() => me.disconnect(id));
}

// The shell was started without the screen, and only knows how to do without it after having
// had it: the bridge gives it the session for a moment. Nothing has been drawn yet.
async function settle(me) {
    let had = false;
    const gone = session(me, active => {
        if (active && !had) {
            had = true;
            say('h');
        }
        return had && !active;
    }, 6000);
    placePointer();
    say('u');
    return gone;
}

// asks for the screen and waits for it
function ask(me) {
    const given = session(me, active => active, 3000);
    placePointer();
    say('r');
    return given;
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
    // the installation disc: there is nobody to greet
    const alone = me.get_cached_property('Service')?.unpack() === 'gdm-autologin';
    const unseen = !me.Active && bridged() && await settle(me);
    const curtain = new Curtain();
    // what can be seen by now: the wallpaper, from which the rest of the desktop comes out
    const wall = unseen && heard().includes('b') && curtain.add(m => {
        const a = new Clutter.Actor({width: m.width, height: m.height, reactive: true});
        const manager = new Background.BackgroundManager({container: a, monitorIndex: m.index, controlPosition: false});
        a.connect('destroy', () => manager.destroy());
        return a;
    });
    const dark = alone && curtain.dark();
    if (!wall && !alone)
        curtain.beam();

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
    const failed = e => logError(e, 'PharOS');
    prepare(up, curtain).catch(failed).then(() => unseen && ask(me)).catch(failed).finally(() => {
        if (wall)
            curtain.fade(wall, 350, () => curtain.destroy());
        else if (alone)
            curtain.openOver(() => curtain.drop(dark));
        else
            curtain.open();
    });
}

// Everything heavy happens here, where nobody can see it: the desktop with all its parts, the
// layout, the pictures and the shaders of the first frames.
async function prepare(up, curtain) {
    await up;
    const end = now() + 12000;
    const wanted = global.settings.get_strv('enabled-extensions').includes(GLASS) && !global.settings.get_boolean('disable-user-extensions');
    const desktop = () => Main.extensionManager.lookup(GLASS);
    while (wanted && now() < end && !(desktop()?.state === ACTIVE && desktop().stateObj.complete))
        await wait(50);
    // if this ever brings the shell down, the next start does without it
    const mark = GLib.build_filenamev([GLib.get_user_cache_dir(), 'pharos-rehearsal']);
    if (GLib.file_test(mark, GLib.FileTest.EXISTS)) {
        GLib.unlink(mark);
        console.warn('PharOS: the last rehearsal did not finish, skipping it');
        return;
    }
    GLib.file_set_contents(mark, '1');
    Main.layoutManager.uiGroup.get_allocation_box();
    // the glass takes its measures before each frame; without them there is nothing to draw
    if (wanted)
        desktop()?.stateObj?._tick();
    curtain.rehearse();
    GLib.unlink(mark);
}
