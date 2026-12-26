#!/usr/bin/gjs -m
// PharOS Video Editor: cuts, covers and mixes a clip and writes the result in the background. What is done to the clip
// is in edit.js, the time line in timeline.js, playing and writing in film.js.
import Adw from 'gi://Adw?version=1';
import GLib from 'gi://GLib';
import GLibUnix from 'gi://GLibUnix';
import Gettext from 'gettext';
import Gio from 'gi://Gio';
import Gdk from 'gi://Gdk?version=4.0';
import Gtk from 'gi://Gtk?version=4.0';
import System from 'system';

import {Edit} from './edit.js';
import {Player, outcome, pictures, still, wave, write} from './film.js';
import {Cancelled, SCHEMA, clipsFolder, exists, freePath, probe, sweep} from './media.js';
import {Playhead, Timeline, clock} from './timeline.js';

Gettext.bindtextdomain('pharos', '/usr/share/pharos/locale');
const _ = text => Gettext.dgettext('pharos', text);
const fill = (text, ...words) => text.replace(/%s/g, () => words.shift());

Gio._promisify(Gtk.FileDialog.prototype, 'open', 'open_finish');
Gio._promisify(Adw.AlertDialog.prototype, 'choose', 'choose_finish');

const {VERTICAL} = Gtk.Orientation, {CENTER, START, END} = Gtk.Align;
const settings = new Gio.Settings({schema_id: 'org.gnome.shell.extensions.pharos.editor'});
const KEYS = ['replace', 'container', 'codec', 'quality', 'height', 'fps', 'lanes', 'clean'];
const LOOKS = () => [['', _('None')], ['blur', _('Blurred')], ['pixelate', _('Pixelated')], ['black', _('Black')]];
const SIGNS = {video: 'video-x-generic-symbolic', system: 'audio-volume-high-symbolic', mic: 'audio-input-microphone-symbolic'};
const percent = v => v.toLocaleString(undefined, {style: 'percent', maximumFractionDigits: 0});
const seconds = v => new Intl.NumberFormat(undefined, {style: 'unit', unit: 'second', unitDisplay: 'short', maximumFractionDigits: 1}).format(v);
const box = (orientation, spacing, ...children) => {
    const made = new Gtk.Box({orientation, spacing});
    children.forEach(child => made.append(child));
    return made;
};
const row = (spacing, ...children) => box(Gtk.Orientation.HORIZONTAL, spacing, ...children);
const label = (text, ...css_classes) => new Gtk.Label({label: text, css_classes, xalign: 0});
const button = (icon, tooltip_text, act, more = {}) => {
    const made = new Gtk.Button({...icon && {icon_name: icon}, tooltip_text, focus_on_click: false, valign: CENTER, ...more});
    made.connect('clicked', act);
    return made;
};
const worded = (icon, text, tooltip_text, act, more = {}) =>
    button(null, tooltip_text, act, {child: new Adw.ButtonContent({icon_name: icon, label: text}), ...more});

// Clips being written after their window has closed. The desktop shows how far they are.
const writing = new Map();     // path -> Gio.Cancellable
let leaving = false;
const say = (signal, types, ...args) => app.get_dbus_connection().emit_signal(null, '/org/pharos/VideoEditor', 'org.pharos.VideoEditor', signal, new GLib.Variant(types, args));
async function save(path, clip, edit, how) {
    const cancellable = new Gio.Cancellable(), folder = GLib.path_get_dirname(path), name = GLib.path_get_basename(path).replace(/\.[^.]*$/, '');
    let to = `${folder}/${name}.${how.container}`;
    if (!how.replace || to !== path && GLib.file_test(to, GLib.FileTest.EXISTS)) {
        const other = fill(_('%s (edited)'), name);
        for (let n = 1; ; n++) {
            to = freePath(folder, n > 1 ? `${other} ${n}` : other, how.container);
            if (!writing.has(to))
                break;
        }
    }
    writing.set(to, cancellable);
    app.hold();
    try {
        say('Writing', '(sd)', to, 0);
        // the old one goes only when the new one is complete
        await write(path, clip, edit, to, how, {cancellable, tell: part => say('Writing', '(sd)', to, part), before: () => how.replace && Gio.File.new_for_path(path).trash(null)});
        say('Written', '(sd)', to, edit.length);
    } catch (e) {
        if (!(e instanceof Cancelled))
            logError(e, 'writing');
        say('Failed', '(ss)', to, e.message);
    } finally {
        writing.delete(to);
        app.release();
        if (leaving)
            leave();
    }
}

