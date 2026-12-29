// The picture of a finger while it is set up. Own: the real print, laid together from the touches of a reader that shows
// them (system/finger/look.c), empty where nothing was seen yet. Drawn: ridges of nobody that light up as far as the reader
// says; most readers keep the print in their chip. Picture: the widget for both, with the four places that are tried.
import Cairo from 'cairo';
import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import GdkPixbuf from 'gi://GdkPixbuf';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk?version=4.0';

// where a finger is touched; from the middle of the print, in parts of its half width and height
export const PLACES = {middle: [0, 0.05], tip: [0, -0.68], left: [-0.62, 0.05], right: [0.62, 0.05]};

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

    // the oval as a picture, three times as fine, with clear edges; only its strength counts, the colour comes later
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

// a picture without colours; "ink" tells how strong a point is
function paint(w, h, ink) {
    const out = new Uint8Array(w * h * 4);
    for (let i = 0; i < w * h; i++)
        out[i * 4 + 3] = 255 * ink(i % w, Math.floor(i / w));
    return GdkPixbuf.Pixbuf.new_from_bytes(new GLib.Bytes(out), GdkPixbuf.Colorspace.RGB, true, 8, w, h, w * 4);
}

// ---- the drawn one
const HALF = [106, 142];            // half its width and height
const APART = 10.4, NEAR = 7.4;     // from ridge to ridge, and where one ends because another is too close
const STEP = 1.5;
// where the ridges turn around, and where three ways of them meet: a whorl
const CORES = [[-3, -36], [4, 0]], DELTAS = [[-104, 92], [98, 100]];

const inside = (x, y, less) => (Math.abs(x) / (HALF[0] - less)) ** 2.3 + (Math.abs(y) / (HALF[1] - less)) ** 2.3 < 1;

function direction(x, y) {
    const around = points => points.reduce((sum, [px, py]) => sum + Math.atan2(y - py, x - px), 0);
    return (around(CORES) - around(DELTAS)) / 2;
}

// Lines that follow the ridges of a finger, the next one always beside those that are there. Each a list of [x, y] from the
// middle of the print.
function ridges() {
    const cells = new Map(), lines = [], key = (x, y) => Math.floor(x / APART) * 1000 + Math.floor(y / APART);
    const put = p => {
        const k = key(...p);
        if (!cells.has(k))
            cells.set(k, []);
        cells.get(k).push(p);
    };
    const free = (x, y, far) => {
        for (const dx of [-APART, 0, APART]) {
            for (const dy of [-APART, 0, APART]) {
                if (cells.get(key(x + dx, y + dy))?.some(([px, py]) => Math.hypot(px - x, py - y) < far))
                    return false;
            }
        }
        return true;
    };
    // from one point to one side
    const follow = (x, y, side, less, own) => {
        const out = [];
        let before = direction(x, y) + (side < 0 ? Math.PI : 0);
        for (let i = 0; i < 700; i++) {
            let to = direction(x, y);
            if (Math.cos(to - before) < 0)
                to += Math.PI;
            before = to;
            x += STEP * Math.cos(to);
            y += STEP * Math.sin(to);
            // a ring closes, a spiral ends beside itself
            const met = [...own, ...out].slice(0, -Math.ceil(NEAR * 2 / STEP)).some(([px, py]) => Math.hypot(px - x, py - y) < NEAR);
            const core = CORES.some(([px, py]) => Math.hypot(px - x, py - y) < STEP * 2);
            if (met || core || !inside(x, y, less) || !free(x, y, NEAR))
                break;
            out.push([x, y]);
        }
        return out;
    };
    const seeds = [[0, -18]];
    while (seeds.length) {
        const [x, y] = seeds.shift(), less = 6 * (0.5 + 0.5 * Math.sin(lines.length * 2.4));     // no edge as if cut with scissors
        if (!inside(x, y, less) || !free(x, y, APART * 0.97))
            continue;
        const one = follow(x, y, 1, less, [[x, y]]), other = follow(x, y, -1, less, one.toReversed());
        const line = [...other.reverse(), [x, y], ...one];
        if (line.length * STEP < 13)
            continue;
        line.forEach(put);
        lines.push(line);
        for (let i = 0; i < line.length; i += 4) {
            const a = direction(...line[i]) + Math.PI / 2;
            for (const side of [APART, -APART])
                seeds.push([line[i][0] + side * Math.cos(a), line[i][1] + side * Math.sin(a)]);
        }
    }
    // long ridges break here and there
    return lines.flatMap((line, i) => {
        if (line.length * STEP < 130)
            return [line];
        const at = Math.floor(line.length * (0.22 + 0.56 * (i * 0.618 % 1))), gap = Math.ceil(9 / STEP / 2);
        return [line.slice(0, at - gap), line.slice(at + gap)];
    });
}

