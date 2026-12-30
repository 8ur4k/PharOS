// The lighthouse: the shore behind the login and lock screens, and its light, which opens the desktop.
// Drawn on a 1440x900 plan, scaled to cover the monitor.
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

const LX = 1010, LY = 142, HILL = 605, PI = Math.PI;
const GLOW = 90;         // how far the lamp shines when it does not shine at us
const GOLD = [255 / 255, 206 / 255, 122 / 255];
const IMG = Gio.File.new_for_uri(import.meta.url).get_parent().get_child('img');

// One turn of the light, in ms. In the first half it passes in front, from left to right; behind the tower it goes out.
const PERIOD = 3600;
// The left one of the two beams in the resting picture is where the light sets out from, and how long
// it takes to get up to speed.
const REST = -0.0264, START = 700;
// A frame that comes late holds the light up, or the picture would jump.
const LATE = 34;

// angle between "straight left of the lamp" and this pixel, 0..PI, same above and below
const COMMON = `
uniform vec2 ph_size; uniform vec2 ph_lamp; uniform float ph_a;
float ph_phi(vec2 d) { return acos(clamp(-d.x / max(length(d), 0.001), -1.0, 1.0)); }
`;

const effect = (name, decl, code) => GObject.registerClass({GTypeName: name}, class extends Clutter.ShaderEffect {
    // values measured from the lamp, which stands at a place of the actor
    put(lamp, values) {
        // The picture an effect works on has the pixels of the screen, not those of the actor (twice
        // as many on a fine display), and a small margin around it.
        const [w, h] = this.actor.get_size(), [ok, tw, th] = this.get_target_size();
        const fine = ok ? Math.max(1, Math.round(tw / w)) : 1, W = ok ? tw / fine : w, H = ok ? th / fine : h;
        const all = {ph_size: [W, H], ph_lamp: [lamp[0] + (W - w) / 2, lamp[1] + (H - h) / 2], ...values};
        for (const [k, a] of Object.entries(all))
            this.set_uniform_float(k, a.length, a);
        this.queue_repaint();
    }

    vfunc_get_static_snippet() {
        const s = Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, COMMON + decl, null);
        s.set_replace(code);
        return s;
    }
});

// The dark picture, gone wherever the beam has passed: what lies under it appears.
const Veil = effect('PharosVeil', '', `
vec2 uv = cogl_tex_coord0_in.xy;
float open = 1.0 - smoothstep(ph_a - 0.157, ph_a + 0.157, ph_phi(uv * ph_size - ph_lamp));
cogl_color_out = texture2D(cogl_sampler0, uv) * (1.0 - open) * cogl_color_in.a;
`);

const Light = effect('PharosLight', `
uniform float ph_k; uniform vec3 ph_gold; uniform vec4 ph_beam; uniform float ph_reach; uniform vec3 ph_mix; // front, glow of the lamp and its size
`, `
vec2 d = cogl_tex_coord0_in.xy * ph_size - ph_lamp;
float r = length(d), along = dot(d, ph_beam.xy), t = ph_phi(d) - ph_a;
vec3 c = vec3(0.0);
if (along > 0.0) {
  float x = abs(d.x * ph_beam.y - d.y * ph_beam.x) / (5.0 * ph_k + along * ph_beam.z);
  c += mix(ph_gold, vec3(1.0), clamp(1.0 - r / (520.0 * ph_k), 0.0, 1.0) * 0.6)
    * ph_beam.w * exp(-x * x * 2.6) * (1.0 - smoothstep(0.12, 1.0, along / ph_reach));
}
float front = t > 0.0 ? 1.0 - smoothstep(0.0, 0.2, t) : 1.0 - smoothstep(0.0, 0.62, -t);
c += mix(ph_gold, vec3(1.0), 0.05) * front * front * 0.5 * ph_mix.x;
float g = clamp(1.0 - r / ((${GLOW}.0 + 700.0 * ph_mix.z) * ph_k), 0.0, 1.0);
c += mix(ph_gold, vec3(1.0), g * g) * g * g * g * ph_mix.y;
c += (fract(sin(dot(d, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 200.0 * step(0.004, c.r);
// it covers part of what it falls on, or gold would turn pink on the purple sky
cogl_color_out = vec4(clamp(c, 0.0, 1.0), clamp(c.r, 0.0, 1.0) * 0.85) * cogl_color_in.a;
`);

// the beam of the lamp seen from the shore: direction, spread and how far it shows
function project(th) {
    const VX = LX, VY = 600, Z = 900, dx = -Math.cos(th), dz = Math.sin(th);
    let e = null;
    for (let i = 1; i <= 22; i++) {
        const t = i / 22 * 1500, k = 1 - t * dz / Z;
        if (k < 0.13)
            break;
        e = [VX + (LX + t * dx - VX) / k - LX, VY + (LY + t * 0.02 - VY) / k - LY, (5 + t * 0.062) / k];
    }
    const len = Math.hypot(e[0], e[1]) || 1;
    return {dir: [e[0] / len, e[1] / len], spread: Math.min(0.5, e[2] / len), reach: Math.max(260, len)};
}

const soft = x => (x = Math.max(0, Math.min(1, x)), x * x * (3 - 2 * x));
const now = () => GLib.get_monotonic_time() / 1000;