class Window {
    constructor(path) {
        this.path = path;
        this.clip = probe(path);
        const {duration, sounds} = this.clip;
        Object.assign(this, {edit: new Edit(duration, sounds), split: false, selection: [], past: [], future: [], stop: new Gio.Cancellable()});
        this.fresh = this.edit;
        this._build();
        this.player = new Player(path, this.clip, this.edit, {
            shown: paintable => (this.view.paintable = paintable),
            ended: () => this._playing(false),
            failed: error => {
                logError(error, 'playing');
                this.toasts.add_toast(new Adw.Toast({title: _('This video can’t be played.')}));
            },
        });
        this._show();
        this.win.present();
        pictures(path, this.clip, Math.min(Math.max(Math.round(duration / 2), 12), 60), this.stop, list => this._line({pictures: list}));
        for (const lane of sounds)
            wave(path, this.clip, lane, this.stop).then(list => this._line({waves: {...this.line.waves, [lane]: list}})).catch(e => logError(e, lane));
    }

    _line(what) {
        Object.assign(this.line, what);
        this.line.queue_draw();
    }

    // ---- the window
    _build() {
        this.title = new Adw.WindowTitle({title: GLib.path_get_basename(this.path).replace(/\.[^.]*$/, '')});
        this.undoKey = button('edit-undo-symbolic', `${_('Undo')} (⌘Z)`, () => this.undo());
        this.redoKey = button('edit-redo-symbolic', `${_('Redo')} (⇧⌘Z)`, () => this.redo());
        this.resetKey = button('view-refresh-symbolic', _('Remove all edits'), () => this.change(() => this.fresh.copy()));
        const bar = new Adw.HeaderBar({title_widget: this.title});
        [this.undoKey, this.redoKey, this.resetKey].forEach(key => bar.pack_start(key));

        const menu = new Gio.Menu(), actions = new Gio.SimpleActionGroup();
        for (const [name, text, act] of [['once', _('Save with Other Settings…'), () => this._settings(true)], ['settings', _('Save Settings…'), () => this._settings(false)]]) {
            const action = new Gio.SimpleAction({name});
            action.connect('activate', act);
            actions.add_action(action);
            menu.append(text, `editor.${name}`);
        }
        this.saveKey = new Adw.SplitButton({label: _('Save'), tooltip_text: `${_('Save')} (⌘S)`, menu_model: menu, css_classes: ['suggested-action'], valign: CENTER});
        this.saveKey.connect('clicked', () => this.save());
        bar.pack_end(this.saveKey);
        bar.pack_end(new Gtk.MenuButton({icon_name: 'input-keyboard-symbolic', tooltip_text: _('Shortcuts'), valign: CENTER, popover: this._help()}));

        this.view = new Gtk.Picture({content_fit: Gtk.ContentFit.CONTAIN, vexpand: true, hexpand: true, css_classes: ['pharos-editor-view'], width_request: 320, height_request: 180});
        this.sign = new Gtk.Label({css_classes: ['pharos-editor-sign'], halign: CENTER, valign: START, margin_top: 14, visible: false, can_target: false});
        const picture = new Gtk.Overlay({child: this.view, margin_start: 14, margin_end: 14});
        picture.add_overlay(this.sign);

        this.now = label('', 'numeric', 'heading');
        this.whole = label('', 'numeric', 'dim-label');
        this.playKey = button('media-playback-start-symbolic', `${_('Play')} / ${_('Pause')}`, () => this.play(), {css_classes: ['circular', 'pharos-editor-play']});
        const flat = {css_classes: ['flat', 'circular']};
        const keys = row(4,
            button('media-skip-backward-symbolic', _('Go to Start'), () => this.seek(this.edit.first), flat),
            button('media-seek-backward-symbolic', _('Back 5 Seconds'), () => this.seek(this.player.time - 5), flat), this.playKey,
            button('media-seek-forward-symbolic', _('Forward 5 Seconds'), () => this.seek(this.player.time + 5), flat),
            button('media-skip-forward-symbolic', _('Go to End'), () => this.seek(this.edit.last), flat));
        const still = button('camera-photo-symbolic', _('Save This Frame as a Picture'), () => this._still(), {...flat, halign: END});
        const transport = new Gtk.CenterBox({start_widget: row(6, this.now, this.whole), center_widget: keys, end_widget: still, margin_start: 18, margin_end: 14});

        this.cutKey = worded('edit-cut-symbolic', _('Split'), `${_('Split at the playhead')} (S)`, () => this.cut());
        this.deleteKey = worded('user-trash-symbolic', _('Delete'), `${_('Delete the selected part')} (⌫)`, () => this.remove());
        this.splitKey = worded('media-playlist-consecutive-symbolic', '', '', () => this._apart());
        this.length = label('', 'numeric', 'heading');
        const tools = row(8, this.cutKey, this.deleteKey, ...this.edit.sounds.length ? [this.splitKey] : []);
        const zoom = row(4, this.length,
            button('zoom-out-symbolic', _('Zoom Out'), () => this.line.zoomBy(1 / 1.5, this.line.x(this.player.time)), flat),
            button('zoom-in-symbolic', _('Zoom In'), () => this.line.zoomBy(1.5, this.line.x(this.player.time)), flat),
            button('zoom-fit-best-symbolic', _('Show the Whole Video'), () => this.line.zoomBy(0), flat));
        this.length.margin_end = 8;
        const toolbar = new Gtk.CenterBox({start_widget: tools, end_widget: zoom, margin_start: 14, margin_end: 14});

        this.line = new Timeline((part, lane) => this._words(part, lane));
        this.head = new Playhead(this.line);
        this.heads = new Gtk.Fixed({css_classes: ['pharos-editor-lanes'], hexpand: false});
        const over = new Gtk.Overlay({child: this.line});
        over.add_overlay(this.head);
        // time runs from left to right in all languages
        const lines = row(0, this.heads, over);
        for (const w of [transport, lines, over, this.line, this.head, this.heads])
            w.set_direction(Gtk.TextDirection.LTR);
        lines.add_css_class('pharos-editor-lines');
        Object.assign(lines, {margin_start: 14, margin_end: 14, margin_bottom: 14});
        this._listen();

        this.toasts = new Adw.ToastOverlay({child: box(VERTICAL, 10, picture, transport, toolbar, lines)});
        const view = new Adw.ToolbarView({content: this.toasts});
        view.add_top_bar(bar);
        this.win = new Adw.ApplicationWindow({
            application: app, title: this.title.title, content: view, default_width: 1080, default_height: 760, width_request: 720, height_request: 520, css_classes: ['pharos-editor'],
        });
        this.win.insert_action_group('editor', actions);
        this.win.connect('close-request', () => this._closing());
        const typed = new Gtk.EventControllerKey({propagation_phase: Gtk.PropagationPhase.CAPTURE});
        typed.connect('key-pressed', (_c, key, _code, state) => this._typed(key, state));
        this.win.add_controller(typed);
    }