// ---- the widget
const ROOM = [330, 336];            // the light around the print needs some
const COLOURS = [[0, 0.52, 0.36, 1], [0.45, 0.88, 0.33, 0.86], [0.78, 1, 0.56, 0.5], [1, 1, 0.79, 0.4]];
const GOLD = [1, 0.8, 0.42], RED = [1, 0.32, 0.36];
const TINTS = {gold: Cairo.SolidPattern.createRGB(...GOLD), red: Cairo.SolidPattern.createRGB(...RED), white: Cairo.SolidPattern.createRGB(1, 1, 1)};
const REACH = 1.5;                  // where the last ridge is lit
const SPOT = 74;                    // how far a place reaches
const FADED = 0.13;                 // ridges that are still missing

// from one colour to nothing, around a point
function light(x, y, far, [r, g, b], most) {
    const out = new Cairo.RadialGradient(x, y, 0, x, y, far);
    for (const [at, part] of [[0, 1], [0.35, 0.72], [0.7, 0.2], [1, 0]])
        out.addColorStopRGBA(at, r, g, b, most * part);
    return out;
}

function colours() {
    const out = new Cairo.LinearGradient(-40, -HALF[1], 40, HALF[1]);
    COLOURS.forEach(([at, ...rgb]) => out.addColorStopRGBA(at, ...rgb, 1));
    return out;
}

// a picture as large as the widget, "fine" points for each of its own
function picture(fine, f) {
    const out = new Cairo.ImageSurface(Cairo.Format.ARGB32, Math.ceil(ROOM[0] * fine), Math.ceil(ROOM[1] * fine));
    out.setDeviceScale(fine, fine);
    const cr = new Cairo.Context(out);
    cr.translate(ROOM[0] / 2, ROOM[1] / 2);
    f(cr);
    cr.$dispose();
    return out;
}

