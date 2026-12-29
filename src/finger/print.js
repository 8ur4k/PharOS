// The picture of a finger while it is set up. Own: the real print, laid together from the touches of a reader that shows
// them (system/finger/look.c), empty where nothing was seen yet. Drawn: ridges of nobody that fill as far as the reader
// says; most readers keep the print in their chip. Picture: the widget for both, with the four places that are tried.
import Cairo from 'cairo';
import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import GdkPixbuf from 'gi://GdkPixbuf';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk?version=4.0';

// where a finger is touched; from the middle of the oval, in parts of its half width and height
export const PLACES = {middle: [0, 0.05], tip: [0, -0.68], left: [-0.62, 0.05], right: [0.62, 0.05]};
const PURPLE = [168, 92, 255], GOLD = [255, 196, 92];

// ---- the real one
const FINE = 10;                    // points in a millimetre
const W = 26 * FINE, H = 32 * FINE; // room for a whole finger, wherever the first touch was
const OVAL = [6.5 * FINE, 8.5 * FINE];
const PIECE = 2.5 * FINE;
const TURN = 0.021, TURNS = 20;     // so that a ridge at the edge moves by less than half its width; up to 24 degrees

export class Own {
    constructor() {
        this.points = new Uint8Array(W * H);    // as the reader tells it: 0 nothing, 1 valley … 255 ridge
        this._middle = [W / 2, H / 2];
    }

    // One more touch. False if it could not be laid over the others; then it is not shown, for nobody knows where it was.
    async add(width, height, fine, bytes) {
        const touch = taken(width, height, bytes, FINE / fine);
        if (touch.length < 4 * FINE * FINE)     // less than four square millimetres
            return false;
        const at = this.points.some(v => v) ? await this._place(touch) : {turn: 0, x: W / 2, y: H / 2};
        if (!at)
            return false;
        // what is there stays; two layers would only blur each other, for skin stretches
        const c = Math.cos(at.turn), s = Math.sin(at.turn), fresh = new Uint8Array(W * H);
        for (const [x, y, v] of touch) {
            const px = Math.round(x * c - y * s + at.x), py = Math.round(x * s + y * c + at.y);
            if (px >= 0 && py >= 0 && px < W && py < H)
                fresh[py * W + px] = v;
        }
        for (let i = W; i < W * (H - 1); i++) {
            // turning leaves single holes
            if (!this.points[i])
                this.points[i] = fresh[i] || (fresh[i - 1] && fresh[i + 1] ? (fresh[i - 1] + fresh[i + 1]) >> 1 : 0);
        }
        this._centre();
        return true;
    }

    // how well the ridges lie on those that are there: 1 the same, 0 any two prints; and on how many points
    _fits(points, c, s, x, y) {
        let n = 0, a = 0, b = 0, aa = 0, bb = 0, ab = 0;
        for (let i = 0; i < points.length; i += 3) {
            const px = Math.round(points[i] * c - points[i + 1] * s + x), py = Math.round(points[i] * s + points[i + 1] * c + y);
            const u = px >= 0 && py >= 0 && px < W && py < H ? this.points[py * W + px] : 0;
            if (!u)
                continue;
            const v = points[i + 2];
            n++;
            a += u;
            b += v;
            aa += u * u;
            bb += v * v;
            ab += u * v;
        }
        return [n ? (n * ab - a * b) / Math.sqrt((n * aa - a * a) * (n * bb - b * b) || 1) : 0, n];
    }

