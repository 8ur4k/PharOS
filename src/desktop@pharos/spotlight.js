// Search: one field in the middle of the screen for apps, settings, files and sums.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {loadRemoteSearchProviders} from 'resource:///org/gnome/shell/ui/remoteSearch.js';

import {EASE, Signals, modalActor, openUri} from './util.js';

const WIDTH = 660, FIELD = 56, ROW = 44, MOST = 9;
const PER_SOURCE = {'org.gnome.Nautilus.desktop': 5, 'org.gnome.Settings.desktop': 3};

// Numbers the way the language writes them: 1.234,5 here is 1,234.5 there. The other sign
// counts as thousands only where it stands before groups of three.
const POINT = (1.5).toLocaleString().includes(',') ? ',' : '.';
function plainNumbers(text, point = POINT) {
    const other = point === ',' ? '.' : ',';
    return text.replace(/[\u0660-\u0669\u06f0-\u06f9]/g, d => d.charCodeAt(0) & 15).replace(/\u066b/g, '.').replace(/\u066c/g, '')
        .replace(/[\d.,]+/g, n => {
            const groups = new RegExp(`^\\d{1,3}(\\${other}\\d{3})+(\\${point}\\d*)?$`).test(n);
            return (groups ? n.replaceAll(other, '') : n).replaceAll(',', '.');
        });
}

// 2+3*4, 15%, (1,5+2)^2: null when it is not a sum
export function calculate(text, point = POINT) {
    const s = plainNumbers(text.replace(/\s+/g, ''), point).replace(/×/g, '*').replace(/÷/g, '/').replace(/=$/, '');
    if (!/^[\d.+\-*/()%^]+$/.test(s) || !/\d/.test(s) || !/\d[+\-*/%^]|\)/.test(s))
        return null;
    let i = 0;
    const eat = c => s[i] === c && ++i;
    const atom = () => {
        if (eat('-'))
            return -power();
        if (eat('+'))
            return power();
        if (eat('(')) {
            const v = sum();
            if (!eat(')'))
                throw new Error('open bracket');
            return v;
        }
        const m = /^(\d+\.?\d*|\.\d+)/.exec(s.slice(i));
        if (!m)
            throw new Error('no number');
        i += m[0].length;
        return Number(m[0]);
    };
    const percent = () => {
        let v = atom();
        while (eat('%'))
            v /= 100;
        return v;
    };
    const power = () => {
        const v = percent();
        return eat('^') ? v ** power() : v;
    };
    const product = () => {
        let v = power();
        for (;;) {
            if (eat('*'))
                v *= power();
            else if (eat('/'))
                v /= power();
            else
                return v;
        }
    };
    const sum = () => {
        let v = product();
        for (;;) {
            if (eat('+'))
                v += product();
            else if (eat('-'))
                v -= product();
            else
                return v;
        }
    };
    try {
        const v = sum();
        return i === s.length && Number.isFinite(v) ? Number(v.toPrecision(12)) : null;
    } catch {
        return null;
    }
}

export class Spotlight {
    constructor(dock) {
        this._dock = dock;
        this.isOpen = false;
        this._signals = new Signals();
        this._found = new Map();        // source -> rows
        this._rows = [];
        this._chosen = 0;
        this.sf = St.ThemeContext.get_for_stage(global.stage).scale_factor;

        const lm = Main.layoutManager;
        this.actor = new St.Widget({name: 'pharosSpotlight', reactive: true, visible: false, layout_manager: new Clutter.FixedLayout()});
        lm.addTopChrome(this.actor, {affectsStruts: false, trackFullscreen: false});
        lm.uiGroup.set_child_below_sibling(this.actor, lm.keyboardBox.get_parent());
        this.actor.hide();
        this.surface = new St.BoxLayout({style_class: 'pharos-find', orientation: Clutter.Orientation.VERTICAL, reactive: true, clip_to_allocation: true});
        this.surface.set_pivot_point(0.5, 0);
        this.actor.add_child(this.surface);
        this._entry = new St.Entry({
            style_class: 'pharos-find-field', hint_text: _('Search'), can_focus: true, x_expand: true,
            primary_icon: new St.Icon({icon_name: 'edit-find-symbolic', style_class: 'pharos-find-icon'}),
        });
        this._entry.set_height(FIELD * this.sf);
        this.surface.add_child(this._entry);
        this._list = new St.BoxLayout({style_class: 'pharos-find-list', orientation: Clutter.Orientation.VERTICAL});
        this.surface.add_child(this._list);
        this._entry.clutter_text.connect('text-changed', () => this._search());

        const click = new Clutter.ClickGesture({recognize_on_press: true});
        click.connect('may-recognize', () => {
            const [x, y] = global.get_pointer(), [sx, sy] = this.surface.get_transformed_position(), [w, h] = this.surface.get_transformed_size();
            return x < sx || x > sx + w || y < sy || y > sy + h;
        });
        click.connect('recognize', () => this.close());
        this.actor.add_action(click);
        const keys = new Clutter.KeyController();
        keys.connect('key-press', () => this._key(keys.get_key()[1]));
        this.actor.add_action_full('pharos-find-keys', Clutter.EventPhase.CAPTURE, keys);

        this._choice = new Gio.Settings({schema_id: 'org.gnome.desktop.search-providers'});
        const stale = () => (this._sources = null);
        this._signals.on(this._choice, 'changed', stale);
        this._signals.on(Shell.AppSystem.get_default(), 'installed-changed', stale);
        this._signals.on(lm, 'monitors-changed', () => this.close(false));
        this._signals.on(Main.overview, 'showing', () => this.close(false));
    }