    _help() {
        const grid = new Gtk.Grid({row_spacing: 8, column_spacing: 16, margin_top: 8, margin_bottom: 8, margin_start: 8, margin_end: 8});
        [
            [_('Right click'), _('Effects and volume of a part')],
            [_('Click or drag'), _('Select a part or a range, with ⇧ several')],
            [_('Ruler'), _('Move the playhead')],
            [_('Space'), _('Play or pause')],
            ['S', _('Split')], ['⌫', _('Delete')], ['M', _('Mute')],
            ['← →', _('One frame, with ⇧ one second')],
            [_('⌃ and scroll'), _('Zoom')], [_('⇧ and scroll'), _('Move the time line')],
            ['⌘A', _('Select All')], ['⌘Z', _('Undo')], ['⌘S', _('Save')],
        ].forEach(([key, text], i) => {
            grid.attach(label(key, 'heading'), 0, i, 1, 1);
            grid.attach(label(text, 'dim-label'), 1, i, 1, 1);
        });
        return new Gtk.Popover({child: grid});
    }

    _listen() {
        const {line} = this;
        line.connect('scrub', (_l, t) => this.seek(t));
        line.connect('grab', () => this._remember());
        line.connect('edge', (_l, {kind, lane, i}, t) => {
            const next = this.edit.copy();
            if (kind === 'edge')
                next.move(lane, i, t);
            else
                next.trim(kind === 'end', t);
            this.selection = [];
            this._put(next);
            this.seek(kind === 'end' ? Math.max(next.last - 0.05, next.first) : kind === 'begin' ? next.first : t);
        });
        line.connect('select', (_l, part, more) => this._select(part, more));
        line.connect('close-gap', (_l, i) => this.change(next => (next.lanes.video[i].closed = true)));
        line.connect('panel', (_l, which, part, at) => {
            if (!this.selection.some(s => s.lane === part.lane && s.start < part.end && s.end > part.start))
                this._select({lane: part.lane, start: part.start, end: part.end});
            this._panel(which, part, at);
        });
    }

