// The lighthouse. Until its beam passes, nothing on the screen exists.
// Drawn on a 1440x900 plan, scaled to cover the monitor.
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import St from 'gi://St';

const SLOW = GLib.file_test('/etc/pharos-slow', GLib.FileTest.EXISTS) ? 15 : 1;     // the test machine
const LX = 1010, LY = 142, WATER = 676, PI = Math.PI;
const GOLD = [255 / 255, 206 / 255, 122 / 255];

// angle between "straight left of the lamp" and this pixel, 0..PI, same above and below
const COMMON = `
uniform vec2 ph_size; uniform vec2 ph_lamp; uniform float ph_k; uniform float ph_a;
float ph_phi(vec2 d) { return acos(clamp(-d.x / max(length(d), 0.001), -1.0, 1.0)); }
`;

const effect = (name, decl, code) => GObject.registerClass({GTypeName: name}, class extends Clutter.ShaderEffect {
    set(v) {
        for (const [k, a] of Object.entries(v))
            this.set_uniform_float(k, a.length, a);
        this.queue_repaint();
    }

    vfunc_get_static_snippet() {
        const s = Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, COMMON + decl, null);
        s.set_replace(code);
        return s;
    }
});

// ph_slice 0: everything the beam has passed. 1: only the strip it is on now.
const Reveal = effect('PharosReveal', 'uniform float ph_slice; uniform float ph_gain;', `
vec2 uv = cogl_tex_coord0_in.xy;
float phi = ph_phi(uv * ph_size - ph_lamp);
float open = 1.0 - smoothstep(ph_a - 0.157, ph_a + 0.157, phi);
float strip = 1.0 - smoothstep(0.0, 0.30, abs(phi - ph_a));
cogl_color_out = texture2D(cogl_sampler0, uv) * mix(open, strip, ph_slice) * ph_gain * cogl_color_in.a;
`);

// The dark picture itself, gone wherever the beam has passed: what lies under it appears.
const Veil = effect('PharosVeil', '', `
vec2 uv = cogl_tex_coord0_in.xy;
float open = 1.0 - smoothstep(ph_a - 0.157, ph_a + 0.157, ph_phi(uv * ph_size - ph_lamp));
cogl_color_out = texture2D(cogl_sampler0, uv) * (1.0 - open) * cogl_color_in.a;
`);

const Light = effect('PharosLight', `
uniform vec3 ph_gold; uniform vec4 ph_b1; uniform vec4 ph_b2; uniform vec2 ph_reach; uniform vec4 ph_mix; // front, lamp, flare, water
float ph_beam(vec2 d, vec4 b, float reach) {
  float along = dot(d, b.xy), across = abs(d.x * b.y - d.y * b.x);
  if (along < 0.0) return 0.0;
  float w = 5.0 * ph_k + along * b.z;
  float x = across / w;
  return b.w * exp(-x * x * 2.6) * (1.0 - smoothstep(0.12, 1.0, along / reach)) ;
}`, `
vec2 d = cogl_tex_coord0_in.xy * ph_size - ph_lamp;
float r = length(d), phi = ph_phi(d);
vec3 c = vec3(0.0);
float b = ph_beam(d, ph_b1, ph_reach.x) + ph_beam(d, ph_b2, ph_reach.y);
c += mix(ph_gold, vec3(1.0), clamp(1.0 - r / (520.0 * ph_k), 0.0, 1.0) * 0.6) * b;
float t = phi - ph_a;
float front = t > 0.0 ? 1.0 - smoothstep(0.0, 0.2, t) : 1.0 - smoothstep(0.0, 0.62, -t);
c += mix(ph_gold, vec3(1.0), 0.05) * front * front * 0.5 * ph_mix.x;
float R = (90.0 + 700.0 * ph_mix.z) * ph_k, g = clamp(1.0 - r / R, 0.0, 1.0);
c += mix(ph_gold, vec3(1.0), g * g) * g * g * g * ph_mix.y;
c += (fract(sin(dot(d, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 200.0 * step(0.004, c.r);
if (cogl_tex_coord0_in.y * ph_size.y > ph_mix.w) c = vec3(0.0);
cogl_color_out = vec4(clamp(c, 0.0, 1.0), 0.0) * cogl_color_in.a;
`);

