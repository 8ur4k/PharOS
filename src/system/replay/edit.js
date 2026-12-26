// What is done to a clip in the editor: three lanes of parts (picture, system sound, microphone), all in the time of the
// clip as it was recorded. The picture's parts that are not removed, one after the other, are the result.
export const RAMP = 0.012;      // seconds from one volume to the next, so nothing clicks
const SMALL = 0.04, NEAR = 0.0005;

const part = (start, end) => ({start, end, gain: 1, fadeIn: 0, fadeOut: 0, look: '', removed: false, closed: false});
const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);

export class Edit {
    // sounds: the lanes of the clip with sound in it: system, mic, other
    constructor(duration, sounds) {
        this.duration = duration;
        this.sounds = sounds;
        this.lanes = Object.fromEntries(['video', ...sounds].map(lane => [lane, [part(0, duration)]]));
        this.muted = [];        // whole lanes
    }

    copy() {
        const other = Object.create(Edit.prototype);
        const lanes = Object.fromEntries(Object.entries(this.lanes).map(([lane, parts]) => [lane, parts.map(p => ({...p}))]));
        return Object.assign(other, {duration: this.duration, sounds: this.sounds, lanes, muted: [...this.muted]});
    }

    same(other) {
        return JSON.stringify([this.lanes, this.muted]) === JSON.stringify([other.lanes, other.muted]);
    }

    index(lane, t) {
        const i = this.lanes[lane].findIndex(p => t < p.end);
        return i < 0 ? this.lanes[lane].length - 1 : i;
    }

    // a removed part between two others stays as a black, silent gap until it is closed
    isGap(i) {
        const all = this.lanes.video;
        return !!all[i]?.removed && !all[i].closed && all.slice(0, i).some(p => !p.removed) && all.slice(i + 1).some(p => !p.removed);
    }

    // what the result is made of: [start, end]
    get kept() {
        const out = [];
        this.lanes.video.forEach((p, i) => {
            if (p.removed && !this.isGap(i))
                return;
            if (out.length && Math.abs(out.at(-1)[1] - p.start) < NEAR)
                out.at(-1)[1] = p.end;
            else
                out.push([p.start, p.end]);
        });
        return out;
    }

    get length() {
        return this.kept.reduce((sum, [a, b]) => sum + b - a, 0);
    }

    // ---- where things stand on the time line: closed gaps take no room
    get shown() {
        return this.lanes.video.filter(p => !(p.removed && p.closed)).reduce((sum, p) => sum + p.end - p.start, 0);
    }

    toLine(t) {
        let x = 0;
        for (const p of this.lanes.video) {
            if (p.removed && p.closed)
                continue;
            if (t <= p.end)
                return x + Math.max(t - p.start, 0);
            x += p.end - p.start;
        }
        return x;
    }

    fromLine(x) {
        let last = 0;
        for (const p of this.lanes.video) {
            if (p.removed && p.closed)
                continue;
            if (x < p.end - p.start)
                return p.start + Math.max(x, 0);
            x -= p.end - p.start;
            last = p.end;
        }
        return last;
    }

    // ---- changes
    split(lane, t) {
        const i = this.index(lane, t), p = this.lanes[lane][i];
        if (t - p.start < 0.005 || p.end - t < 0.005)
            return;
        const a = {...p, end: t, fadeOut: 0}, b = {...p, start: t, fadeIn: 0};
        a.fadeIn = Math.min(a.fadeIn, t - a.start);
        b.fadeOut = Math.min(b.fadeOut, b.end - t);
        this.lanes[lane].splice(i, 1, a, b);
    }

    // everything inside the selection {lane, start, end}, which is cut out at its edges first
    change({lane, start, end}, how) {
        this.split(lane, start);
        this.split(lane, end);
        for (const p of this.lanes[lane]) {
            if (p.start >= start - 0.006 && p.end <= end + 0.006)
                how(p);
        }
    }

    parts({lane, start, end}) {
        return this.lanes[lane].filter(p => p.end > start + NEAR && p.start < end - NEAR);
    }