    get lanes() {
        return this.split ? ['video', ...this.edit.sounds] : ['video'];
    }

    // ---- what can be seen
    _show() {
        const {edit, clip} = this, changed = !edit.same(this.fresh), length = edit.length;
        this.title.subtitle = changed ? `${clock(clip.duration)} → ${clock(length)}` : clock(clip.duration);
        this.undoKey.sensitive = this.past.length > 0;
        this.redoKey.sensitive = this.future.length > 0;
        this.resetKey.sensitive = changed;
        this.saveKey.sensitive = length > 0.1;
        this.deleteKey.sensitive = this.selection.length > 0;
        this.length.label = clock(length, true);
        this.length.tooltip_text = _('Length of the Result');
        this.whole.label = `/ ${clock(clip.duration)}`;
        Object.assign(this.splitKey.child, {label: this.split ? _('Join Sound') : _('Separate Sound')});
        this.splitKey.tooltip_text = this.split ? _('Show the sound together with the picture again') : _('Edit each sound in a row of its own');
        this.line.show(edit, this.selection, this.lanes);
        this._heads();
        this._tick();
    }

    _heads() {
        const made = JSON.stringify([this.lanes, this.edit.muted]);
        if (made === this._made)
            return;
        this._made = made;
        for (let child = this.heads.get_first_child(); child; child = this.heads.get_first_child())
            this.heads.remove(child);
        const names = {video: this.lanes.length > 1 || !this.edit.sounds.length ? _('Picture') : _('Picture and Sound'), system: _('System Sound'), mic: _('Microphone')};
        for (const {lane, y, h} of this.line.rows) {
            const name = new Gtk.Label({label: names[lane] ?? _('Sound'), wrap: true, lines: 2, ellipsize: 3, xalign: 0, hexpand: true, css_classes: ['caption-heading']});
            const all = new Gtk.Button({child: row(8, new Gtk.Image({icon_name: SIGNS[lane] ?? SIGNS.system}), name), focus_on_click: false, tooltip_text: _('Select the Whole Row'), css_classes: ['flat'], hexpand: true});
            all.connect('clicked', () => this._select({lane, start: 0, end: this.clip.duration}));
            const line = row(0, all);
            line.set_size_request(150, h);
            if (lane !== 'video') {
                const off = this.edit.muted.includes(lane);
                line.append(button(off ? 'audio-volume-muted-symbolic' : 'audio-volume-high-symbolic', off ? _('Unmute') : _('Mute'), () => this.change(next => {
                    next.muted = off ? next.muted.filter(l => l !== lane) : [...next.muted, lane];
                }), {css_classes: ['flat', 'circular']}));
            }
            this.heads.put(line, 0, y);
        }
    }

    // the time, the line above the time line and the words on the picture
    _tick() {
        const t = this.player.time, i = this.edit.index('video', t);
        this.now.label = clock(t, true);
        this.head.move(t);
        if (this.player.playing)
            this.line.follow(t);
        const gap = this.edit.isGap(i), out = this.edit.lanes.video[i].removed && !gap;
        this.sign.visible = gap || out;
        this.sign.label = gap ? _('A gap: black and silent') : _('Not part of the result');
        return GLib.SOURCE_CONTINUE;
    }

    _words(part, lane) {
        const looks = Object.fromEntries(LOOKS()), video = lane === 'video';
        const sound = video ? !this.split && this.edit.sounds.length ? this.edit.lanes[this.edit.sounds[0]][this.edit.index(this.edit.sounds[0], (part.start + part.end) / 2)] : null : part;
        return {
            effect: part.look ? looks[part.look] : video && (part.fadeIn || part.fadeOut) ? _('Fade') : null,
            volume: sound && sound.gain !== 1 ? sound.gain ? percent(sound.gain) : _('Muted') : !video && (part.fadeIn || part.fadeOut) ? _('Fade') : null,
        };
    }

    // ---- playing
    _playing(on) {
        this.playKey.icon_name = on ? 'media-playback-pause-symbolic' : 'media-playback-start-symbolic';
        if (this._ticks)
            this.line.remove_tick_callback(this._ticks);
        this._ticks = on ? this.line.add_tick_callback(() => this._tick()) : 0;
        this._tick();
    }