export const Picture = GObject.registerClass(class PharosFingerPicture extends Gtk.DrawingArea {
    _init() {
        super._init({content_width: ROOM[0], content_height: ROOM[1], halign: Gtk.Align.CENTER, accessible_role: Gtk.AccessibleRole.IMG});
        // how far from the middle each point lights up; every ridge a little sooner or later than the one beside it
        this._ridges = ridges().map((line, i) => line.map(([x, y]) => [x, y, Math.hypot(x / HALF[0], (y + 12) / HALF[1]) + 0.04 * Math.sin(i * 2.4)])
            .filter((_p, n, all) => n % 3 === 0 || n === all.length - 1));
        this._layers = new Map();
        this.set_draw_func((_a, cr, w, h) => {
            cr.translate(w / 2, h / 2);
            this._draw(cr);
            cr.$dispose();
        });
        this._fill = this._animation(900, v => (this._part = v));
        this._touch = this._animation(900, v => (this._pulse = v));
        this._turn = this._animation(2600, v => (this._beam = v), Adw.Easing.EASE_IN_OUT_SINE);
        this._mix = this._animation(500, v => (this._fresh = v));
        this.start();
    }

    _animation(duration, f, easing = Adw.Easing.EASE_OUT_CUBIC) {
        return new Adw.TimedAnimation({widget: this, duration, value_from: 0, value_to: 1, easing,
            target: Adw.CallbackAnimationTarget.new(v => {
                f(v);
                this.queue_draw();
            })});
    }

    // empty again
    start() {
        for (const a of [this._fill, this._touch, this._turn, this._mix])
            a.reset();
        this._own = this._before = null;
        this._layers.clear();
        this._tried = new Map();
        this._now = null;
        this._part = this._beam = 0;
        this._pulse = this._fresh = 1;
        this.queue_draw();
    }

    fill(part) {
        this._fill.value_from = this._part;
        this._fill.value_to = part;
        this._fill.play();
    }

    // the light of the tower goes over it once
    turn() {
        this._turn.play();
    }

    // the real print, as far as it is known
    show_own(own) {
        this._before = this._own && this._layer('ours');
        this._own = own.pixbuf();
        this._layers.clear();
        this._mix.play();
    }

    touched() {
        this._touch.play();
    }

    // the places: which one is asked for, and how the others went
    ask(place) {
        this._now = place;
        this._mix.play();
    }

    tried(place, well) {
        this._tried.set(place, well);
        this._mix.play();
    }

    // every place went well: the whole print again
    finish() {
        this._tried.clear();
        this.turn();
    }

    // the ridges as far as they are lit, in the colour that is set
    _lines(cr, reach, width) {
        cr.setLineWidth(width);
        cr.setLineCap(Cairo.LineCap.ROUND);
        cr.setLineJoin(Cairo.LineJoin.ROUND);
        for (const line of this._ridges) {
            let on = false;
            for (const [x, y, far] of line) {
                if (far <= reach) {
                    if (on)
                        cr.lineTo(x, y);
                    else
                        cr.moveTo(x, y);
                }
                on = far <= reach;
            }
        }
        cr.stroke();
    }

    // The whole print in one colour, or in all of ours. Drawn once and kept: a frame only lays such pictures over each other.
    _layer(name) {
        const fine = this.get_scale_factor();
        if (fine !== this._fine)
            this._layers.clear();
        this._fine = fine;
        if (!this._layers.has(name)) {
            this._layers.set(name, picture(fine, cr => {
                let print = null;
                if (this._own) {
                    this._size(cr);
                    Gdk.cairo_set_source_pixbuf(cr, this._own, 0, 0);
                    print = cr.getSource();
                    cr.restore();
                }
                cr.setSource(TINTS[name] ?? colours());
                if (print) {
                    this._size(cr);
                    cr.mask(print);
                    cr.restore();
                } else {
                    this._lines(cr, Infinity, 4.6);
                }
            }));
        }
        return this._layers.get(name);
    }

    _size(cr) {
        cr.save();
        cr.translate(-HALF[0], -HALF[1]);
        cr.scale(2 * HALF[0] / this._own.get_width(), 2 * HALF[1] / this._own.get_height());
    }

    _lay(cr, name, through) {
        cr.setSourceSurface(this._layer(name), -ROOM[0] / 2, -ROOM[1] / 2);
        if (through)
            cr.mask(through);
        else
            cr.paint();
    }

    // the shine around the ridges: the same ones on a very small picture, which grows soft when it is made large
    _shine(cr, reach) {
        const small = picture(1 / 6, c => {
            c.setSource(colours());
            if (this._own)
                this._lay(c, 'ours');
            else
                this._lines(c, reach, 9);
        });
        cr.setSourceSurface(small, -ROOM[0] / 2, -ROOM[1] / 2);
        cr.paintWithAlpha(0.42);
    }

    _draw(cr) {
        const ink = this.get_color(), trying = this._now || this._tried.size;
        const lit = this._own ? 1 : this._part;
        // light behind it, more with every part; a touch makes it flare up
        cr.setSource(light(0, 6, 165, [0.6, 0.3, 1], 0.1 + 0.14 * lit + 0.3 * (1 - this._pulse)));
        cr.paint();
        if (this._own) {
            // the finger, where nothing was seen yet
            cr.save();
            cr.scale(...HALF);
            const ground = new Cairo.RadialGradient(0, 0, 0, 0, 0, 1.12);
            for (const [at, alpha] of [[0, 0.09], [0.6, 0.08], [0.82, 0.04], [1, 0]])
                ground.addColorStopRGBA(at, ink.red, ink.green, ink.blue, alpha);
            cr.setSource(ground);
            cr.paint();
            cr.restore();
        }
        if (!this._own || trying) {
            cr.pushGroup();
            cr.setSourceRGBA(ink.red, ink.green, ink.blue, 1);
            cr.maskSurface(this._layer('ours'), -ROOM[0] / 2, -ROOM[1] / 2);
            cr.popGroupToSource();
            cr.paintWithAlpha(FADED);
        }
        if (trying) {
            for (const [name, [x, y]] of Object.entries(PLACES))
                this._place(cr, name, x * HALF[0], y * HALF[1]);
        } else if (this._own) {
            this._shine(cr);
            if (this._before) {
                cr.setSourceSurface(this._before, -ROOM[0] / 2, -ROOM[1] / 2);
                cr.paintWithAlpha(1 - this._fresh);
            }
            cr.setSourceSurface(this._layer('ours'), -ROOM[0] / 2, -ROOM[1] / 2);
            cr.paintWithAlpha(this._fresh);
        } else if (lit > 0) {
            this._shine(cr, REACH * lit);
            if (lit === 1) {
                this._lay(cr, 'ours');
            } else {
                cr.setSource(colours());
                this._lines(cr, REACH * lit, 4.6);
            }
        }
        if (this._beam > 0 && this._beam < 1) {
            // two beams, as a lighthouse has them: half a turn is a whole one
            const a = Math.PI * this._beam, [x, y] = [-70 * Math.sin(a), 70 * Math.cos(a)];
            const beam = new Cairo.LinearGradient(-x, -y, x, y), most = Math.sin(Math.PI * this._beam);
            for (const [at, part] of [[0, 0], [0.3, 0.12], [0.5, 1], [0.7, 0.12], [1, 0]])
                beam.addColorStopRGBA(at, 0, 0, 0, part * most);
            this._lay(cr, 'white', beam);
        }
    }

    // one part of the finger: gold while it is asked for, in our colours once it was recognized, red if it was not
    _place(cr, name, x, y) {
        const well = this._tried.get(name), asked = name === this._now && well === undefined;
        if (!asked && well === undefined)
            return;
        const far = asked ? SPOT * (0.6 + 0.4 * this._fresh) : SPOT;
        cr.save();
        cr.rectangle(x - far, y - far, 2 * far, 2 * far);
        cr.clip();
        if (!well) {
            cr.setSource(light(x, y, far, asked ? GOLD : RED, 0.34));
            cr.paint();
        }
        const through = new Cairo.RadialGradient(x, y, 0, x, y, far);
        through.addColorStopRGBA(0, 0, 0, 0, 1);
        through.addColorStopRGBA(0.72, 0, 0, 0, 1);
        through.addColorStopRGBA(1, 0, 0, 0, 0);
        this._lay(cr, asked ? 'gold' : well ? 'ours' : 'red', through);
        cr.restore();
    }
});