    // Every turn and every place with a few points; then the best of them piece by piece, for skin stretches: each piece
    // may lie a little beside where the whole would put it.
    async _place(touch) {
        const some = (from, n) => Float32Array.from(Array.from({length: n}, (_v, i) => from[Math.floor((i + 0.5) * from.length / n)]).flat());
        const few = some(touch, 120), far = 9 * FINE, [mx, my] = this._middle, found = [], pieces = new Map();
        for (const point of touch) {
            const key = Math.round(point[0] / PIECE) * 100 + Math.round(point[1] / PIECE);
            if (!pieces.has(key))
                pieces.set(key, []);
            pieces.get(key).push(point);
        }
        const parts = [...pieces.values()].filter(p => p.length > PIECE * PIECE / 2).map(p => some(p, 160));
        for (let t = -TURNS; t <= TURNS; t++) {
            await rest();
            const c = Math.cos(t * TURN), s = Math.sin(t * TURN);
            for (let y = my - far; y <= my + far; y++) {
                for (let x = mx - far; x <= mx + far; x++) {
                    const [fit, n] = this._fits(few, c, s, x, y);
                    if (n > 30 && fit > 0.2)
                        found.push([fit * Math.sqrt(n), t * TURN, x, y]);
                }
            }
        }
        found.sort((a, b) => b[0] - a[0]);
        let best = null;
        for (const [i, [, turn, x, y]] of found.slice(0, 300).entries()) {
            if (i % 10 === 0)
                await rest();
            const c = Math.cos(turn), s = Math.sin(turn);
            let sum = 0, n = 0;
            for (const part of parts) {
                let most = 0, there = false;
                for (let dy = -3; dy <= 3; dy++) {
                    for (let dx = -3; dx <= 3; dx++) {
                        const [fit, count] = this._fits(part, c, s, x + dx, y + dy);
                        if (count > 110) {
                            there = true;
                            most = Math.max(most, fit);
                        }
                    }
                }
                if (there) {
                    sum += most;
                    n++;
                }
            }
            const fit = sum / n, worth = (fit - 0.2) * Math.sqrt(n);     // so much any two prints have in common
            if (n > 1 && worth > (best?.worth ?? 0))
                best = {turn, x, y, fit, n, worth};
        }
        return best?.fit > 0.3 ? best : null;
    }

    _centre() {
        let n = 0, sx = 0, sy = 0;
        this.points.forEach((v, i) => {
            if (v) {
                n++;
                sx += i % W;
                sy += Math.floor(i / W);
            }
        });
        this._middle = [sx / n, sy / n];
    }

    // how much of the oval has been seen, and how much around each place
    seen() {
        const [mx, my] = this._middle, [rx, ry] = OVAL, all = [0, 0];
        const parts = Object.fromEntries(Object.keys(PLACES).map(name => [name, [0, 0]]));
        for (let y = 0; y < H; y++) {
            for (let x = 0; x < W; x++) {
                const u = (x - mx) / rx, v = (y - my) / ry;
                if (u * u + v * v > 1)
                    continue;
                const there = this.points[y * W + x] ? 1 : 0;
                all[0] += there;
                all[1]++;
                for (const [name, [px, py]] of Object.entries(PLACES)) {
                    if (Math.hypot(u - px, v - py) < 0.38) {
                        parts[name][0] += there;
                        parts[name][1]++;
                    }
                }
            }
        }
        return {all: all[0] / all[1], ...Object.fromEntries(Object.entries(parts).map(([name, [n, of]]) => [name, n / of]))};
    }

    // the oval as a picture, three times as fine, with clear edges
    pixbuf() {
        const [rx, ry] = OVAL, [mx, my] = this._middle;
        const at = (x, y) => x >= 0 && y >= 0 && x < W && y < H ? this.points[y * W + x] : 0;
        return paint(rx * 6, ry * 6, (px, py) => {
            const x = mx - rx + px / 3, y = my - ry + py / 3, l = Math.floor(x), t = Math.floor(y), u = x - l, v = y - t;
            const four = [at(l, t), at(l + 1, t), at(l, t + 1), at(l + 1, t + 1)], share = [(1 - u) * (1 - v), u * (1 - v), (1 - u) * v, u * v];
            let there = 0, ridge = 0;
            four.forEach((p, i) => {
                if (p) {
                    there += share[i];
                    ridge += p * share[i];
                }
            });
            return there ? there * (0.12 + 0.88 * Math.min(Math.max((ridge / there - 100) / 56, 0), 1)) : 0;
        });
    }
}