    play() {
        if (this.player.playing)
            this.player.pause();
        else
            this.player.play();
        this._playing(this.player.playing);
    }

    seek(t) {
        this.player.seek(Math.min(Math.max(t, 0), this.clip.duration));
        this._tick();
    }

    // ---- selecting
    _select(part, more = false) {
        const same = s => s.lane === part.lane && Math.abs(s.start - part.start) < 0.001 && Math.abs(s.end - part.end) < 0.001;
        if (!part)
            this.selection = [];
        else if (!more)
            this.selection = [part];
        else if (part.whole && this.selection.some(same))
            this.selection = this.selection.filter(s => !same(s));
        else
            this.selection = [...this.selection.filter(s => s.lane !== part.lane || s.start >= part.end || s.end <= part.start), part];
        this._show();
    }

    // what a change of the sound is about: the sound below the picture as long as it has no row of its own
    get _sounds() {
        return this.split ? this.selection.filter(s => s.lane !== 'video') : this.selection.flatMap(s => this.edit.sounds.map(lane => ({...s, lane})));
    }

    // without rows of its own, a piece of sound is seen as a piece of the picture
    _louder(how, slide) {
        const parts = this._sounds;
        this.change(next => {
            if (!this.split) {
                for (const {lane, start, end} of this.selection) {
                    next.split(lane, start);
                    next.split(lane, end);
                }
            }
            parts.forEach(s => next.change(s, how));
        }, slide);
    }

    get _pictures() {
        return this.selection.filter(s => s.lane === 'video');
    }

    // ---- changing
    _remember() {
        this.past.push({edit: this.edit, split: this.split});
        this.past.splice(0, this.past.length - 300);
        this.future = [];
        this._slide = null;
    }

    _put(next) {
        this.edit = next;
        this.player.change(next);
        this._show();
    }

    // how(copy) changes the copy or gives another one; slide: many small changes that are one to undo
    change(how, slide = null) {
        const next = this.edit.copy(), made = how(next), to = made instanceof Edit ? made : next;
        if (to.same(this.edit))
            return;
        if (!slide || slide !== this._slide)
            this._remember();
        this._slide = slide;
        this._put(to);
    }

    _back(from, to) {
        const then = from.pop();
        if (!then)
            return;
        to.push({edit: this.edit, split: this.split});
        this.split = then.split;
        this.selection = [];
        this._slide = null;
        this._put(then.edit);
    }

    undo() {
        this._back(this.past, this.future);
    }

    redo() {
        this._back(this.future, this.past);
    }

    cut() {
        const t = this.player.time, chosen = this.selection.filter(s => t > s.start && t < s.end).map(s => s.lane);
        const lanes = this.split && chosen.length ? chosen : ['video', ...this.edit.sounds];
        this.change(next => lanes.forEach(lane => next.split(lane, t)));
        this._select(null);
    }

    // a piece of the picture leaves a gap, a piece of sound falls silent
    remove() {
        this.change(next => {
            this._pictures.forEach(s => next.change(s, p => (p.removed = true)));
            if (this.split)
                this._sounds.forEach(s => next.change(s, p => (p.gain = 0)));
        });
        this._select(null);
    }

    restore() {
        this.change(next => this._pictures.forEach(s => next.change(s, p => (p.removed = p.closed = false))));
    }

    mute() {
        const silent = this._sounds.every(s => this.edit.parts(s).every(p => !p.gain));
        this._louder(p => (p.gain = silent ? 1 : 0));
    }

    _apart() {
        this._remember();
        this.split = !this.split;
        this.selection = [];
        this._show();
    }

    _typed(key, state) {
        const {CONTROL_MASK, SHIFT_MASK, ALT_MASK, SUPER_MASK} = Gdk.ModifierType, cmd = !!(state & CONTROL_MASK), shift = !!(state & SHIFT_MASK);
        if (this.win.visible_dialog || this._open || state & (ALT_MASK | SUPER_MASK))
            return Gdk.EVENT_PROPAGATE;
        const name = Gdk.keyval_name(Gdk.keyval_to_lower(key)), step = shift ? 1 : 1 / this.clip.fps;
        const act = (cmd ? {b: this.cut, z: shift ? this.redo : this.undo, s: this.save, a: () => {
            this.selection = this.lanes.map(lane => ({lane, start: 0, end: this.clip.duration}));
            this._show();
        }} : {
            space: this.play, s: this.cut, BackSpace: this.remove, Delete: this.remove, m: this.mute,
            Left: () => this.seek(this.player.time - step), Right: () => this.seek(this.player.time + step),
            Escape: () => this._select(null),
        })[name];
        if (!act)
            return Gdk.EVENT_PROPAGATE;
        if (/^(Left|Right)$/.test(name) && this.player.playing)
            this.play();
        act.call(this);
        return Gdk.EVENT_STOP;
    }

