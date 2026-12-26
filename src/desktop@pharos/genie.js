// Minimised windows are drawn into their dock icon through a narrowing neck, and
// come back the same way.
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {ownPicture, privacy} from './util.js';

const DURATION = 400, TYPES = [Meta.WindowType.NORMAL, Meta.WindowType.DIALOG, Meta.WindowType.MODAL_DIALOG];

const soft = x => (x = Math.max(0, Math.min(1, x)), x * x * (3 - 2 * x));

// Works backwards: for every point of the canvas, which point of the window has come to lie
// there. "a" runs from the far edge of the window towards the dock, "b" across it.
const Neck = GObject.registerClass({GTypeName: 'PharosGenie'}, class extends Clutter.ShaderEffect {
    set(v) {
        for (const [k, a] of Object.entries(v))
            this.set_uniform_float(k, a.length, a);
        this.queue_repaint();
    }

    vfunc_get_static_snippet() {
        const s = Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, `
uniform vec2 ph_size; uniform vec4 ph_win; uniform vec4 ph_icon; uniform vec2 ph_side; uniform vec3 ph_now;
`, null);
        s.set_replace(`
vec2 p = cogl_tex_coord0_in.xy * ph_size - ph_win.xy;
bool flat_ = ph_side.x > 0.5, back = ph_side.y > 0.5;
float len = flat_ ? ph_win.z : ph_win.w, across = flat_ ? ph_win.w : ph_win.z;
float a = flat_ ? p.x : p.y, b = flat_ ? p.y : p.x;
float ia = flat_ ? ph_icon.x : ph_icon.y, ib = flat_ ? ph_icon.y : ph_icon.x;
float il = flat_ ? ph_icon.z : ph_icon.w, iw = flat_ ? ph_icon.w : ph_icon.z;
if (back) { a = len - a; ia = len - ia - il; }
float gate = ia + il * 0.72;
float c = smoothstep(0.0, max(1.0, ia), a) * ph_now.x;
float w = mix(across, iw, c), u = (b - mix(0.0, ib, c)) / w;
float s = a - ph_now.y * gate;
vec4 col = vec4(0.0);
if (a <= gate && s >= 0.0 && s <= len && u >= 0.0 && u <= 1.0) {
  float along = back ? len - s : s;
  vec2 q = flat_ ? vec2(along, u * across) : vec2(u * across, along);
  col = texture2D(cogl_sampler0, (q + ph_win.xy) / ph_size);
}
cogl_color_out = col * ph_now.z * cogl_color_in.a;
`);
        return s;
    }
});

export class Genie {
    constructor(dock) {
        this._dock = dock;
        this._running = new Map();
        const wm = this._wm = global.window_manager;
        // the shell's own animations step aside while ours are in charge
        this._stock = ['minimize', 'unminimize'].map(signalId => GObject.signal_handler_find(wm, {signalId})).filter(id => id);
        for (const id of this._stock)
            GObject.signal_handler_block(wm, id);
        this._ids = [
            wm.connect('minimize', (_w, actor) => this._start(actor, true)),
            wm.connect('unminimize', (_w, actor) => this._start(actor, false)),
            wm.connect('kill-window-effects', (_w, actor) => this._running.get(actor)?.()),
            wm.connect('destroy', (_w, actor) => this._running.get(actor)?.()),
        ];
        this.quiet = false;     // hiding an app is quick and plain, not an animation
    }

    _start(actor, down) {
        const win = actor.meta_window, [known, icon] = win.get_icon_geometry();
        const plain = this.quiet || !known || !Main.wm._shouldAnimateActor(actor, TYPES) || win.is_monitor_sized();
        const finish = () => (down ? this._wm.completed_minimize(actor) : this._wm.completed_unminimize(actor));
        this._running.get(actor)?.();
        if (this.quiet) {
            finish();
            return;
        }
        if (plain) {
            Main.wm[down ? '_minimizeWindow' : '_unminimizeWindow'](this._wm, actor);
            return;
        }
        if (!down)
            actor.show();
        // a picture of the window does the moving; the window itself is out of the way at once
        const box = actor.meta_window.get_buffer_rect(), pad = 4;
        const content = ownPicture(() => actor.paint_to_content(null));
        if (!content) {
            finish();
            return;
        }
        const x0 = Math.min(box.x, icon.x) - pad, y0 = Math.min(box.y, icon.y) - pad;
        const x1 = Math.max(box.x + box.width, icon.x + icon.width) + pad, y1 = Math.max(box.y + box.height, icon.y + icon.height) + pad;
        const canvas = new St.Widget({name: 'pharosGenie', reactive: false, x: x0, y: y0, width: x1 - x0, height: y1 - y0});
        const picture = new Clutter.Actor({content, x: box.x - x0, y: box.y - y0, width: box.width, height: box.height});
        canvas.add_child(picture);
        privacy()?.like?.(picture, actor);
        const neck = new Neck(), side = this._dock.position;
        canvas.add_effect(neck);
        const show = p => neck.set({
            ph_size: [x1 - x0, y1 - y0], ph_win: [box.x - x0, box.y - y0, box.width, box.height],
            ph_icon: [icon.x - box.x, icon.y - box.y, icon.width, icon.height],
            ph_side: [side === 'bottom' ? 0 : 1, side === 'left' ? 1 : 0],
            ph_now: [soft(p / 0.42), soft((p - 0.16) / 0.84), 1 - soft((p - 0.92) / 0.08)],
        });
        show(down ? 0 : 1);
        Main.layoutManager.uiGroup.insert_child_above(canvas, global.window_group);
        if (down)
            finish();
        else
            actor.opacity = 0;
        const clock = new Clutter.Timeline({actor: canvas, duration: DURATION});
        const done = () => {
            if (!this._running.delete(actor))
                return;
            clock.stop();
            canvas.destroy();
            if (!down) {
                actor.opacity = 255;
                finish();
            }
        };
        clock.connect('new-frame', () => show(down ? clock.get_progress() : 1 - clock.get_progress()));
        clock.connect('completed', done);
        this._running.set(actor, done);
        clock.start();
    }

    destroy() {
        for (const done of [...this._running.values()])
            done();
        for (const id of this._ids)
            this._wm.disconnect(id);
        for (const id of this._stock)
            GObject.signal_handler_unblock(this._wm, id);
    }
}