// A piece of the plan as an actor. The lamp keeps its share of the width, so a monitor that is
// taller than the plan loses more of the empty sea than of the lighthouse.
function plan({width: W, height: H}) {
    const k = Math.max(W / 1440, H / 900), left = (W / 1440 - k) * LX;
    const sf = St.ThemeContext.get_for_stage(global.stage).scale_factor, px = v => `${(v / sf).toFixed(2)}px`;
    const piece = (file, x, y, w, h) => {
        const a = new St.Widget({style: `background-image: url("${IMG.get_child(file).get_uri()}"); background-size: ${px(w * k)} ${px(h * k)};`});
        a.set_size(w * k, h * k);
        a.set_position(left + x * k, y * k);
        return a;
    };
    const box = (name, h = H) => {
        const a = new St.Widget({name, layout_manager: new Clutter.FixedLayout(), clip_to_allocation: true});
        a.set_size(W, h);
        return a;
    };
    return {k, lamp: [left + LX * k, LY * k], piece, box};
}

// The picture of the login and lock screens.
export class Shore {
    constructor(monitor) {
        const {k, piece, box} = plan(monitor);
        this.actor = box('pharosShore');
        this.actor.add_child(piece('shore.jpg', 0, 0, 1440, 900));
        const sky = box(null, HILL * k);
        this._tower = piece('tower-lit.png', 720, 0, 580, 606);
        this._down = HILL * k;
        sky.add_child(this._tower);
        this.actor.add_child(sky);
        this._lit = piece('idle.jpg', 0, 0, 1440, 900);
        this.actor.add_child(this._lit);
    }

    // how much there is of the two beams that stand still
    rest(share) {
        this._lit.opacity = 255 * share;
    }

    // the lighthouse comes up from behind the hill and lights its lamp
    rise() {
        this._tower.remove_all_transitions();
        this._lit.remove_all_transitions();
        this._lit.opacity = 0;
        this._tower.translation_y = this._down;
        this._tower.ease({translation_y: 0, duration: 1500, mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
        this._lit.ease({opacity: 255, delay: 1250, duration: 700, mode: Clutter.AnimationMode.EASE_IN_OUT_QUAD});
    }
}

// The login screen with a light that can pass in front of it; whatever lies under the picture appears behind the beam.
export class Beam {
    constructor(monitor) {
        const {k, lamp, box} = plan(monitor);
        this._k = k;
        this._lamp = lamp;
        this.actor = box('pharosBeam');
        this.actor.reactive = true;
        const light = (width, height) => {
            const a = new Clutter.Actor({width, height, visible: false});
            a.shine = new Light();
            a.add_effect(a.shine);
            return a;
        };
        // the glow around the lamp is small, and always there while the light moves
        this._beam = light(monitor.width, monitor.height);
        this._glow = light(2 * GLOW * k, 2 * GLOW * k);
        this._glow.set_position(...lamp.map(v => v - GLOW * k));
        this._shore = new Shore(monitor);
        this.scene = this._shore.actor;
        this._veil = new Veil({enabled: false});
        this.scene.add_effect(this._veil);
        this.actor.add_child(this.scene);
        this.actor.add_child(this._glow);
        this.actor.add_child(this._beam);
    }

    // th: where the light is, 0 = left, PI = right. strength: of the beam, and rest: of the two that stand still, 0 to 1.
    draw(th, strength, rest) {
        this._shore.rest(rest);
        const sin = Math.sin(th), a = Math.min(th, PI) * 1.1 - 0.16;
        // seen from the back it is weaker
        const bright = strength * soft((0.88 + sin) / 0.35), toUs = Math.max(0, sin);
        this._beam.show();
        this._glow.show();
        this._veil.enabled = true;
        this._veil.put(this._lamp, {ph_a: [a]});
        const {dir, spread, reach} = project(th);
        const shine = (light, lamp, beam, mix) => light.shine.put(lamp, {
            ph_a: [a], ph_k: [this._k], ph_gold: GOLD, ph_reach: [reach * this._k],
            ph_beam: [...dir, spread, 0.75 * beam], ph_mix: mix,
        });
        shine(this._glow, [GLOW * this._k, GLOW * this._k], 0, [0, strength, 0]);
        shine(this._beam, this._lamp, bright, [
            th < PI ? Math.max(0, Math.min(1, th * 4)) * Math.min(1, (PI - th) * 1.6) : 0,
            strength * toUs ** 4, toUs ** 14]);
    }

    // One frame of the opening by hand, so that its shaders are ready before anybody looks.
    rehearse(paint) {
        this.draw(PI / 2, 1, 0);
        paint();
        this._beam.hide();
        this._glow.hide();
        this._veil.enabled = false;
        this._shore.rest(1);
    }
}

// The way of the light, the same on all screens: from its rest past us, once, which opens the screen.
export class Pass {
    // beams(): the pictures there are, others after a change of the monitors
    constructor(actor, beams, done) {
        let spent = 0, last = null;
        const clock = new Clutter.Timeline({actor, duration: 1000, repeat_count: -1});
        clock.connect('new-frame', () => {
            const at = now();
            spent += Math.min(at - (last ?? at), LATE);
            last = at;
            // It sets out slowly; from START on it keeps its pace.
            const speed = soft(spent / START);
            const th = 2 * PI * (REST + (spent < START ? spent ** 2 / (2 * START) : spent - START / 2) / PERIOD);
            const left = 1 - (th - PI) / PI * PERIOD / 1200;
            if (left > 0) {
                beams().forEach(b => b.draw(th, Math.min(1, left) * speed, 1 - speed));
            } else {
                clock.stop();
                done();
            }
        });
        actor.connect('destroy', () => clock.stop());
        clock.start();
    }
}