    // the glass draws in this area while the surface grows and shrinks inside it
    get canvas() {
        const p = 44 * this.sf;
        return [this.surface.x + this.actor.x - p, this.surface.y + this.actor.y - p, WIDTH * this.sf + 2 * p, (FIELD + MOST * ROW + 90) * this.sf + 2 * p];
    }

    // ---- searching
    _search() {
        this._stop?.cancel();
        if (this._later)
            GLib.source_remove(this._later);
        this._later = 0;
        const q = this._entry.text.trim(), had = this._found;
        this._found = new Map();
        if (!q) {
            this._show();
            return;
        }
        const value = calculate(q);
        if (value !== null) {
            const text = value.toLocaleString(undefined, {maximumFractionDigits: 10});
            this._found.set('sum', [{name: text, detail: _('Press Return to copy'), icon: size => new St.Icon({icon_name: 'org.gnome.Calculator', icon_size: size}), run: () =>
                St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, text)}]);
        }
        const sys = Shell.AppSystem.get_default(), low = q.toLocaleLowerCase();
        const rank = a => {
            const n = a.get_name().toLocaleLowerCase();
            return n.startsWith(low) ? 0 : n.split(/\s+/).some(w => w.startsWith(low)) ? 1 : 2;
        };
        const apps = Shell.AppSystem.search(q).flat().map(id => sys.lookup_app(id)).filter(a => a?.get_app_info()?.should_show());
        apps.sort((a, b) => rank(a) - rank(b));
        this._found.set('apps', apps.slice(0, 4).map(app => ({
            name: app.get_name(), detail: _('App'), icon: size => app.create_icon_texture(size), run: () => this._dock.launchFrom(app),
        })));
        // what the slower sources said a moment ago stays until they answer again
        for (const [k, rows] of had) {
            if (typeof k === 'object')
                this._found.set(k, rows);
        }
        this._show();
        const stop = this._stop = new Gio.Cancellable();
        this._later = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, 70, () => {
            this._later = 0;
            this._sources ??= loadRemoteSearchProviders(this._choice).filter(s => s.id !== 'org.gnome.Calculator.desktop');
            const terms = q.split(/\s+/);
            for (const source of this._sources)
                this._ask(source, terms, stop).catch(logError);
        });
    }

    async _ask(source, terms, stop) {
        const ids = source.filterResults(await source.getInitialResultSet(terms, stop) ?? [], PER_SOURCE[source.id] ?? 2);
        const metas = ids.length && !stop.is_cancelled() ? await source.getResultMetas(ids, stop) : [];
        if (stop.is_cancelled() || !this.isOpen)
            return;
        this._found.set(source, metas.map(m => ({
            name: m.name, detail: m.description?.split('\n')[0] || source.appInfo.get_name(),
            icon: size => m.createIcon(size) ?? new St.Icon({gicon: source.appInfo.get_icon(), icon_size: size}),
            run: () => {
                if (m.clipboardText)
                    St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, m.clipboardText);
                source.activateResult(m.id, terms);
            },
        })));
        this._show();
    }

    _show() {
        const q = this._entry.text.trim();
        let rows = [...this._found.values()].flat().slice(0, MOST - 1);
        if (q) {
            rows.push({
                name: _('Search the web for “%s”').format(q), detail: '', icon: size => new St.Icon({icon_name: 'web-browser-symbolic', icon_size: size - 6}),
                run: () => openUri(`https://www.google.com/search?q=${encodeURIComponent(q)}`),
            });
        }
        this._list.destroy_all_children();
        this._rows = rows;
        this._chosen = 0;
        rows.forEach((r, n) => {
            const row = new St.Button({style_class: 'pharos-find-row', reactive: true, track_hover: true});
            row.set_height(ROW * this.sf);
            const line = new St.BoxLayout({x_expand: true});
            const pic = new St.Bin({child: r.icon(28), y_align: Clutter.ActorAlign.CENTER, x_align: Clutter.ActorAlign.CENTER, width: 34 * this.sf});
            line.add_child(pic);
            const name = new St.Label({text: r.name, style_class: 'pharos-find-name', y_align: Clutter.ActorAlign.CENTER});
            name.clutter_text.ellipsize = 3;
            line.add_child(name);
            const detail = new St.Label({text: r.detail, style_class: 'pharos-find-detail', y_align: Clutter.ActorAlign.CENTER, x_align: Clutter.ActorAlign.END, x_expand: true});
            detail.clutter_text.ellipsize = 2;
            line.add_child(detail);
            row.set_child(line);
            row.connect('clicked', () => this._run(n));
            row.connect('notify::hover', () => row.hover && this._moved() && this._choose(n));
            this._list.add_child(row);
        });
        this._list.visible = rows.length > 0;
        this._choose(0);
        const h = (FIELD + (rows.length ? rows.length * ROW + 18 : 0)) * this.sf;
        this.surface.remove_transition('height');
        this.surface.ease({height: h, duration: this.isOpen ? 130 : 0, mode: EASE});
    }

    // rows that slide in under a resting pointer do not count as chosen
    _moved() {
        const at = global.get_pointer().slice(0, 2).join(), moved = this._at !== at;
        this._at = at;
        return moved;
    }

    _choose(n) {
        const rows = this._list.get_children();
        if (!rows.length)
            return;
        this._chosen = (n + rows.length) % rows.length;
        rows.forEach((r, i) => {
            if (i === this._chosen)
                r.add_style_pseudo_class('selected');
            else
                r.remove_style_pseudo_class('selected');
        });
    }

    _run(n) {
        const row = this._rows[n];
        if (!row)
            return;
        this.close();
        row.run();
    }

    _key(sym) {
        switch (sym) {
        case Clutter.KEY_Escape:
            if (this._entry.text)
                this._entry.text = '';
            else
                this.close();
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Return:
        case Clutter.KEY_KP_Enter:
            this._run(this._chosen);
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Down:
        case Clutter.KEY_Tab:
            this._choose(this._chosen + 1);
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Up:
        case Clutter.KEY_ISO_Left_Tab:
            this._choose(this._chosen - 1);
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    // ---- open and close
    toggle() {
        if (this.isOpen)
            this.close();
        else
            this.open();
    }

    open() {
        if (this.isOpen)
            return;
        Main.overview.hide();
        this._dock.launcher?.close(false);
        const m = Main.layoutManager.currentMonitor;
        this.actor.set_position(m.x, m.y);
        this.actor.set_size(m.width, m.height);
        this.surface.set_position(Math.round((m.width - WIDTH * this.sf) / 2), Math.round(m.height * 0.21));
        this.surface.set_width(WIDTH * this.sf);
        this._entry.text = '';
        this._show();
        this.actor.show();
        this._grab = Main.pushModal(modalActor(this.actor), {actionMode: Shell.ActionMode.POPUP});
        this.isOpen = true;
        this._moved();
        this._entry.grab_key_focus();
        this.surface.set({opacity: 0, scale_x: 0.97, scale_y: 0.97});
        this.surface.ease({opacity: 255, scale_x: 1, scale_y: 1, duration: 140, mode: EASE});
    }

    close(animate = true) {
        if (!this.isOpen)
            return;
        this.isOpen = false;
        this._stop?.cancel();
        if (this._later)
            GLib.source_remove(this._later);
        this._later = 0;
        Main.popModal(this._grab);
        this._grab = null;
        this.surface.remove_all_transitions();
        if (animate)
            this.surface.ease({opacity: 0, duration: 110, mode: EASE, onComplete: () => this.actor.hide()});
        else
            this.actor.hide();
    }

    destroy() {
        this.close(false);
        this._signals.clear();
        Main.layoutManager.removeChrome(this.actor);
        this.actor.destroy();
    }
}