// a beam of the lamp seen from the shore: direction, spread and how far it shows
function project(th) {
    const VX = 860, VY = 600, Z = 900, dx = -Math.cos(th), dz = Math.sin(th);
    let e = null;
    for (let i = 1; i <= 22; i++) {
        const t = i / 22 * 1500, k = 1 - t * dz / Z;
        if (k < 0.13)
            break;
        e = [VX + (LX + t * dx - VX) / k - LX, VY + (LY + t * 0.02 - VY) / k - LY, (5 + t * 0.062) / k];
    }
    const len = Math.hypot(e[0], e[1]) || 1, dir = [e[0] / len, e[1] / len], reach = Math.max(260, len);
    // near: how far it shows on the boot screen, whose pictures are smaller
    const near = Math.min(reach, 500 / Math.max(Math.abs(dir[0]), 0.001), dir[1] > 0.001 ? 290 / dir[1] : 1e9);
    return {dir, spread: Math.min(0.5, e[2] / len), reach, near};
}

const soft = x => (x = Math.max(0, Math.min(1, x)), x * x * (3 - 2 * x));

export class Scene {
    // bare: only the dark tower, laid over something that is to be revealed
    constructor(dir, monitor, {bare = false} = {}) {
        this._bare = bare;
        const {width: W, height: H} = monitor;
        const k = this.k = Math.max(W / 1440, H / 900), ox = (W - 1440 * k) / 2;
        this.lamp = [ox + LX * k, LY * k];
        this.size = [W, H];
        const url = n => `url("file://${dir.get_child('img').get_child(n).get_path()}")`;
        const sf = St.ThemeContext.get_for_stage(global.stage).scale_factor, px = v => `${(v / sf).toFixed(2)}px`;
        const full = n => `background-image: ${url(n)}; background-size: ${px(1440 * k)} ${px(900 * k)}; background-position: ${px(ox)} 0;`;

        this.actor = new St.Widget({name: 'pharosScene', reactive: false, layout_manager: new Clutter.FixedLayout(), clip_to_allocation: true, style: 'background-color: #000;'});
        this.actor.set_size(W, H);
        const sea = new St.Widget({layout_manager: new Clutter.FixedLayout(), clip_to_allocation: true});
        sea.set_size(W, WATER * k);
        this._tower = new St.Widget({style: `background-image: ${url('tower.png')}; background-size: ${px(580 * k)} ${px(676 * k)};`});
        this._tower.set_size(580 * k, 676 * k);
        this._tower.set_position(ox + 720 * k, 0);
        sea.add_child(this._tower);
        this.actor.add_child(sea);
        this._lit = new St.Widget({style: full('lit.jpg'), visible: false});
        this._lit.set_size(W, H);
        this.actor.add_child(this._lit);
        this._idle = new St.Widget({style: full('idle.jpg'), opacity: 0});
        this._idle.set_size(W, H);
        this.actor.add_child(this._idle);
        // sits above the interface
        this.light = new St.Widget({name: 'pharosLight', reactive: false, visible: false});
        this.light.set_size(W, H);
        Shell.util_set_hidden_from_pick(this.light, true);
        this.playing = false;
        this.actor.connect('destroy', () => {
            this._stop();
            this.light.destroy();
        });
        this.still();
    }

    now() {
        return GLib.get_monotonic_time() / 1000;
    }

    // the lamp as seen from inside an actor's own picture
    _where(actor, effect) {
        const [w, h] = actor.get_size(), [ok, tw, th] = effect.get_target_size();
        const [x, y] = actor.get_transformed_position(), [sx, sy] = this.actor.get_transformed_position();
        const W = ok && tw ? tw : w, H = ok && th ? th : h;
        return {
            ph_size: [Math.max(1, W), Math.max(1, H)],
            ph_lamp: [this.lamp[0] - (x - sx) + (W - w) / 2, this.lamp[1] - (y - sy) + (H - h) / 2],
        };
    }