    // ---- small panels beside a part
    _panel(which, part, {x, y, w, h}) {
        const make = {menu: () => this._menu(part, {x, y, w, h}), effect: () => this._effects(), volume: () => this._volume()}[which];
        const pop = this._open = new Gtk.Popover({child: make(), position: Gtk.PositionType.TOP});
        pop.set_pointing_to(new Gdk.Rectangle({x, y, width: w, height: h}));
        pop.set_parent(this.line);
        pop.connect('closed', () => {
            if (this._open === pop)
                this._open = null;
            this._slide = null;
            GLib.idle_add_once(GLib.PRIORITY_DEFAULT, () => pop.unparent());
        });
        pop.popup();
    }

    _menu(part, at) {
        const list = box(VERTICAL, 2), video = part.lane === 'video', picture = video && this.edit.lanes.video[part.i];
        const add = (icon, text, act, danger = false) => {
            const made = new Gtk.Button({child: row(10, new Gtk.Image({icon_name: icon}), label(text)), css_classes: danger ? ['flat', 'pharos-editor-danger'] : ['flat']});
            made.connect('clicked', () => {
                this._open.popdown();
                act();
            });
            list.append(made);
        };
        if (picture?.removed) {
            add('edit-undo-symbolic', _('Put Back'), () => this.restore());
            if (this.edit.isGap(part.i))
                add('media-skip-backward-symbolic', _('Close Gap'), () => this.change(next => (next.lanes.video[part.i].closed = true)));
            return list;
        }
        if (video)
            add('video-x-generic-symbolic', _('Effects'), () => this._panel('effect', part, at));
        if (this._sounds.length)
            add('audio-volume-high-symbolic', _('Volume'), () => this._panel('volume', part, at));
        add('user-trash-symbolic', video ? _('Delete') : _('Mute'), () => this.remove(), true);
        return list;
    }

    _fader(text, value, most, change) {
        const said = label('', 'numeric', 'dim-label'), scale = new Gtk.Scale({
            adjustment: new Gtk.Adjustment({lower: 0, upper: Math.max(most, 0.1), step_increment: 0.1, page_increment: 0.5, value}), width_request: 220, hexpand: true, draw_value: false,
        });
        const show = () => (said.label = scale.get_value() < 0.05 ? _('None') : seconds(scale.get_value()));
        scale.connect('value-changed', () => {
            show();
            change(scale.get_value() < 0.05 ? 0 : scale.get_value());
        });
        show();
        const name = label(text);
        name.hexpand = true;
        return box(VERTICAL, 0, row(12, name, said), scale);
    }

    _faders(parts, names, change) {
        const chosen = parts.flatMap(s => this.edit.parts(s)), most = Math.min(5, ...parts.map(s => s.end - s.start));
        return ['fadeIn', 'fadeOut'].map((which, i) => this._fader(names[i], chosen[0]?.[which] ?? 0, most, v =>
            change(p => (p[which] = Math.min(v, p.end - p.start)), which)));
    }

    _framed(title, ...rest) {
        const made = box(VERTICAL, 12, label(title, 'heading'), ...rest);
        Object.assign(made, {margin_top: 8, margin_bottom: 8, margin_start: 8, margin_end: 8});
        return made;
    }

    _effects() {
        const parts = this._pictures, now = parts.flatMap(s => this.edit.parts(s))[0]?.look ?? '', group = new Adw.ToggleGroup({homogeneous: true});
        const change = (how, slide) => this.change(next => parts.forEach(s => next.change(s, how)), slide);
        for (const [name, text] of LOOKS())
            group.add(new Adw.Toggle({name: name || 'none', label: text}));
        group.active_name = now || 'none';
        group.connect('notify::active-name', () => {
            const look = group.active_name === 'none' ? '' : group.active_name;
            change(p => (p.look = look));
        });
        return this._framed(_('Effects'), group, ...this._faders(parts, [_('Fade in from black'), _('Fade out to black')], change));
    }

