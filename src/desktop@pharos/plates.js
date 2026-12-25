// Artwork that comes with an installed app, brought to the same shape as ours.
// A full tile, or a disc of one colour, keeps its own colours, which run on to our
// outline; a loose logo is set on a white tile at a steady size. Results are kept
// in the user's cache until the artwork or this file changes.
import cairo from 'cairo';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';

const N = 256, EDGE = 452 / 512, OX = 30 / 512, OY = 26 / 512, RAYS = 1024;

export class Plates {
    constructor(dir, settings) {
        const [, raw] = dir.get_child('icons.json').load_contents(null);
        this._ours = new Set(JSON.parse(new TextDecoder().decode(raw)));
        this._made = new Map();
        this._cache = GLib.build_filenamev([GLib.get_user_cache_dir(), 'pharos', 'tiles']);
        GLib.mkdir_with_parents(this._cache, 0o755);
        this._since = this._changed(dir.get_child('plates.js'));
        this._theme = new St.IconTheme();
        const original = this._original = Shell.App.prototype.create_icon_texture;
        const self = this;
        Shell.App.prototype.create_icon_texture = function (size) {
            if (St.Settings.get().gtk_icon_theme !== 'PharOS')
                return original.call(this, size);
            const icon = this.get_icon(), names = icon instanceof Gio.ThemedIcon ? icon.get_names() : [];
            if (names.includes('org.gnome.Calendar'))
                return new St.Icon({icon_name: `pharos-calendar-${new Date().getDate()}`, fallback_icon_name: 'org.gnome.Calendar', icon_size: size});
            if (!icon || !settings.get_boolean('icon-plates') || names.some(n => self._ours.has(n)))
                return original.call(this, size);
            const file = self._tile(icon, names);
            return file ? new St.Icon({gicon: new Gio.FileIcon({file}), icon_size: size}) : original.call(this, size);
        };
    }

    // not the time of the content: a package brings files that are older than what they replace
    _changed(file) {
        return file.query_info('time::changed', 0, null).get_attribute_uint64('time::changed');
    }

    _find(icon, names) {
        if (icon instanceof Gio.FileIcon)
            return icon.get_file().get_path();
        for (const n of names) {
            const f = this._theme.lookup_icon(n, N, 0)?.get_filename();
            if (f)
                return f;
        }
        return null;
    }

    _tile(icon, names) {
        const key = icon.to_string();
        if (!this._made.has(key)) {
            let file = null;
            try {
                const path = this._find(icon, names);
                if (path) {
                    const id = GLib.compute_checksum_for_string(GLib.ChecksumType.MD5, path, -1);
                    file = Gio.File.new_for_path(GLib.build_filenamev([this._cache, `${id}.png`]));
                    if (!file.query_exists(null) || this._changed(file) <= Math.max(this._since, this._changed(Gio.File.new_for_path(path))))
                        this._draw(path, file.get_path());
                }
            } catch (e) {
                logError(e, `icon tile: ${key}`);
                file = null;
            }
            this._made.set(key, file);
        }
        return this._made.get(key);
    }