    // finished picture, nothing running
    still() {
        this._stop();
        this._tower.translation_y = 0;
        this._idle.remove_all_transitions();
        this._idle.opacity = 255;
        this.light.hide();
        this.shown = true;
        if (this._bare)
            this.actor.hide();
    }

    // Lights out, softly, for the program that draws next: the tower and its glowing lamp stay.
    rest() {
        this.play({rise: false, calm: true, ready: () => false, fade: 450, pulse: false});
    }

    // The lights go down and the beams come up, turning by the clock, for as long as it takes.
    turn() {
        this.play({rise: false, join: true, ready: () => false, fade: 450});
    }

    _stop() {
        if (this._guard)
            GLib.source_remove(this._guard);
        this._guard = 0;
        this._clock?.stop();
        this._clock = null;
        this.live = false;
        for (const [a, e] of this._fx ?? [])
            a.remove_effect(e);
        this._fx = [];
        this._lit.visible = false;
        this.light.clear_effects();
        this.playing = false;
    }

    // rise: bring the tower out of the sea first. ready(): the interface may be shown.
    // ui: the actors that must stay unseen until the beam reaches them.
    play({rise = true, ui = [], ready = () => true, each = null, start = PI, speed = 1, done = null, calm = false, fade = 0, pulse = true, join = false} = {}) {
        this._stop();
        this.playing = true;
        this.shown = false;
        const base = {ph_size: this.size, ph_lamp: this.lamp, ph_k: [this.k]};
        let veil = null;
        if (this._bare) {
            veil = new Veil();
            this.actor.add_effect(veil);
            this._fx.push([this.actor, veil]);
        }
        const covers = [this._lit, ...ui].map(a => {
            const e = new Reveal();
            a.add_effect(e);
            this._fx.push([a, e]);
            e.set({...base, ph_a: [-1], ph_slice: [0], ph_gain: [0]});
            return [a, e];
        });
        const light = new Light();
        this.light.add_effect(light);
        this.light.show();
        this._idle.remove_all_transitions();
        if (fade)
            this._idle.ease({opacity: 0, duration: fade, mode: Clutter.AnimationMode.EASE_IN_OUT_QUAD});
        else
            this._idle.opacity = 0;
        this._lit.visible = !this._bare;
        // calm: the lamp only glows, exactly as the picture before left it, until everything
        // is ready and the computer has caught its breath. Then one unbroken turn.
        let resting = calm, steady = 0, born = 0, since = 0, worst = 0;
        const RISE = rise ? 1900 : 1, W = PI * 2 / 2200;
        let last = this.now(), t = 0, th = start, going = false, end = 0;
        const clock = this._clock = new Clutter.Timeline({actor: this.actor, duration: 1000, repeat_count: -1});
        // join: take over from the boot screen in full flight. Both read the angle off the
        // same clock and look the same, so nobody can tell when one became the other.
        let begun = 0, pace = 1;
        const frame = this._frame = () => {
            const now = this.now(), dt = Math.min(50, now - last);
            if (born && !end)
                worst = Math.max(worst, now - last);
            const prev = last;
            last = now;
            t += dt;
            each?.();
            if (resting) {
                steady = now - prev < 45 ? steady + 1 : 0;
                if (ready())
                    since ||= now;
                if (since && (steady > 3 || now - since > 700)) {
                    resting = false;
                    console.log(`PharOS: the light opens after ${Math.round(t)} ms`);
                    born = now;
                }
            }
            if (join && !going)
                th = now % 1100 / 1100 * PI;
            const wake = resting ? 0 : calm ? soft((now - born) / 650) : join && fade ? soft(t / fade) : 1;
            const p = rise ? Math.min(1, t / RISE) : 1, up = Math.pow(1 - p, 3) * 536;
            this._tower.translation_y = up * this.k;
            const on = rise ? Math.min(1, 0.25 + t / 500) : wake;
            const a = (th % (2 * PI) + 2 * PI) % (2 * PI), ahead = a > 0 && a < PI && (t > 60 || join) && !resting;
            // a pass only counts as the reveal if it can be shown from its very beginning
            if (!going && ahead && a < 0.35 && p > 0.6 && ready() && this._veiled === undefined) {
                going = true;
                begun = now;
                if (join) {
                    born = now;
                    console.log(`PharOS: the light is with the desktop, ${Math.round(t)} ms turned together`);
                }
            }
            if (going)
                pace += (0.68 - pace) * Math.min(1, dt / 260);
            const m = !join ? 1 : going ? soft((now - begun) / 450) : 0;
            th += dt * speed * W * (join ? 1 : wake) * pace * (rise ? Math.min(1, 0.55 + t / 1400) : 1);
            // while it waits the lamp breathes, so the picture is never a dead one
            const breath = resting && pulse ? (1 - Math.cos(t / 1600 * PI)) / 2 : on;
            this._glow = (this._glow ?? 0) + (breath - (this._glow ?? 0)) * Math.min(1, dt / 160);
            const lamp = [this.lamp[0], this.lamp[1] + up * this.k];
            let k = 1, front = 0, slice = [0, 0];
            if (going && !end) {
                front = Math.min(1, a * 4) * Math.min(1, (PI - a) * 1.6) * (join ? soft((now - begun) / 260) : 1);
                slice = [0, 1];
                if (a > PI - 0.16 || !ahead) {
                    end = now;
                    if (!this._bare)
                        this._idle.ease({opacity: 255, duration: 700, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
                }
            } else if (!end && ahead && !join) {
                front = 0.55 * Math.sin(a);
                slice = [1, 0.75 * Math.sin(a)];
            }
            if (end) {
                k = Math.max(0, 1 - (now - end) / 700);
                slice = [0, 1];
            }
            covers.forEach(([a_, e], i) => e.set({
                ...this._where(a_, e), ph_a: [end ? 9 : a], ph_slice: [slice[0]], ph_gain: [slice[0] && i ? 0 : slice[1]],
            }));
            veil?.set({...this._where(this.actor, veil), ph_a: [end ? 9 : this._veiled ? 1.5 : going ? a : -1]});
            const f = join && !going ? 0 : Math.pow(Math.max(0, Math.sin(a)), 14), b1 = project(th), b2 = project(th + PI);
            light.set({
                ...base, ph_lamp: lamp, ph_a: [a], ph_gold: GOLD,
                ph_b1: [...b1.dir, b1.spread, (0.85 + 0.30 * m) * on * k], ph_b2: [...b2.dir, b2.spread, (0.85 - 0.15 * m) * on * k],
                ph_reach: [b1, b2].map(b => (b.near + (b.reach - b.near) * m) * this.k),
                ph_mix: [front, (calm ? 0.8 + 0.2 * this._glow : join ? 0.8 + 0.2 * m : 0.5 + 0.5 * on) * k, f * on * k, up > 0.5 ? WATER * this.k : this.size[1] + 1],
            });
            if (end && k === 0) {
                this.still();
                console.log(`PharOS: screen is open, longest frame ${Math.round(worst)} ms`);
                done?.();
            }
        };
        // whatever happens, nobody is left in front of a dark screen
        let first = true;
        clock.connect('new-frame', () => {
            if (first) {
                first = false;
                this.live = true;
                if (join)
                    console.log(`PharOS: first frame of the scene, angle ${Math.round(this.now() % 1100 / 1100 * 180)}`);
            }
            try {
                frame();
            } catch (e) {
                logError(e, 'PharOS');
                this.still();
                done?.();
            }
        });
        this._guard = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, (join ? 45 : 14) * SLOW, () => {
            this._guard = 0;
            this.still();
            done?.();
            return GLib.SOURCE_REMOVE;
        });
        clock.start();
    }

    // one frame by hand, so that its pictures and shaders are ready before anybody looks
    rehearse(step) {
        this._veiled = step === 1;
        this._frame?.();
        this._veiled = undefined;
    }

    destroy() {
        this.actor.destroy();
    }
}