// the window draws in between
const rest = () => new Promise(ok => GLib.idle_add_once(GLib.PRIORITY_LOW, ok));

// the points of a touch where the finger was, from their middle, as fine as we keep them
function taken(width, height, bytes, scale) {
    const out = [], half = Math.max(0.5 / scale, 0.5);
    let sx = 0, sy = 0;
    for (let y = 0; y < Math.floor(height * scale); y++) {
        for (let x = 0; x < Math.floor(width * scale); x++) {
            let n = 0, sum = 0;
            const cx = (x + 0.5) / scale, cy = (y + 0.5) / scale;
            for (let ty = Math.floor(cy - half); ty < Math.min(cy + half, height); ty++) {
                for (let tx = Math.floor(cx - half); tx < Math.min(cx + half, width); tx++) {
                    const v = bytes[ty * width + tx];
                    if (v) {
                        sum += v;
                        n++;
                    }
                }
            }
            if (n) {
                out.push([x, y, sum / n]);
                sx += x;
                sy += y;
            }
        }
    }
    return out.map(([x, y, v]) => [x - sx / out.length, y - sy / out.length, v]);
}

// a picture in our colours; "ink" tells how strong a point is
function paint(w, h, ink) {
    const out = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) {
        const part = y / h;
        for (let x = 0; x < w; x++) {
            const i = (y * w + x) * 4;
            for (let c = 0; c < 3; c++)
                out[i + c] = PURPLE[c] + (GOLD[c] - PURPLE[c]) * part;
            out[i + 3] = 255 * ink(x, y);
        }
    }
    return GdkPixbuf.Pixbuf.new_from_bytes(new GLib.Bytes(out), GdkPixbuf.Colorspace.RGB, true, 8, w, h, w * 4);
}

// ---- the drawn one: arches around a core, a little uneven, as a loop has them
function drawn() {
    const w = 416, h = 544;
    return paint(w, h, (px, py) => {
        const x = (px - w / 2) / 16, y = (py - h * 0.46) / 16;
        const lean = x + 0.9 * Math.sin(y / 7) + 0.25 * Math.sin(y / 2.3 + x / 5);
        const far = y < 0 ? Math.hypot(lean, y * 0.86) : Math.hypot(lean, y * 0.12) + 0.05 * y * Math.exp(-lean * lean / 30);
        const wave = Math.sin(far * 3.6 + 0.5 * Math.sin(x / 3 + y / 4));
        const gap = Math.sin(x * 1.7 + 3 * Math.sin(y * 0.9)) * Math.sin(y * 1.1 + 2 * Math.sin(x * 0.7));     // ridges end here and there
        return Math.min(Math.max((wave - 0.05 - (gap > 0.93 ? 1.2 : 0)) * 2.4, 0), 1);
    });
}

const oval = (cr, w, h) => {
    cr.save();
    cr.translate(w / 2, h / 2);
    cr.scale(w / 2, h / 2);
    cr.arc(0, 0, 1, 0, 2 * Math.PI);
    cr.restore();
};

