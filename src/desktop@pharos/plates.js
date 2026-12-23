// Artwork that comes with an installed app, brought to the same shape as ours.
// A full tile keeps its own colours and is cut to our outline; a loose logo is
// set on a white tile at a steady size. Results are kept in the user's cache.
import cairo from 'cairo';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';

const N = 256, EDGE = 452 / 512, OX = 30 / 512, OY = 26 / 512, REV = 'v4';

export class Plates {
    constructor(dir, settings) {
        const [, raw] = dir.get_child('icons.json').load_contents(null);
        this._ours = new Set(JSON.parse(new TextDecoder().decode(raw)));
        this._made = new Map();
        this._cache = GLib.build_filenamev([GLib.get_user_cache_dir(), 'pharos', 'icons']);
        GLib.mkdir_with_parents(this._cache, 0o755);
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
                    const stamp = Gio.File.new_for_path(path).query_info('time::modified', 0, null).get_attribute_uint64('time::modified');
                    const id = GLib.compute_checksum_for_string(GLib.ChecksumType.MD5, `${REV}${path}${stamp}`, -1);
                    file = Gio.File.new_for_path(GLib.build_filenamev([this._cache, `${id}.png`]));
                    if (!file.query_exists(null))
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
        // a tile is square, solid along its sides, and covers its corners as a
        // rounded square does: at 12% in from a corner a disc is already empty
        const solid = (fx, fy) => alpha(Math.min(x1, Math.round(x0 + fx * (bw - 1))), Math.min(y1, Math.round(y0 + fy * (bh - 1)))) > 200;
        const probes = [[.11, .11], [.89, .11], [.11, .89], [.89, .89], [.03, .35], [.03, .65], [.97, .35], [.97, .65], [.35, .03], [.65, .03], [.35, .97], [.65, .97]];
        const isTile = Math.abs(bw - bh) <= Math.max(bw, bh) * 0.04 && probes.every(p => solid(...p));

        const tmp = `${out}.src`;
        pb.savev(tmp, 'png', [], []);
        const src = cairo.ImageSurface.createFromPNG(tmp);
        GLib.unlink(tmp);
        const plate = cairo.ImageSurface.createFromPNG(this._theme.lookup_icon('pharos-plate', N, 0).get_filename());
        const dst = new cairo.ImageSurface(cairo.Format.ARGB32, N, N), cr = new cairo.Context(dst);
        cr.scale(N / plate.getWidth(), N / plate.getHeight());
        cr.setSourceSurface(plate, 0, 0);
        cr.paint();
        cr.identityMatrix();
        const side = EDGE * N, cx = OX * N + side / 2, cy = OY * N + side / 2;
        if (isTile) {
            for (let i = 0; i <= 120; i++) {
                const t = i / 60 * Math.PI, c = Math.cos(t), s = Math.sin(t);
                cr.lineTo(cx + side / 2 * Math.sign(c) * Math.abs(c) ** 0.4, cy + side / 2 * Math.sign(s) * Math.abs(s) ** 0.4);
            }
            cr.closePath();
            cr.clip();
            // corners that were rounder than ours take the colour next to them
            const q = (Math.round(y0 + .11 * bh)) * rs + Math.round(x0 + .5 * bw) * ch;
            const b = (Math.round(y0 + .89 * bh)) * rs + Math.round(x0 + .5 * bw) * ch;
            const g = new cairo.LinearGradient(0, OY * N, 0, OY * N + side);
            g.addColorStopRGBA(0, px[q] / 255, px[q + 1] / 255, px[q + 2] / 255, 1);
            g.addColorStopRGBA(1, px[b] / 255, px[b + 1] / 255, px[b + 2] / 255, 1);
            cr.setSource(g);
            cr.paint();
        }
        const k = isTile ? (side + 1) / Math.min(bw, bh) : side * 0.76 / Math.max(bw, bh);
        cr.translate(cx, cy);
        cr.scale(k, k);
        cr.setSourceSurface(src, -(x0 + bw / 2), -(y0 + bh / 2));
        cr.paint();
        cr.$dispose();
        dst.writeToPNG(out);
    }

    destroy() {
        Shell.App.prototype.create_icon_texture = this._original;
    }
}
