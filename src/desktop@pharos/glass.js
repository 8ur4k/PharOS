// PharOS material: live backdrop -> blur -> lens shader (rim refraction,
// dispersion, tint, specular edge, soft shadow).
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import St from 'gi://St';

const DECL = `
uniform vec2  ph_size;
uniform vec4  ph_box;     // centre and half size, sub-pixel
uniform float ph_pad;
uniform float ph_radius;
uniform vec4  ph_tint;
uniform vec4  ph_look;    // saturation, lift, rim, shadow
uniform vec4  ph_rim;     // rim colour, bevel px
float ph_sd(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + r;
  return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
}
float ph_hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
`;

const CODE = `
vec2 uv = cogl_tex_coord0_in.xy;
vec2 p = uv * ph_size - ph_box.xy;
vec2 b = ph_box.zw;
float r = min(ph_radius, min(b.x, b.y));
float d = ph_sd(p, b, r);
vec2 e = vec2(1.0, 0.0);
vec2 n = vec2(ph_sd(p + e.xy, b, r) - ph_sd(p - e.xy, b, r),
              ph_sd(p + e.yx, b, r) - ph_sd(p - e.yx, b, r));
n = n / max(length(n), 0.001);
float bevel = min(ph_rim.a, min(b.x, b.y));
float t = clamp(-d / bevel, 0.0, 1.0);
float lens = (1.0 - sqrt(1.0 - (1.0 - t) * (1.0 - t))) * bevel * 1.5;
vec2 o = n * lens / ph_size;
vec3 c;
c.r = texture2D(cogl_sampler0, uv - o * 1.18).r;
c.g = texture2D(cogl_sampler0, uv - o).g;
c.b = texture2D(cogl_sampler0, uv - o * 0.82).b;
float l = dot(c, vec3(0.299, 0.587, 0.114));
c = clamp(mix(vec3(l), c, ph_look.x) + ph_look.y, 0.0, 1.0);
c = mix(c, ph_tint.rgb, ph_tint.a);
float vy = clamp((p.y + b.y) / (2.0 * b.y), 0.0, 1.0);
c += ph_look.z * 0.055 * (1.0 - smoothstep(0.0, 0.55, vy));
float ndl = dot(n, vec2(-0.55, -0.835));
float spec = 0.20 + 0.80 * pow(max(ndl, 0.0), 1.6) + 0.50 * pow(max(-ndl, 0.0), 2.4);
float line = smoothstep(-1.7, -0.6, d);
vec3 rimc = mix(ph_rim.rgb, vec3(1.0), 0.55 * max(ndl, 0.0));
c = mix(c, rimc, line * spec * ph_look.z);
c += rimc * pow(1.0 - t, 5.0) * 0.16 * spec * ph_look.z;
c += (ph_hash(p) - 0.5) / 160.0;
float a = 1.0 - smoothstep(-0.7, 0.35, d);
float ds = ph_sd(p - vec2(0.0, ph_pad * 0.22), b, r);
float sh = ph_pad > 0.5 ? ph_look.w * pow(1.0 - smoothstep(-ph_pad * 0.35, ph_pad * 0.78, ds), 2.0) : 0.0;
sh *= (1.0 - a);
cogl_color_out = vec4(clamp(c, 0.0, 1.0) * a, a + sh) * cogl_color_in.a;
`;

const LensEffect = GObject.registerClass(
class PharOSLens extends Clutter.ShaderEffect {
    setAll(v) {
        for (const [k, a] of Object.entries(v))
            this.set_uniform_float(k, a.length, a);
        this.queue_repaint();
    }

    vfunc_get_static_snippet() {
        const s = Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, DECL, null);
        s.set_replace(CODE);
        return s;
    }
});

// look: {tint:[r,g,b,a], saturation, lift, rim, rimColor:[r,g,b], bevel, shadow, blur}
export const Glass = GObject.registerClass(
class PharOSSurface extends St.Widget {
    _init({source, look, pad = 0, name = 'pharos'}) {
        super._init({name, reactive: false, visible: false});
        this._pad = pad;
        this._stage = null;    // fixed canvas [x, y, w, h], see onCanvas()
        this._last = '';
        this._backdrop = new St.Widget({clip_to_allocation: true});
        this._clone = new Clutter.Clone({source});
        this._backdrop.add_child(this._clone);
        this._blur = new Shell.BlurEffect({mode: Shell.BlurMode.ACTOR, radius: 40, brightness: 1});
        this._backdrop.add_effect(this._blur);
        this.add_child(this._backdrop);
        this._lens = new LensEffect();
        this.add_effect(this._lens);
        this.setLook(look);
    }

    setLook(look) {
        this._look = look;
        this._blur.radius = look.blur;
        this._last = '';
        if (this._rect)
            this.place(...this._rect);
    }

    // For glass that grows or slides: the drawing area stays put and only the shape
    // inside it moves. Actor geometry set while painting lands one frame late, so
    // moving the actor itself would tear the glass away from what sits on it.
    onCanvas(x, y, w, h) {
        const c = [x, y, w, h].map(Math.round), key = c.join();
        if (key === this._canvasKey)
            return;
        this._canvasKey = key;
        this._stage = c;
        this._last = '';
        this.set_position(c[0], c[1]);
        this.set_size(c[2], c[3]);
        this._backdrop.set_size(c[2], c[3]);
        this._clone.set_position(-c[0], -c[1]);
    }

    // x, y: position in parent; sx, sy: position in the source's coordinates
    place(x, y, w, h, radius, sx = x, sy = y) {
        const r = [x, y, w, h, radius, sx, sy];
        const b = this.has_allocation() ? this.get_allocation_box() : null;
        const key = r.join() + (b ? `@${b.x1},${b.y1},${b.x2},${b.y2}` : '');
        if (key === this._last)
            return;
        this._last = key;
        this._rect = r;
        const p = this._pad, L = this._look;
        let qx, qy, qw, qh;
        if (this._stage) {
            [qx, qy, qw, qh] = this._stage;
        } else {
            w = Math.max(2, Math.round(w));
            h = Math.max(2, Math.round(h));
            sx = Math.round(sx) - Math.round(x);
            sy = Math.round(sy) - Math.round(y);
            x = Math.round(x);
            y = Math.round(y);
            sx += x;
            sy += y;
            [qx, qy, qw, qh] = [x - p, y - p, w + 2 * p, h + 2 * p];
        }
        if (!this._stage) {
            this.set_position(qx, qy);
            this.set_size(qw, qh);
            this._backdrop.set_size(qw, qh);
            this._clone.set_position(-(qx + sx - x), -(qy + sy - y));
        }
        // Reading the box settles any pending layout now, so canvas and shape always
        // belong to the same frame.
        if (this.get_stage()) {
            const a = this.get_allocation_box();
            if (a.x2 - a.x1 > 1)
                [qx, qy, qw, qh] = [a.x1, a.y1, a.x2 - a.x1, a.y2 - a.y1];
        }
        this.drawn = [x - qx, y - qy, w, h];
        this._lens.setAll({
            ph_size: [qw, qh],
            ph_box: [x - qx + w / 2, y - qy + h / 2, w / 2, h / 2],
            ph_pad: [p],
            ph_radius: [radius],
            ph_tint: L.tint,
            ph_look: [L.saturation, L.lift, L.rim, L.shadow],
            ph_rim: [...L.rimColor, L.bevel],
        });
    }
});