    _volume() {
        const parts = this._sounds, gain = parts.flatMap(s => this.edit.parts(s))[0]?.gain ?? 1, said = label('', 'numeric', 'dim-label');
        const scale = new Gtk.Scale({adjustment: new Gtk.Adjustment({lower: 0, upper: 4, step_increment: 0.05, page_increment: 0.25, value: gain}), width_request: 260, draw_value: false});
        [0, 1, 2, 3, 4].forEach(v => scale.add_mark(v, Gtk.PositionType.BOTTOM, percent(v)));
        const show = () => (said.label = scale.get_value() ? percent(scale.get_value()) : _('Muted'));
        scale.connect('value-changed', () => {
            show();
            this._louder(p => (p.gain = scale.get_value()), 'gain');
        });
        show();
        const name = label(_('Level'));
        name.hexpand = true;
        return this._framed(_('Volume'), box(VERTICAL, 0, row(12, name, said), scale), ...this._faders(parts, [_('Fade in'), _('Fade out')], (how, slide) => this._louder(how, slide)));
    }

    // ---- writing
    _still() {
        const {path, clip, edit} = this, t = this.player.time, name = `${this.title.title} ${clock(t, true).replaceAll(':', '.')}`;
        const to = freePath(GLib.path_get_dirname(path), name, 'png');
        still(path, clip, edit, t, to).then(() => {
            const toast = new Adw.Toast({title: _('Picture saved'), button_label: _('Show in Files')});
            toast.connect('button-clicked', () => new Gtk.FileLauncher({file: Gio.File.new_for_path(to)}).open_containing_folder(this.win, null, null));
            this.toasts.add_toast(toast);
        }).catch(e => {
            logError(e, 'picture');
            GLib.unlink(to);
            this.toasts.add_toast(new Adw.Toast({title: _('The picture could not be saved.')}));
        });
    }

    save(how = Object.fromEntries(KEYS.map(key => [key, settings.get_value(key).unpack()]))) {
        if (!this.saveKey.sensitive)
            return;
        save(this.path, this.clip, this.edit, how);
        this._done = true;
        this.win.close();
    }

    // once: for this clip alone
    _settings(once) {
        const how = Object.fromEntries(KEYS.map(key => [key, settings.get_value(key).unpack()])), {clip} = this;
        const put = (key, value) => {
            how[key] = value;
            if (!once)
                settings.set_value(key, new GLib.Variant(settings.get_value(key).get_type_string(), value));
            show();
        };
        const choice = (title, key, all) => {
            const made = new Adw.ComboRow({title, model: Gtk.StringList.new(all.map(([, text]) => text)), selected: Math.max(all.findIndex(([value]) => value === how[key]), 0)});
            made.connect('notify::selected', () => put(key, all[made.selected][0]));
            return made;
        };
        const toggle = (title, subtitle, key) => {
            const made = new Adw.SwitchRow({title, subtitle, active: how[key]});
            made.connect('notify::active', () => put(key, made.active));
            return made;
        };
        const hevc = exists('vah265enc') || exists('vah265lpenc');
        const groups = [[
            choice(_('Save as'), 'replace', [[false, _('A Copy')], [true, _('Replace the Original')]]),
            choice(_('Format'), 'container', [['mp4', 'MP4'], ['mov', 'MOV']]),
            ...hevc ? [choice(_('Codec'), 'codec', [['h264', 'H.264'], ['hevc', 'HEVC']])] : [],
            choice(_('Quality'), 'quality', [['source', _('Like the Original')], ['high', _('High')], ['fair', _('Fair')], ['low', _('Low')]]),
            choice(_('Resolution'), 'height', [[0, _('Like the Original')], ...[2160, 1440, 1080, 720].filter(h => !once || h < clip.height).map(h => [h, `${h}p`])]),
            choice(_('Frame Rate'), 'fps', [[0, _('Like the Original')], ...[60, 30, 24].filter(f => !once || f < clip.fps - 1).map(f => [f, `${f} FPS`])]),
        ], this.edit.sounds.length ? [
            toggle(_('Keep Separate Sounds'), _('System sound and microphone can be edited again later.'), 'lanes'),
            ...exists('webrtcdsp') ? [toggle(_('Reduce Microphone Noise'), '', 'clean')] : [],
        ] : []];
        const about = label('', 'dim-label', 'numeric');
        about.wrap = true;
        about.margin_start = about.margin_end = 6;
        const show = () => {
            const bits = outcome(clip, how).bits + (this.edit.sounds.length ? 192000 * (how.lanes && this.edit.sounds.length > 1 ? 3 : 1) : 0), size = GLib.format_size(bits / 8 * this.edit.length);
            about.label = fill(_('Length %s, about %s'), clock(this.edit.length), size) + (how.replace ? `\n${_('The original goes to the Trash.')}` : '');
        };
        show();
        const list = box(VERTICAL, 18, ...groups.filter(g => g.length).map(rows => {
            const group = new Adw.PreferencesGroup();
            rows.forEach(r => group.add(r));
            return group;
        }), about);
        Object.assign(list, {margin_top: 6, margin_bottom: 18, margin_start: 18, margin_end: 18});
        const bar = new Adw.HeaderBar(), view = new Adw.ToolbarView({content: new Gtk.ScrolledWindow({child: list, hscrollbar_policy: Gtk.PolicyType.NEVER, propagate_natural_height: true})});
        const dialog = new Adw.Dialog({title: (once ? _('Save with Other Settings…') : _('Save Settings…')).replace(/\s*…/, ''), content_width: 460, child: view});
        if (once) {
            const go = new Gtk.Button({label: _('Save'), css_classes: ['suggested-action']});
            go.connect('clicked', () => {
                dialog.force_close();
                this.save(how);
            });
            bar.pack_end(go);
        }
        view.add_top_bar(bar);
        dialog.present(this.win);
    }

