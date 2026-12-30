// What covers the screen until everything under it is ready: first black, which follows
// the name on the boot screen, then the login screen, at last the wallpaper, which the light of that picture uncovers, until the desktop is complete.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Mtk from 'gi://Mtk';
import St from 'gi://St';

import * as LoginManager from 'resource:///org/gnome/shell/misc/loginManager.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {Front} from './front.js';
import {Beam, Pass} from './scene.js';
import {wallpaper} from './wall.js';

// Between the login screen and the desktop (see boot/bridge): s = a session starts, l = the screen
// stays here meanwhile, b = the light has uncovered the wallpaper, r = the desktop is ready, h = it has the screen, numbers = the pointer.
const TALK = '/run/pharos/state', PAUSE = '/usr/local/libexec/pharos/pause', GLASS = 'desktop@pharos', ACTIVE = 1, FADE = 250;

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

// the next picture is on its way to the screen
const painted = () => new Promise(ok => {
    global.stage.queue_redraw();
    const id = global.stage.connect('after-paint', () => {
        global.stage.disconnect(id);
        GLib.idle_add_once(GLib.PRIORITY_DEFAULT, ok);
    });
});
const paint = () => {
    const {width, height} = global.stage;
    global.stage.paint_to_content(new Mtk.Rectangle({x: 0, y: 0, width, height}), 1, null, Clutter.PaintFlag.NO_CURSORS);
};

// A session starts: does the bridge keep the screen here? It answers at once.
export async function stay() {
    say('s');
    for (let i = 0; i < 30 && !heard().includes('l'); i++)
        await wait(10);
    return heard().includes('l');
}

// The pointer of the login screen, with the whole width and height and the pixels in a unit, and how the desktop puts its
// own there. A hidden one is not told.
export const sayPointer = () => {
    if (!global.backend.get_cursor_tracker().get_pointer_visible())
        return;
    const [x, y] = global.get_pointer();
    say(` ${[x, y, global.stage.width, global.stage.height, global.display.get_monitor_scale(global.display.get_current_monitor())]}`);
};
const placePointer = (said, put) => {
    const place = said.match(/[\d.,]{9,}/g)?.at(-1);
    if (!place)
        return;
    const [x, y, width, height] = place.split(',');
    put(Math.round(x / width * global.stage.width), Math.round(y / height * global.stage.height));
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

    // The wallpaper of an account, unseen: only what has been drawn once is ready to be shown without a stop. Reactive it
    // keeps clicks from what lies under it, and the pointer over it is the usual one; without its word there is none.
    wall(uid, reactive = false) {
        const style = wallpaper(uid);
        const layer = this.add(m => {
            const picture = new St.Widget({style, reactive, width: m.width, height: m.height});
            if (reactive)
                picture.set_cursor_type(Clutter.CursorType.DEFAULT);
            return picture;
        });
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

// Nothing in the shell itself takes long any more: it answers every 10 ms.
async function calm(end) {
    let last = now();
    for (let quick = 0; quick < 15 && last < end;) {
        await wait(10);
        quick = now() - last < 20 ? quick + 1 : 0;
        last = now();
    }
}

// Started without the screen: everything loads behind the login screen, whose pointer ours follows, and the bridge hands
// over once. The answer: what brings the desktop its screen, and tells whether the light has uncovered the wallpaper by then.
function behind(me) {
    Gio.io_modules_scan_all_in_directory(PAUSE);
    // Mutter shows a pointer only once a mouse has moved
    const mouse = global.stage.context.get_backend().get_default_seat().create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    // and gives it to the graphics card only once, so not before there is one
    const tracker = global.backend.get_cursor_tracker();
    tracker.inhibit_cursor_visibility();
    let lit = false;
    const listen = () => {
        const said = heard();
        if (!said)
            talk.cancel();      // the bridge is through
        lit ||= said.includes('b');
        placePointer(said, (x, y) => mouse.notify_absolute_motion(GLib.get_monotonic_time(), x, y));
    };
    const talk = Gio.File.new_for_path(TALK).monitor_file(Gio.FileMonitorFlags.NONE, null);
    talk.set_rate_limit(0);
    talk.connect('changed', listen);
    listen();
    return async () => {
        let id = 0;
        const given = new Promise(ok => {
            const look = () => {
                if (!me.Active)
                    return;
                listen();
                ok();
            };
            id = me.connect('g-properties-changed', look);
            look();             // the bridge does not wait for ever
        });
        say('r');
        await Promise.race([given, wait(8000)]);
        me.disconnect(id);
        tracker.uninhibit_cursor_visibility();
        say('h');
        return lit;
    };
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
    const curtain = new Curtain();
    const take = !me.Active && bridged() && behind(me);
    // what is seen first when the screen comes: the wallpaper of the login screen, from which the desktop comes out
    const wall = take && curtain.wall(new Gio.Credentials().get_unix_user(), true);
    if (wall)
        wall.box.opacity = 255;
    const dark = alone && curtain.dark();
    if (!take && !alone)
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
    prepare(up, curtain).catch(failed).then(async () => {
        if (take) {
            // The first picture is the wallpaper alone: it comes at once, and the pointer with it. What lies under it may take its time.
            const desktop = Main.layoutManager.uiGroup;
            desktop.opacity = 0;
            await calm(now() + 3000);
            const lit = await take();
            await painted();
            desktop.opacity = 255;
            await painted();
            if (lit) {
                curtain.fade(wall, 350, () => curtain.destroy());
                return;
            }
            curtain.beam();
            curtain.drop(wall);
        }
        if (alone)
            curtain.openOver(() => curtain.drop(dark));
        else
            curtain.open();
    }).catch(e => {
        failed(e);
        Main.layoutManager.uiGroup.opacity = 255;
        curtain.destroy();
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
