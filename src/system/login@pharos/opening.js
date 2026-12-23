// The desktop gets ready out of sight while the boot screen goes on turning its light
// (see boot/bridge). Once it is complete it takes the screen in the middle of a turn, at the same
// angle, and the light simply goes on and opens it.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Mtk from 'gi://Mtk';

import * as LoginManager from 'resource:///org/gnome/shell/misc/loginManager.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {Scene} from './scene.js';

// whether this shell is getting ready out of sight
export const state = {unseen: false};
export const bridged = () => GLib.file_test(BRIDGE, GLib.FileTest.EXISTS);

const TALK = '/run/pharos/state', BRIDGE = '/run/pharos/bridge';
const SLOW = GLib.file_test('/etc/pharos-slow', GLib.FileTest.EXISTS) ? 15 : 1;     // the test machine
const GLASS = 'desktop@pharos', ACTIVE = 1;

const wait = ms => new Promise(ok => GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, ms, ok));

export const say = what => {
    const out = Gio.File.new_for_path(TALK).append_to(Gio.FileCreateFlags.NONE, null);
    out.write_all(new TextEncoder().encode(what), null);
    out.close(null);
};

// The shell was started without the screen, and only knows how to do without it after having
// had it: the bridge gives it the session for a moment. Nothing has been drawn yet.
async function settle() {
    const me = await LoginManager.getLoginManager().getCurrentSessionProxy();
    if (!me || me.Active)
        return false;
    let had = false, id = 0;
    const gone = new Promise(ok => {
        id = me.connect('g-properties-changed', () => {
            if (me.Active)
                had = true;
            else if (had)
                ok(true);
        });
    });
    say('1');
    const fine = await Promise.race([gone, wait(SLOW * 3000).then(() => false)]);
    me.disconnect(id);
    return fine;
}

export async function open(layout) {
    GLib.unsetenv('G_RESOURCE_OVERLAYS');       // meant for the shell alone, not for the apps it starts
    let unseen = false;
    if (bridged()) {
        try {
            unseen = await settle();
        } catch (e) {
            logError(e, 'PharOS');
        }
        console.log(`PharOS: ${Main.sessionMode.isGreeter ? 'login screen' : 'desktop'} is getting ready ${unseen ? 'out of sight' : 'on screen'}`);
    }
    state.unseen = unseen;
    if (Main.sessionMode.isGreeter)
        return;         // the login screen has a scene of its own (extension.js)
    const dir = Gio.File.new_for_uri(import.meta.url).get_parent();
    const box = new Clutter.Actor({name: 'pharosOpening'});
    const scenes = layout.monitors.map(m => {
        const s = new Scene(dir, m, {bare: true});
        s.actor.set_position(m.x, m.y);
        s.actor.show();
        s.light.set_position(m.x, m.y);
        box.add_child(s.actor);
        box.add_child(s.light);
        return s;
    });
    global.stage.add_child(box);

    // straight to the desktop, already in place under the dark
    const mode = Main.sessionMode, had = mode.hasOverview;
    mode.hasOverview = false;
    layout._startupAnimationSession = async function () {
        this.uiGroup.set({scale_x: 1, scale_y: 1, opacity: 255});
    };
    let up = false;
    const id = layout.connect('startup-complete', () => {
        layout.disconnect(id);
        delete layout._startupAnimationSession;
        mode.hasOverview = had;
        up = true;
    });

    const t0 = GLib.get_monotonic_time();
    const ready = () => {
        if (!up)
            return false;
        const late = GLib.get_monotonic_time() - t0 > 5e6 * SLOW;
        const wanted = global.settings.get_strv('enabled-extensions').includes(GLASS) &&
            !global.settings.get_boolean('disable-user-extensions');
        return late || !wanted || Main.extensionManager.lookup(GLASS)?.state === ACTIVE;
    };
    let left = scenes.length;
    for (const s of scenes) {
        s.play({rise: false, calm: !unseen, join: unseen, start: -0.7, ready, done: () => {
            if (--left <= 0)
                box.destroy();
        }});
    }
    if (unseen)
        rehearse(ready, scenes).catch(e => logError(e, 'PharOS')).finally(() => say('3'));
}

// Everything heavy happens here, where nobody can see it: the layout, the pictures and the
// shaders of the first frames.
async function rehearse(ready, scenes) {
    // if this ever brings the shell down, the next start does without it
    const mark = GLib.build_filenamev([GLib.get_user_cache_dir(), 'pharos-rehearsal']);
    if (GLib.file_test(mark, GLib.FileTest.EXISTS)) {
        GLib.unlink(mark);
        console.warn('PharOS: the last rehearsal did not finish, skipping it');
        for (let i = 0; i < 250 * SLOW && !ready(); i++)
            await wait(20);
        return;
    }
    GLib.file_set_contents(mark, '1');
    for (let i = 0; i < 250 * SLOW && !ready(); i++)
        await wait(20);
    for (let i = 0; i < 2; i++) {
        Main.layoutManager.uiGroup.get_allocation_box();
        // the glass takes its measures before each frame; without them there is nothing to draw
        Main.extensionManager.lookup(GLASS)?.stateObj?._tick?.();
        for (const s of scenes)
            s.rehearse(i);
        global.stage.paint_to_content(new Mtk.Rectangle({x: 0, y: 0, width: global.stage.width, height: global.stage.height}),
            1, null, Clutter.PaintFlag.NO_CURSORS);
        await wait(30);
    }
    // whatever is still queued gets its turn before the screen is ours
    await new Promise(ok => GLib.idle_add_once(GLib.PRIORITY_LOW, ok));
    GLib.unlink(mark);
    console.log('PharOS: desktop is ready and asks for the screen');
}