export const Picture = GObject.registerClass(class PharosFingerPicture extends Gtk.DrawingArea {
    _init() {
        super._init({content_width: 208, content_height: 272, halign: Gtk.Align.CENTER, accessible_role: Gtk.AccessibleRole.IMG});
        this._ridges = drawn();
        this.set_draw_func((_a, cr, w, h) => {
            this._draw(cr, w, h);
            cr.$dispose();
        });
        this._fill = this._animation(700, v => (this._part = v));
        this._touch = this._animation(600, v => (this._pulse = v));
        this.start();
    }

    _animation(duration, f) {
        return new Adw.TimedAnimation({widget: this, duration, value_from: 0, value_to: 0, easing: Adw.Easing.EASE_OUT_CUBIC,
            target: Adw.CallbackAnimationTarget.new(v => {
                f(v);
                this.queue_draw();
            })});
    }

    // empty again
    start() {
        this._own = null;
        this._tried = new Map();
        this._now = null;
        this._part = this._pulse = 0;
        this._fill.reset();
        this.queue_draw();
    }

    fill(part) {
        this._fill.value_from = this._part;
        this._fill.value_to = part;
        this._fill.play();
    }

    // the real print, as far as it is known
    show_own(own) {
        this._own = own.pixbuf();
        this.queue_draw();
    }

    touched() {
        this._touch.value_from = 1;
        this._touch.value_to = 0;
        this._touch.play();
    }

    // the places: which one is asked for, and how the others went
    ask(place) {
        this._now = place;
        this.queue_draw();
    }

    tried(place, well) {
        this._tried.set(place, well);
        this.queue_draw();
    }

    _draw(cr, w, h) {
        const ink = this.get_color();
        const soft = alpha => cr.setSourceRGBA(ink.red, ink.green, ink.blue, alpha);
        oval(cr, w, h);
        soft(0.05 + 0.05 * this._pulse);
        cr.fillPreserve();
        cr.clip();
        cr.save();
        const from = this._own ?? this._ridges;
        cr.scale(w / from.get_width(), h / from.get_height());
        Gdk.cairo_set_source_pixbuf(cr, from, 0, 0);
        if (this._own) {
            cr.paint();
        } else {
            cr.paintWithAlpha(0.16);
            // from the middle outwards, with a soft edge
            const reach = Math.hypot(from.get_width(), from.get_height()) / 2 * 1.15 * this._part;
            if (reach > 1) {
                const light = new Cairo.RadialGradient(from.get_width() / 2, from.get_height() / 2, 0, from.get_width() / 2, from.get_height() / 2, reach);
                light.addColorStopRGBA(0, 0, 0, 0, 1);
                light.addColorStopRGBA(0.82, 0, 0, 0, 1);
                light.addColorStopRGBA(1, 0, 0, 0, 0);
                cr.mask(light);
            }
        }
        cr.restore();
        cr.resetClip();
        oval(cr, w - 2, h - 2);
        cr.setLineWidth(2);
        if (this._own)
            cr.setDash([5, 5], 0);
        soft(0.22 + 0.4 * this._pulse);
        cr.stroke();
        cr.setDash([], 0);
        for (const [name, [x, y]] of Object.entries(PLACES)) {
            if (name !== this._now && !this._tried.has(name))
                continue;
            const well = this._tried.get(name), cx = w / 2 * (1 + x), cy = h / 2 * (1 + y);
            cr.arc(cx, cy, 15, 0, 2 * Math.PI);
            if (well === undefined) {
                cr.setSourceRGBA(1, 0.77, 0.36, 0.3);
                cr.fillPreserve();
                cr.setSourceRGBA(1, 0.77, 0.36, 1);
                cr.setLineWidth(2.5);
                cr.stroke();
                continue;
            }
            cr.setSourceRGBA(...well ? [0.18, 0.68, 0.36, 1] : [0.9, 0.26, 0.24, 1]);
            cr.fill();
            cr.setSourceRGBA(1, 1, 1, 1);
            cr.setLineWidth(2.5);
            cr.setLineCap(Cairo.LineCap.ROUND);
            for (const line of well ? [[[-6, 0], [-2, 5], [6, -5]]] : [[[-5, -5], [5, 5]], [[5, -5], [-5, 5]]]) {
                cr.moveTo(cx + line[0][0], cy + line[0][1]);
                line.slice(1).forEach(([dx, dy]) => cr.lineTo(cx + dx, cy + dy));
                cr.stroke();
            }
        }
    }
});
