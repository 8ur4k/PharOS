// The time line of the editor: a ruler and a row for each lane. It draws only what is in view, and only when something
// has changed; the playhead moves in a layer of its own above it.
import GObject from 'gi://GObject';
import Gdk from 'gi://Gdk?version=4.0';
import Graphene from 'gi://Graphene';
import Gsk from 'gi://Gsk?version=4.0';
import Gtk from 'gi://Gtk?version=4.0';
import Pango from 'gi://Pango';

const RULER = 26, GAP = 8, SIDE = 12, ROUND = 8, EDGE = 7, STRIP = 24;
const HIGH = {video: 72, whole: 96, sound: 56};     // whole: the picture with its sound below
const STEPS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1200];
const COLORS = {video: '#8f7bff', system: '#35c9bd', mic: '#ff9f5a', other: '#35c9bd', mix: '#35c9bd'};
const GOLD = '#f5c451';

const color = (text, alpha = 1) => {
    const c = new Gdk.RGBA();
    c.parse(text);
    c.alpha = alpha;
    return c;
};
const rect = (x, y, w, h) => new Graphene.Rect().init(x, y, Math.max(w, 0), Math.max(h, 0));
const rounded = (r, by) => {
    const made = new Gsk.RoundedRect();
    made.init_from_rect(r, by);
    return made;
};
export const clock = (s, tenths = false) => {
    const t = tenths ? Math.floor(s * 10) / 10 : Math.floor(s), h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60;
    return `${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${tenths ? (t % 60).toFixed(1).padStart(4, '0') : String(t % 60).padStart(2, '0')}`;
};