    _closing() {
        if (!this._done && !this.edit.same(this.fresh)) {
            const ask = new Adw.AlertDialog({heading: _('Save the changes?'), body: _('If you don’t save, your changes will be lost.'), default_response: 'save', close_response: 'cancel'});
            ask.add_response('cancel', _('Cancel'));
            ask.add_response('no', _('Don’t Save'));
            ask.add_response('save', _('Save'));
            ask.set_response_appearance('no', Adw.ResponseAppearance.DESTRUCTIVE);
            ask.set_response_appearance('save', Adw.ResponseAppearance.SUGGESTED);
            ask.choose(this.win, null).then(answer => {
                if (answer === 'save') {
                    this.save();
                } else if (answer === 'no') {
                    this._done = true;
                    this.win.close();
                }
            }).catch(logError);
            return Gdk.EVENT_STOP;
        }
        this._playing(false);
        this.stop.cancel();
        this.player.close();
        windows.delete(this.path);
        return Gdk.EVENT_PROPAGATE;
    }
}

// ---- the app
const windows = new Map();     // path -> Window
const app = new Adw.Application({application_id: 'org.pharos.VideoEditor', flags: Gio.ApplicationFlags.HANDLES_OPEN});

function open(file) {
    const path = file.get_path();
    if (windows.has(path)) {
        windows.get(path).win.present();
        return;
    }
    sweep(GLib.path_get_dirname(path));
    try {
        windows.set(path, new Window(path));
    } catch (e) {
        logError(e, path);
        const window = new Adw.ApplicationWindow({application: app, title: _('Video Editor'), default_width: 480, default_height: 400, css_classes: ['pharos-editor'], content: new Adw.ToolbarView({
            content: new Adw.StatusPage({icon_name: 'video-x-generic-symbolic', title: _('The video could not be opened.'), description: GLib.markup_escape_text(file.get_basename(), -1)}),
        })});
        window.content.add_top_bar(new Adw.HeaderBar());
        window.present();
    }
}

app.connect('open', (_a, files) => files.forEach(open));
// without a video: ask for one
app.connect('activate', async () => {
    if (windows.size) {
        [...windows.values()].at(-1).win.present();
        return;
    }
    const filter = new Gtk.FileFilter({name: _('Videos'), mime_types: ['video/mp4', 'video/quicktime']}), filters = new Gio.ListStore();
    filters.append(filter);
    const folder = Gio.File.new_for_path(clipsFolder(new Gio.Settings({schema_id: SCHEMA})));
    app.hold();
    try {
        open(await new Gtk.FileDialog({title: _('Open a Video'), filters, initial_folder: folder.query_exists(null) ? folder : null}).open(null, null));
    } catch {
        // nothing was chosen
    }
    app.release();
});
// at logout nothing half-written stays behind
function leave() {
    leaving = true;
    if (!writing.size)
        app.quit();
    writing.forEach(cancellable => cancellable.cancel());
}
app.connect('startup', () => {
    GLibUnix.signal_add(GLib.PRIORITY_DEFAULT, 15, leave);
    app.style_manager.color_scheme = Adw.ColorScheme.FORCE_DARK;     // colours are judged best beside dark ones, as in iMovie
});
app.run([System.programInvocationName, ...ARGV]);