    // the edge between part i - 1 and part i
    move(lane, i, t) {
        const a = this.lanes[lane][i - 1], b = this.lanes[lane][i];
        a.end = b.start = clamp(t, a.start + SMALL, b.end - SMALL);
        for (const p of [a, b]) {
            p.fadeIn = Math.min(p.fadeIn, p.end - p.start);
            p.fadeOut = Math.min(p.fadeOut, p.end - p.start);
        }
    }

    get first() {
        return this.lanes.video.find(p => !p.removed)?.start ?? 0;
    }

    get last() {
        return this.lanes.video.findLast(p => !p.removed)?.end ?? this.duration;
    }

    // drags the beginning or the end of the whole
    trim(end, t) {
        const all = this.lanes.video, edge = end ? clamp(t, this.first + 0.2, this.duration) : clamp(t, 0, this.last - 0.2);
        const closed = !end && all[0].removed && all[0].closed;
        const rest = all.filter(p => end ? p.start < edge - NEAR : p.end > edge + NEAR), near = end ? rest.at(-1) : rest[0];
        near[end ? 'end' : 'start'] = edge;
        near.fadeIn = Math.min(near.fadeIn, near.end - near.start);
        near.fadeOut = Math.min(near.fadeOut, near.end - near.start);
        const cut = {...part(end ? edge : 0, end ? this.duration : edge), removed: true, closed};
        if (cut.end - cut.start > NEAR)
            rest.splice(end ? rest.length : 0, 0, cut);
        this.lanes.video = rest.reduce((out, p) => {
            if (out.at(-1)?.removed && p.removed)
                Object.assign(out.at(-1), {end: p.end, closed: out.at(-1).closed && p.closed});
            else
                out.push(p);
            return out;
        }, []);
    }

    // ---- for the pictures and the sound
    // the volume of a lane at one moment, for the time line
    level(lane, t) {
        const p = this.lanes[lane][this.index(lane, t)];
        return this.muted.includes(lane) ? 0 : p.gain * (p.fadeIn ? Math.min((t - p.start) / p.fadeIn, 1) : 1) * (p.fadeOut ? Math.min((p.end - t) / p.fadeOut, 1) : 1);
    }

    // the same as points [time, volume], straight lines between them
    volumes(lane) {
        if (this.muted.includes(lane))
            return [[0, 0]];
        const points = [], all = this.lanes[lane];
        all.forEach((p, i) => {
            const r = Math.min(RAMP / 2, (p.end - p.start) / 2), a = p.start + (i ? r : 0), b = p.end - (i < all.length - 1 ? r : 0);
            points.push([a, p.fadeIn ? 0 : p.gain], [b, p.fadeOut ? 0 : p.gain]);
            if (p.fadeIn)
                points.push([Math.min(p.start + p.fadeIn, b), p.gain]);
            if (p.fadeOut)
                points.push([Math.max(p.end - p.fadeOut, a), p.gain]);
        });
        const gaps = this.lanes.video.filter((_p, i) => this.isGap(i));
        const at = t => {
            const next = points.findIndex(([time]) => time >= t);
            if (next <= 0)
                return points.at(next)[1];
            const [[t0, v0], [t1, v1]] = [points[next - 1], points[next]];
            return t1 > t0 ? v0 + (v1 - v0) * (t - t0) / (t1 - t0) : v1;
        };
        points.sort((a, b) => a[0] - b[0]);
        if (!gaps.length)
            return points;
        const around = gaps.flatMap(g => [[g.start - RAMP, at(g.start - RAMP)], [g.start, 0], [g.end, 0], [g.end + RAMP, at(g.end + RAMP)]]);
        return [...points.filter(([t]) => !gaps.some(g => t > g.start - RAMP && t < g.end + RAMP)), ...around].sort((a, b) => a[0] - b[0]);
    }

    // where the picture is not as it was recorded: {start, end, look, fadeIn, fadeOut}
    get looks() {
        return this.lanes.video.map((p, i) => this.isGap(i) ? {...p, look: 'black', fadeIn: 0, fadeOut: 0} : p)
            .filter(p => (!p.removed || p.look === 'black') && (p.look || p.fadeIn || p.fadeOut));
    }
}