export const Timeline = GObject.registerClass({
    Signals: {
        'scrub': {param_types: [GObject.TYPE_DOUBLE]},          // the playhead is moved there
        'grab': {},                                             // an edge is about to be moved
        'edge': {param_types: [GObject.TYPE_JSOBJECT, GObject.TYPE_DOUBLE]},
        'select': {param_types: [GObject.TYPE_JSOBJECT, GObject.TYPE_BOOLEAN]},     // {lane, start, end} or null, in addition
        'close-gap': {param_types: [GObject.TYPE_INT]},
        'panel': {param_types: [GObject.TYPE_STRING, GObject.TYPE_JSOBJECT, GObject.TYPE_JSOBJECT]},   // which, the part, where
        'zoomed': {},
    },
}, class Timeline extends Gtk.Widget {
    // words(part, lane): what is said on a part, as {effect, volume}
    constructor(words) {
        super({css_name: 'pharos-timeline', hexpand: true, overflow: Gtk.Overflow.HIDDEN});
        Object.assign(this, {words, zoom: 1, left: 0, pictures: [], waves: {}, selection: [], rows: [], spots: [], gold: color(GOLD)});

        const drag = new Gtk.GestureDrag();
        drag.connect('drag-begin', (_g, x, y) => this._begin(x, y, !!(drag.get_current_event_state() & Gdk.ModifierType.SHIFT_MASK)));
        drag.connect('drag-update', (_g, dx) => this._drag(dx));
        drag.connect('drag-end', () => this._end());
        this.add_controller(drag);

        const right = new Gtk.GestureClick({button: 3});
        right.connect('pressed', (_g, _n, x, y) => {
            const lane = this._laneAt(y), part = lane && this._partAt(lane, x);
            if (part)
                this.emit('panel', 'menu', {lane, ...part}, {x, y, w: 1, h: 1});
        });
        this.add_controller(right);

        const move = new Gtk.EventControllerMotion();
        move.connect('motion', (_c, x, y) => {
            this._x = x;
            const what = this._what(x, y);
            this.set_cursor_from_name(/edge|begin|end/.test(what.kind) ? 'col-resize' : what.kind === 'spot' ? 'pointer' : null);
        });
        this.add_controller(move);

        const wheel = new Gtk.EventControllerScroll({flags: Gtk.EventControllerScrollFlags.BOTH_AXES});
        wheel.connect('scroll', (_c, dx, dy) => {
            const state = wheel.get_current_event_state(), step = wheel.get_unit() === Gdk.ScrollUnit.WHEEL ? 60 : 1;
            if (state & Gdk.ModifierType.CONTROL_MASK)
                this.zoomBy(Math.exp(-dy * step / 200), this._x);
            else if (dx || state & Gdk.ModifierType.SHIFT_MASK)
                this.scrollTo(this.left + (dx || dy) * step);
            else
                return Gdk.EVENT_PROPAGATE;
            return Gdk.EVENT_STOP;
        });
        this.add_controller(wheel);

        const pinch = new Gtk.GestureZoom();
        let before = 1;
        pinch.connect('begin', () => (before = 1));
        pinch.connect('scale-changed', (_g, scale) => {
            this.zoomBy(scale / before, this._x);
            before = scale;
        });
        this.add_controller(pinch);
    }

    show(edit, selection, lanes) {
        Object.assign(this, {edit, selection});
        const whole = lanes.length === 1 && edit.sounds.length > 0;
        let y = RULER + GAP;
        this.rows = lanes.map(lane => {
            const h = lane !== 'video' ? HIGH.sound : whole ? HIGH.whole : HIGH.video, row = {lane, y, h, strip: whole ? STRIP : 0};
            y += h + GAP;
            return row;
        });
        if (this._high !== y) {
            this._high = y;
            this.queue_resize();
        }
        this.scrollTo(this.left);
    }

    vfunc_measure(orientation) {
        const size = orientation === Gtk.Orientation.VERTICAL ? this._high ?? 0 : 200;
        return [size, size, -1, -1];
    }

    // ---- between time and place
    get _wide() {
        return Math.max(this.get_width() - 2 * SIDE, 1) * this.zoom;
    }

    x(t) {
        return SIDE - this.left + this.edit.toLine(t) / Math.max(this.edit.shown, 0.01) * this._wide;
    }

    t(x) {
        return this.edit.fromLine((x - SIDE + this.left) / this._wide * this.edit.shown);
    }

    scrollTo(left) {
        this.left = Math.min(Math.max(left, 0), this._wide - Math.max(this.get_width() - 2 * SIDE, 1));
        this.queue_draw();
        this.emit('zoomed');
    }

    // what lies under the pointer stays there
    zoomBy(by, x = this.get_width() / 2) {
        const at = (x - SIDE + this.left) / this._wide;
        this.zoom = Math.min(Math.max(this.zoom * by, 1), Math.max(this.edit.duration * 100 / Math.max(this.get_width(), 1), 1));
        this.scrollTo(at * this._wide - x + SIDE);
    }

    // keeps the playhead in view while it plays
    follow(t) {
        const x = this.x(t);
        if (this.zoom > 1 && (x < SIDE || x > this.get_width() - SIDE))
            this.scrollTo(this.left + x - SIDE - 20);
    }

    // ---- the pointer
    _laneAt(y) {
        return this.rows.find(row => y >= row.y && y < row.y + row.h)?.lane;
    }

    _partAt(lane, x) {
        const parts = this.edit.lanes[lane], i = this.edit.index(lane, this.t(x));
        return x >= SIDE - this.left && x <= this.x(this.edit.duration) ? {i, start: parts[i].start, end: parts[i].end} : null;
    }

    _what(x, y) {
        if (y < RULER)
            return {kind: 'scrub'};
        const spot = this.spots.find(s => x >= s.x && x < s.x + s.w && y >= s.y && y < s.y + s.h);
        if (spot)
            return {kind: 'spot', spot};
        const lane = this._laneAt(y);
        if (!lane)
            return {kind: 'nothing'};
        const near = t => Math.abs(this.x(t) - x) < EDGE;
        if (lane === 'video' && near(this.edit.first))
            return {kind: 'begin'};
        if (lane === 'video' && near(this.edit.last))
            return {kind: 'end'};
        const i = this.edit.lanes[lane].findIndex((p, n) => n && near(p.start));
        return i > 0 ? {kind: 'edge', lane, i} : {kind: 'part', lane};
    }

    _begin(x, y, more) {
        const what = this._now = {...this._what(x, y), x, more};
        if (what.kind === 'scrub')
            this.emit('scrub', this.t(x));
        else if (/edge|begin|end/.test(what.kind))
            this.emit('grab');
        else if (what.kind === 'nothing')
            this.emit('select', null, false);
    }

    _drag(dx) {
        const now = this._now, x = now.x + dx;
        if (now.kind === 'scrub') {
            this.emit('scrub', this.t(x));
        } else if (/edge|begin|end/.test(now.kind)) {
            this.emit('edge', now, this.t(x));
        } else if (now.kind === 'part' && (now.range || Math.abs(dx) > 5)) {
            const [start, end] = [this.t(now.x), this.t(x)].sort((a, b) => a - b);
            // a further range is added once, then it grows
            this.emit('select', {lane: now.lane, start, end}, now.more);
            now.range = true;
        }
    }

    _end() {
        const {kind, lane, x, more, range, spot} = this._now;
        if (kind === 'spot') {
            spot.act();
        } else if (kind === 'part' && !range) {
            const part = this._partAt(lane, x);
            this.emit('select', part && {lane, start: part.start, end: part.end, whole: true}, more);
        }
    }

    // ---- the picture
    vfunc_snapshot(snapshot) {
        if (!this.edit)
            return;
        const width = this.get_width();
        this.spots = [];
        this._ruler(snapshot, width);
        for (const row of this.rows)
            this._row(snapshot, row, width);
        for (const {lane, start, end} of this.selection) {
            const row = this.rows.find(r => r.lane === lane);
            if (!row)
                continue;
            const x = this.x(start), box = rect(x, row.y, this.x(end) - x, row.h);
            snapshot.append_border(rounded(box, ROUND), [2, 2, 2, 2], Array(4).fill(this.gold));
        }
    }

    _text(snapshot, text, x, y, ink, size = 10) {
        const layout = this.create_pango_layout(text), font = Pango.FontDescription.from_string(`Semi-Bold ${size}`);
        layout.set_font_description(font);
        snapshot.save();
        snapshot.translate(new Graphene.Point({x, y}));
        snapshot.append_layout(layout, ink);
        snapshot.restore();
        return layout.get_pixel_size();
    }

    _ruler(snapshot, width) {
        const second = this._wide / Math.max(this.edit.shown, 0.01), step = STEPS.find(s => s * second > 70) ?? 3600;
        const ink = color('#ffffff', 0.55), line = color('#ffffff', 0.2);
        for (let n = Math.floor((this.left - SIDE) / second / step); ; n++) {
            const x = SIDE - this.left + n * step * second;
            if (x > width || n * step > this.edit.shown + 0.001)
                break;
            if (n < 0)
                continue;
            snapshot.append_color(line, rect(Math.round(x), RULER - 8, 1, 8));
            for (let k = 1; k < 5; k++)
                snapshot.append_color(line, rect(Math.round(x + k * step * second / 5), RULER - 4, 1, 4));
            if (x + 34 < width)
                this._text(snapshot, clock(n * step, step < 1), x + 7, 3, ink, 8);
        }
    }

    _row(snapshot, row, width) {
        const {lane, y, h} = row;
        this.edit.lanes[lane].forEach((part, i) => {
            if (part.removed && part.closed)
                return;
            const x0 = this.x(part.start), x1 = this.x(part.end), box = rect(x0 + 0.5, y, x1 - x0 - 1, h), shape = rounded(box, ROUND);
            if (x1 < 0 || x0 > width)
                return;
            if (part.removed) {
                this._removed(snapshot, part, i, row, x0, x1, box);
                return;
            }
            snapshot.push_rounded_clip(shape);
            snapshot.append_color(color(COLORS[lane], 0.28), box);
            const from = Math.max(x0, 0), to = Math.min(x1, width);
            if (lane === 'video')
                this._pictures(snapshot, part, x0, x1, from, to, y, h - row.strip);
            if (lane !== 'video' || row.strip)
                this._wave(snapshot, lane === 'video' ? this.edit.sounds : [lane], from, to, y + h - (row.strip || h), row.strip || h);
            this._fades(snapshot, part, x0, x1, y, h);
            snapshot.pop();
            snapshot.append_border(shape, [1, 1, 1, 1], Array(4).fill(color('#ffffff', 0.18)));
            this._badges(snapshot, part, row, x0, x1);
        });
        if (lane === 'video') {
            for (const t of [this.edit.first, this.edit.last]) {
                const handle = rect(this.x(t) - 2.5, y + h / 2 - 14, 5, 28);
                snapshot.push_rounded_clip(rounded(handle, 2.5));
                snapshot.append_color(color('#ffffff', 0.95), handle);
                snapshot.pop();
            }
            return;
        }
        // where the picture is cut out no sound is heard either
        for (const {start, end} of this.edit.lanes.video.filter(p => p.removed && !p.closed))
            snapshot.append_color(color('#0d0818', 0.78), rect(this.x(start), y, this.x(end) - this.x(start), h));
    }

    _removed(snapshot, part, i, {lane, y, h}, x0, x1, box) {
        const cr = snapshot.append_cairo(box);
        cr.setSourceRGBA(1, 1, 1, 0.3);
        cr.setDash([4, 4], 0);
        cr.setLineWidth(1);
        cr.rectangle(Math.max(x0, -10) + 1.5, y + 1, Math.min(x1, this.get_width() + 10) - Math.max(x0, -10) - 3, h - 2);
        cr.stroke();
        cr.$dispose();
        if (!this.edit.isGap(i) || x1 - x0 < 26)
            return;
        const x = (x0 + x1) / 2 - 12, at = rect(x, y + h / 2 - 12, 24, 24);
        snapshot.push_rounded_clip(rounded(at, 12));
        snapshot.append_color(color('#ffffff', 0.9), at);
        snapshot.pop();
        const sign = snapshot.append_cairo(at), my = y + h / 2;
        sign.setSourceRGBA(0.2, 0.12, 0.35, 1);
        sign.setLineWidth(2);
        for (const [cx, way] of [[x + 9, 1], [x + 15, -1]]) {
            sign.moveTo(cx - 3 * way, my - 4);
            sign.lineTo(cx + way, my);
            sign.lineTo(cx - 3 * way, my + 4);
        }
        sign.stroke();
        sign.$dispose();
        this.spots.push({x, y: my - 12, w: 24, h: 24, lane, act: () => this.emit('close-gap', i)});
    }

    _pictures(snapshot, part, x0, x1, from, to, y, h) {
        const [one] = this.pictures;
        if (one) {
            const w = one.get_width() / one.get_height() * h;
            for (let x = x0 + Math.floor((from - x0) / w) * w; x < to; x += w) {
                const at = Math.min(part.start + (x + w / 2 - x0) / Math.max(x1 - x0, 1) * (part.end - part.start), part.end) / this.edit.duration;
                snapshot.append_texture(this.pictures[Math.min(Math.floor(at * this.pictures.length), this.pictures.length - 1)], rect(x, y, w + 0.5, h));
            }
        }
        const veil = {black: ['#000000', 0.78], blur: ['#ffffff', 0.25], pixelate: [COLORS.video, 0.4]}[part.look];
        if (veil)
            snapshot.append_color(color(...veil), rect(x0, y, x1 - x0, h));
    }

    _wave(snapshot, lanes, from, to, y, h) {
        const waves = lanes.filter(lane => this.waves[lane]);
        if (!waves.length || to <= from)
            return;
        const cr = snapshot.append_cairo(rect(from, y, to - from, h)), mid = y + h / 2;
        for (let x = Math.floor(from); x < to; x += 3) {
            const t0 = this.t(x), t1 = this.t(x + 3);
            const v = Math.max(...waves.map(lane => {
                const wave = this.waves[lane], n = wave.length / this.edit.duration;
                let top = 0;
                for (let k = Math.floor(t0 * n); k <= Math.min(Math.floor(t1 * n), wave.length - 1); k++)
                    top = Math.max(top, wave[k]);
                return top * this.edit.level(lane, t0);
            }));
            const half = Math.max(Math.min(v, 1) * (h / 2 - 3), 0.5);
            cr.rectangle(x, mid - half, 2, half * 2);
        }
        const c = color(COLORS[lanes[0]]);
        cr.setSourceRGBA(c.red, c.green, c.blue, 1);
        cr.fill();
        cr.$dispose();
    }

    _fades(snapshot, part, x0, x1, y, h) {
        const wide = (x1 - x0) / (part.end - part.start);
        if (!part.fadeIn && !part.fadeOut)
            return;
        const cr = snapshot.append_cairo(rect(x0, y, x1 - x0, h));
        cr.setSourceRGBA(0, 0, 0, 0.6);
        for (const [x, w] of [[x0, part.fadeIn * wide], [x1, -part.fadeOut * wide]]) {
            cr.moveTo(x, y);
            cr.lineTo(x + w, y);
            cr.lineTo(x, y + h);
            cr.fill();
        }
        cr.$dispose();
    }

    // what is different about a part; a click opens it
    _badges(snapshot, part, {lane, y}, x0, x1) {
        const {effect, volume} = this.words(part, lane);
        let x = Math.max(x0, 0) + 6;
        for (const [which, text] of [['effect', effect], ['volume', volume]]) {
            if (!text)
                continue;
            const layout = this.create_pango_layout(text);
            layout.set_font_description(Pango.FontDescription.from_string('Semi-Bold 8.5'));
            const [w, high] = layout.get_pixel_size(), box = rect(x, y + 6, w + 14, high + 6);
            if (x + w + 14 > x1 - 4)
                return;
            snapshot.push_rounded_clip(rounded(box, (high + 6) / 2));
            snapshot.append_color(color('#1a1030', 0.82), box);
            snapshot.pop();
            snapshot.save();
            snapshot.translate(new Graphene.Point({x: x + 7, y: y + 9}));
            snapshot.append_layout(layout, color('#ffffff'));
            snapshot.restore();
            const place = {x, y: y + 6, w: w + 14, h: high + 6};
            this.spots.push({...place, act: () => this.emit('panel', which, {lane, start: part.start, end: part.end}, place)});
            x += w + 20;
        }
    }
});

// the line that moves; nothing else is drawn anew for it
export const Playhead = GObject.registerClass(class Playhead extends Gtk.Widget {
    constructor(line) {
        super({can_target: false, hexpand: true, vexpand: true, overflow: Gtk.Overflow.HIDDEN});
        this._line = line;
        line.connect('zoomed', () => this.queue_draw());
    }

    move(t) {
        this._t = t;
        this.queue_draw();
    }

    vfunc_snapshot(snapshot) {
        if (this._t === undefined || !this._line.edit)
            return;
        const x = this._line.x(this._t), knob = rect(x - 6, 6, 12, 14), gold = this._line.gold;
        snapshot.append_color(gold, rect(x - 0.75, 12, 1.5, this.get_height()));
        snapshot.push_rounded_clip(rounded(knob, 4));
        snapshot.append_color(gold, knob);
        snapshot.pop();
    }
});