    _draw(path, out) {
        const pb = GdkPixbuf.Pixbuf.new_from_file_at_scale(path, N, N, true);
        const w = pb.get_width(), h = pb.get_height(), ch = pb.get_n_channels(), rs = pb.get_rowstride(), px = pb.get_pixels();
        const alpha = pb.get_has_alpha() ? (x, y) => px[y * rs + x * ch + 3] : () => 255;
        let x0 = w, y0 = h, x1 = -1, y1 = -1;
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                if (alpha(x, y) > 200) {
                    if (x < x0) x0 = x;
                    if (x > x1) x1 = x;
                    if (y < y0) y0 = y;
                    if (y > y1) y1 = y;
                }
            }
        }
        if (x1 < x0)
            throw new Error('empty icon');
        const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
        // seen from the middle, with the sides at 1: a disc ends at 1 all around, a tile further out in the corners
        const mx = x0 + bw / 2, my = y0 + bh / 2;
        const at = (i, r) => {
            const a = i / RAYS * 2 * Math.PI, x = Math.floor(mx + Math.cos(a) * r * bw / 2), y = Math.floor(my + Math.sin(a) * r * bh / 2);
            return x < x0 || x > x1 || y < y0 || y > y1 || alpha(x, y) <= 200 ? null : px.subarray(y * rs + x * ch, y * rs + x * ch + 3);
        };
        const all = Array.from({length: RAYS}, (_, i) => i);
        const tile = () => {
            const rays = all.map(i => {
                let end = 1.42;
                while (end > 0.9 && !at(i, end))
                    end -= 0.01;
                // a little inside, where no outline or soft edge is left
                return [end - 0.04, at(i, end - 0.04)];
            });
            return rays.every(([end, colour]) => end > 0.91 && colour) && [1, 3, 5, 7].every(n => rays[n * RAYS / 8][0] > 1.06) ? rays : null;
        };
        // one colour along the edge, but for a few places where the picture runs out of the disc
        const disc = end => {
            const colours = all.map(i => at(i, end)), seen = colours.filter(c => c);
            if (seen.length < RAYS * 0.92 || all.filter(i => at(i, 0.6)).length < RAYS * 0.7)
                return null;
            const middle = [0, 1, 2].map(n => seen.map(c => c[n]).sort((a, b) => a - b)[seen.length >> 1]);
            const calm = c => c && Math.hypot(c[0] - middle[0], c[1] - middle[1], c[2] - middle[2]) < 120;
            if (colours.filter(calm).length < RAYS * 0.92)
                return null;
            let last = colours.findLast(calm);
            return colours.map(c => [end, last = calm(c) ? c : last]);
        };
        // a disc is asked further inside first, past a ring drawn around it
        const rays = Math.max(bw, bh) <= Math.min(bw, bh) * 1.15 ? tile() ?? disc(0.88) ?? disc(0.96) : null;

        const surface = pixbuf => {
            const tmp = `${out}.src`;
            pixbuf.savev(tmp, 'png', [], []);
            const made = cairo.ImageSurface.createFromPNG(tmp);
            GLib.unlink(tmp);
            return made;
        };
        const plate = cairo.ImageSurface.createFromPNG(this._theme.lookup_icon('pharos-plate', N, 0).get_filename());
        const dst = new cairo.ImageSurface(cairo.Format.ARGB32, N, N), cr = new cairo.Context(dst);
        cr.scale(N / plate.getWidth(), N / plate.getHeight());
        cr.setSourceSurface(plate, 0, 0);
        cr.paint();
        cr.identityMatrix();
        const side = EDGE * N, cx = OX * N + side / 2, cy = OY * N + side / 2;
        const k = rays ? side / Math.min(bw, bh) : side * 0.76 / Math.max(bw, bh);
        if (rays) {
            for (let i = 0; i <= 120; i++) {
                const t = i / 60 * Math.PI, c = Math.cos(t), s = Math.sin(t);
                cr.lineTo(cx + side / 2 * Math.sign(c) * Math.abs(c) ** 0.4, cy + side / 2 * Math.sign(s) * Math.abs(s) ** 0.4);
            }
            cr.closePath();
            cr.clip();
        }
        cr.translate(cx, cy);
        cr.scale(k, k);
        cr.setSourceSurface(surface(pb), -mx, -my);
        cr.paint();
        if (rays) {
            // from its edge outwards every ray keeps the colour it had there
            const rim = new Uint8Array(N * N * 4);
            for (let y = 0; y < N; y++) {
                for (let x = 0; x < N; x++) {
                    const u = (x + 0.5 - cx) / k / bw * 2, v = (y + 0.5 - cy) / k / bh * 2;
                    const [end, colour] = rays[Math.round((Math.atan2(v, u) / 2 / Math.PI + 1) * RAYS) % RAYS];
                    const cover = Math.min(1, (Math.hypot(u, v) - end) * side / 2 + 0.5);
                    if (cover > 0)
                        rim.set([...colour, cover * 255], (y * N + x) * 4);
                }
            }
            cr.identityMatrix();
            cr.setSourceSurface(surface(GdkPixbuf.Pixbuf.new_from_bytes(new GLib.Bytes(rim), GdkPixbuf.Colorspace.RGB, true, 8, N, N, N * 4)), 0, 0);
            cr.paint();
        }
        cr.$dispose();
        dst.writeToPNG(out);
    }

    destroy() {
        Shell.App.prototype.create_icon_texture = this._original;
    }
}
