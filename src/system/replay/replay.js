// Replay Buffer: keeps the last minutes of the screen, and saves them as a clip when asked. It runs only while it is
// switched on; the desktop starts it. The buffer is a folder of short films, which systemd removes as soon as this
// program has ended, however that came about.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gst from 'gi://Gst?version=1.0';
import System from 'system';

import {AAC, Cancelled, SCHEMA, bitrate, clipsFolder, copy, encoder, exists, fit, freePath, shorten, sweep} from './media.js';

Gio._promisify(Gio.DBusConnection.prototype, 'call');

const PIECE = 4;        // seconds of each film in the buffer
const FACE = `<node><interface name="org.pharos.Replay">
  <method name="Save"/>
  <method name="Shorten"><arg type="s" direction="in"/><arg type="u" direction="in"/></method>
  <signal name="Saving"><arg type="s"/><arg type="d"/></signal>
  <signal name="Saved"><arg type="s"/><arg type="d"/></signal>
  <signal name="Failed"><arg type="s"/></signal>
  <property name="State" type="s" access="read"/>
  <property name="Seconds" type="u" access="read"/>
  <property name="Stream" type="u" access="read"/>
  <property name="Progress" type="d" access="read"/>
</interface></node>`;
const BUFFER = GLib.build_filenamev([GLib.get_user_cache_dir(), 'pharos', 'replay']);

// what keeps the pictures apart, see even.c
Gst.Plugin.load_file(Gio.File.new_for_uri(import.meta.url).get_parent().get_child('libgstpharoseven.so').get_path());

const settings = new Gio.Settings({schema_id: SCHEMA});
const loop = new GLib.MainLoop(null, false);
const bus = Gio.DBus.session;

const call = async (name, path, face, method, args = null) =>
    (await bus.call(name, path, face, method, args, null, Gio.DBusCallFlags.NONE, -1, null)).recursiveUnpack();
const cast = (path, face, method, args) => call('org.gnome.Mutter.ScreenCast', path, `org.gnome.Mutter.ScreenCast${face}`, method, args);

function removeFolder(path) {
    const dir = Gio.File.new_for_path(path);
    let list;
    try {
        list = dir.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
    } catch {
        return;     // it is not there
    }
    for (const info of list)
        list.get_child(info).delete(null);
    dir.delete(null);
}

// the chosen display, or the main one, in pixels
async function display() {
    const [, monitors, logical] = await call('org.gnome.Mutter.DisplayConfig', '/org/gnome/Mutter/DisplayConfig',
        'org.gnome.Mutter.DisplayConfig', 'GetCurrentState');
    const wanted = settings.get_string('display');
    const main = logical.find(l => l[5].some(([connector]) => connector === wanted)) ?? logical.find(l => l[4]) ?? logical[0];
    if (!main)
        return null;
    const connector = main[5].some(([name]) => name === wanted) ? wanted : main[5][0][0];
    const [, width, height] = monitors.find(([[name]]) => name === connector)[1].find(mode => mode[6]['is-current']);
    return {connector, size: main[3] % 2 ? [height, width] : [width, height]};
}

class Replay {
    constructor() {
        this.State = 'starting';        // recording, locked, full: no room on the disk, failed, off: only finishing a clip
        this.Progress = 0;
        this.Stream = 0;                // the picture it gets, as PipeWire calls it, so that the desktop knows it from others
        this._pieces = [];              // {path, at, seconds, lanes}, the oldest first; at: seconds since the recording began
        this._held = new Set();         // those that a clip is being made of
        this._late = [];                // forgotten in the meantime
        this._run = 0;
        this._face = Gio.DBusExportedObject.wrapJSObject(FACE, this);
        this._face.export(bus, '/org/pharos/Replay');
        removeFolder(BUFFER);
        GLib.mkdir_with_parents(BUFFER, 0o700);
        sweep(clipsFolder(settings));

        settings.connect('changed', (_s, key) => this._changed(key));
        bus.signal_subscribe('org.gnome.Mutter.DisplayConfig', 'org.gnome.Mutter.DisplayConfig', 'MonitorsChanged', null, null,
            Gio.DBusSignalFlags.NONE, () => this._again(1000));
        // GNOME ends all recordings when the screen is locked
        bus.signal_subscribe('org.gnome.ScreenSaver', 'org.gnome.ScreenSaver', 'ActiveChanged', null, null,
            Gio.DBusSignalFlags.NONE, (_b, _n, _p, _i, _m, args) => args.recursiveUnpack()[0] ? this._rest('locked') : this._again(500));
        this._start();
    }

    get Seconds() {
        return Math.round(this._pieces.reduce((sum, p) => sum + p.seconds, 0));
    }

    _tell(...names) {
        for (const name of names)
            this._face.emit_property_changed(name, new GLib.Variant({State: 's', Seconds: 'u', Stream: 'u', Progress: 'd'}[name], this[name]));
        this._face.flush();
    }

    _state(state) {
        this.State = state;
        this._tell('State', 'Seconds');
    }

    _changed(key) {
        if (key === 'enabled') {
            // a clip that is just being written is finished first
            if (settings.get_boolean('enabled'))
                this._again(0);
            else if (this._job)
                this._rest('off');
            else
                loop.quit();
        } else if (key === 'length') {
            this._forget();
            this._tell('Seconds');
        } else if (key === 'sound-level') {
            this._pipe?.get_by_name('sound')?.set_property('volume', 10 ** (settings.get_double(key) / 20));
        } else if (key === 'mic-level') {
            this._pipe?.get_by_name('mic')?.set_property('volume', 10 ** (settings.get_double(key) / 20));
        } else if (['display', 'height', 'fps', 'quality', 'codec', 'cursor', 'sound', 'mic', 'mics', 'min-free'].includes(key) || key.startsWith('noise')) {
            this._again(400);       // whoever moves a slider is not finished yet
        }
    }

    // ---- recording
    _again(ms) {
        if (this._wait)
            GLib.source_remove(this._wait);
        this._wait = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, ms, () => {
            this._wait = 0;
            this._start();
        });
    }

    async _start() {
        const run = ++this._run;
        this._stop();
        try {
            const [locked] = await call('org.gnome.ScreenSaver', '/org/gnome/ScreenSaver', 'org.gnome.ScreenSaver', 'GetActive');
            if (run !== this._run)
                return;
            if (locked) {
                this._rest('locked');
                return;
            }
            if (this._full()) {
                this._noRoom();
                return;
            }
            const at = await display();
            if (run !== this._run || !at)
                return;
            // films of different kinds cannot be joined
            const fps = settings.get_uint('fps'), quality = settings.get_string('quality');
            const size = fit(...at.size, settings.get_uint('height'));
            this._codec = settings.get_string('codec');
            const kind = [at.connector, ...size, fps, quality, this._codec].join();
            if (kind !== this._kind) {
                this._kind = kind;
                this._drop();
            }
            await this._record(run, at, size, fps, bitrate(...size, fps, quality, this._codec));
            this._failures = 0;
        } catch (e) {
            if (run === this._run)
                this._broken(e);
        }
    }

    // the third time in a row it says so, and goes on trying now and then
    _broken(error) {
        logError(error, 'recording');
        this._stop();
        this._failures = (this._failures ?? 0) + 1;
        if (this._failures === 3)
            this._state('failed');
        this._again(this._failures < 3 ? 1500 : 30000);
    }

    _rest(state) {
        this._run++;
        this._stop();
        this._state(state);
    }

    async _record(run, {connector}, [width, height], fps, bits) {
        const [session] = await cast('/org/gnome/Mutter/ScreenCast', '', 'CreateSession', new GLib.Variant('(a{sv})', [{}]));
        const ended = bus.signal_subscribe('org.gnome.Mutter.ScreenCast', 'org.gnome.Mutter.ScreenCast.Session', 'Closed', session, null,
            Gio.DBusSignalFlags.NONE, () => this._session === session && this._again(500));
        this._session = session;
        this._forgetSession = () => bus.signal_unsubscribe(ended);
        const [stream] = await cast(session, '.Session', 'RecordMonitor', new GLib.Variant('(sa{sv})', [connector, {
            'cursor-mode': new GLib.Variant('u', settings.get_boolean('cursor') ? 1 : 0),
            'is-recording': new GLib.Variant('b', true),
        }]));
        const node = await new Promise((done, fail) => {
            const id = bus.signal_subscribe('org.gnome.Mutter.ScreenCast', 'org.gnome.Mutter.ScreenCast.Stream', 'PipeWireStreamAdded', stream, null,
                Gio.DBusSignalFlags.NONE, (_b, _n, _p, _i, _m, args) => {
                    bus.signal_unsubscribe(id);
                    done(args.recursiveUnpack()[0]);
                });
            cast(session, '.Session', 'Start').catch(fail);
        });
        this.Stream = node;
        this._tell('Stream');
        // Screen Privacy has to know which picture is ours before the first one is drawn
        await call('org.gnome.Shell', '/org/pharos/Privacy', 'org.pharos.Privacy', 'Replay', new GLib.Variant('(u)', [node]));
        if (run !== this._run)
            return;

        const {card, text} = encoder(this._codec, bits, fps);
        const plain = card ? 'NV12' : 'I420';      // what the encoder takes
        // pictures come when something changes, but the encoder wants to know how many there may be
        const speed = memory => ` ! capssetter caps="video/x-raw${memory},framerate=${fps}/1"`;
        const ways = [
            ...card ? [`video/x-raw(memory:DMABuf),format=DMA_DRM ! vapostproc ! video/x-raw(memory:VAMemory),width=${width},height=${height}${speed('(memory:VAMemory)')}`] : [],
            // the graphics card makes the picture smaller, whoever encodes it
            `video/x-raw(memory:DMABuf) ! glupload ! glcolorconvert ! glcolorscale ! ` +
                `video/x-raw(memory:GLMemory),format=RGBA,width=${width},height=${height} ! glcolorconvert ! video/x-raw(memory:GLMemory),format=${plain} ! gldownload ! video/x-raw${speed('')}`,
            `video/x-raw ! videoconvertscale n-threads=4 ! video/x-raw,format=${plain},width=${width},height=${height}${speed('')}`,
        ];
        for (const [i, way] of ways.entries()) {
            try {
                await this._play(this._pipeline(node, fps, way, text));
                break;
            } catch (e) {
                this._end();
                if (run !== this._run)
                    return;
                if (i === ways.length - 1)
                    throw e;
            }
        }
        if (run === this._run)
            this._state('recording');
    }

    _pipeline(node, fps, way, encode) {
        const level = key => 10 ** (settings.get_double(key) / 20);
        // Time comes from the computer's own clock. With the one of the sound a screen that stands still was no longer
        // sent again after a while, and films with a single picture cannot be joined. The sound is stamped anew, or all
        // of it would be too late once its device has slept.
        // The sound is handled in pieces of a tenth of a second: nobody hears it from here, and small ones would wake the
        // processor some thousand times a second.
        const pulse = 'pulsesrc client-name=PharOS buffer-time=400000 latency-time=100000 provide-clock=false slave-method=re-timestamp';
        const me = 'application.id=(string)org.pharos.Replay';
        // Below each sound lies silence, so no film has an empty track, also while a device wakes up or is gone.
        // The latency is how long it waits for a sound that comes late, because the computer is busy.
        const track = (name, source, i) => `audiomixer name=${name}all ignore-inactive-pads=true output-buffer-duration=${0.1 * Gst.SECOND} latency=${0.3 * Gst.SECOND} ! audio/x-raw,rate=48000,channels=2 ! ${AAC} ! queue ! mux.audio_${i} ` +
            `audiotestsrc is-live=true wave=silence samplesperbuffer=4800 ! audio/x-raw,format=S16LE,rate=48000,channels=2 ! ${name}all.` +
            (source ? ` ${source} ! volume name=${name} volume=${level(`${name}-level`)} ! queue ! audioconvert ! audioresample ! ${name}all.` : '');
        const sound = settings.get_boolean('sound'), mic = settings.get_boolean('mic');
        this._lanes = [sound && 'system', mic && 'mic'].filter(Boolean);
        this._first = this._next = (this._next ?? 0);
        this._closedAt = 0;
        this._last = null;
        // Both tracks are always there, silent if not wanted: so all films fit together.
        return [
            `splitmuxsink name=mux location="${BUFFER}/%06d.mp4" start-index=${this._next} max-size-time=${PIECE * Gst.SECOND} send-keyframe-requests=true`,
            // a screen that stands still sends nothing: then the last picture again, four times a second
            `pipewiresrc path=${node} do-timestamp=true keepalive-time=250 resend-last=true provide-clock=false stream-properties="props,pharos.replay=(string)true" ! pharoseven fps=${fps} ! ${way}`,
            `! queue leaky=downstream max-size-buffers=8 max-size-bytes=0 max-size-time=0 ! ${encode} ! queue ! mux.video`,
            track('sound', sound && `${pulse} device=@DEFAULT_MONITOR@ stream-properties="props,${me},pharos.replay=(string)true" ! audio/x-raw,rate=48000,channels=2`, 0),
            track('mic', mic && `${pulse} stream-properties="props,${me},pharos.order=(string)\\"${settings.get_strv('mics').join('\\,')}\\"" ! audioconvert ! audioresample ! ` +
                `audio/x-raw,format=S16LE,rate=48000,channels=1 ${this._noise()}`, 1),
        ].join(' ');
    }

    _noise() {
        const how = settings.get_string('noise');
        if (how === 'off' || !exists('webrtcdsp'))
            return '';
        const auto = how === 'auto', strength = auto ? 60 : settings.get_uint('noise-strength'), gate = settings.get_int('noise-gate');
        const level = ['low', 'moderate', 'high', 'very-high'][Math.min(Math.floor(strength / 25), 3)];
        return `! webrtcdsp echo-cancel=false gain-control=false high-pass-filter=${auto || settings.get_boolean('noise-low-cut')} ` +
            `noise-suppression=${strength > 0} noise-suppression-level=${level} ` +
            (auto ? '' : `! audioconvert ! audiodynamic mode=expander characteristics=hard-knee ratio=8 threshold=${10 ** (gate / 20)} ! audioconvert `);
    }

    _play(text) {
        return new Promise((done, fail) => {
            const pipe = this._pipe = Gst.parse_launch(text), watch = pipe.get_bus();
            watch.add_signal_watch();
            watch.connect('message::error', (_b, message) => {
                const [error, where] = message.parse_error();
                if (this._pipe !== pipe)
                    return;
                if (done) {
                    fail(error);
                    done = null;
                } else {
                    console.warn(where);
                    this._broken(error);
                }
            });
            watch.connect('message::element', (_b, message) => {
                const said = message.get_structure(), name = said.get_name();
                // the first film has begun, so the picture has come through
                if (name === 'splitmuxsink-fragment-opened') {
                    this._next++;
                    done?.();
                    done = null;
                } else if (name === 'splitmuxsink-fragment-closed') {
                    this._closed(said);
                }
            });
            pipe.set_state(Gst.State.PLAYING);
        });
    }

    _closed(said) {
        const time = key => said.get_clock_time(key)[1] / Gst.SECOND, at = time('fragment-offset');
        const piece = {path: said.get_string('location'), at, seconds: time('fragment-duration'), lanes: this._lanes};
        this._closedAt = time('running-time') * 1000;
        // how long the one before really was
        if (this._last)
            this._last.seconds = at - this._last.at;
        this._last = piece;
        // one that has a single picture cannot be joined with others
        if (piece.seconds > 0.5)
            this._pieces.push(piece);
        else
            GLib.unlink(piece.path);
        this._forget();
        if (this._closedAt >= this._until)
            this._waiting?.();
        if (this._full())
            this._noRoom();
        else
            this._tell('Seconds');
    }

    _end() {
        const pipe = this._pipe;
        this._pipe = null;
        if (!pipe)
            return;
        pipe.get_bus().remove_signal_watch();
        // ended before its first film has begun, splitmuxsink would wait for itself, and we for it, for ever
        pipe.get_by_name('mux').iterate_sink_pads().foreach(pad => pad.send_event(Gst.Event.new_flush_start()));
        pipe.set_state(Gst.State.NULL);
        // the film that was just being written has no end
        for (let n = this._first; n < this._next; n++) {
            const path = `${BUFFER}/${String(n).padStart(6, '0')}.mp4`;
            if (!this._held.has(path) && !this._pieces.some(p => p.path === path))
                GLib.unlink(path);
        }
        this._waiting?.();
    }

    _stop() {
        if (this._wait)
            GLib.source_remove(this._wait);
        this._wait = 0;
        this._end();
        if (this._session) {
            this._forgetSession();
            cast(this._session, '.Session', 'Stop').catch(() => {});       // it may have ended by itself
            this._session = null;
            this.Stream = 0;
            this._tell('Stream');
        }
    }

    _forget() {
        const length = settings.get_uint('length');
        while (this._pieces.length && this.Seconds - this._pieces[0].seconds >= length)
            this._remove(this._pieces.shift().path);
    }

    _drop() {
        this._pieces.splice(0).forEach(p => this._remove(p.path));
    }

    _remove(path) {
        if (this._held.has(path))
            this._late.push(path);
        else
            GLib.unlink(path);
    }

    _full() {
        const info = Gio.File.new_for_path(BUFFER).query_filesystem_info('filesystem::free', null);
        return info.get_attribute_uint64('filesystem::free') < settings.get_uint('min-free') * 1e9;
    }

    _noRoom() {
        this._drop();
        this._rest('full');
        this._again(60000);
    }

    // ---- saving
    // The film being written ends with a whole picture. It is closed once the one after it has an end, so that gets one
    // right away, too.
    _finishPiece() {
        return new Promise(done => {
            if (this.State !== 'recording') {
                done();
                return;
            }
            const late = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, 3000, () => this._waiting?.());
            this._waiting = () => {
                this._waiting = null;
                GLib.Source.remove(late);
                done();
            };
            this._until = Infinity;
            const pipe = this._pipe, mux = pipe.get_by_name('mux'), film = mux.get_static_pad('video');
            const whole = () => film.push_event(Gst.Event.new_custom(Gst.EventType.CUSTOM_UPSTREAM, Gst.Structure.new_empty('GstForceKeyUnit')));
            const soon = (ms, what) => GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, ms, () => this._pipe === pipe && what());
            const now = () => (pipe.get_clock().get_time() - pipe.get_base_time()) / Gst.MSECOND;
            const cut = () => {
                this._until = now() - 500;      // the next picture may be a little older than this moment
                mux.emit('split-after');
                whole();
                soon(300, whole);
            };
            // Two ends close together would leave a film with a single picture between them, so not just before or after
            // the film ends by itself.
            const all = PIECE * 1000, age = (now() - this._closedAt) % all;
            soon(age > all - 400 ? all - age + 700 : Math.max(700 - age, 0), cut);
        });
    }

    Save() {
        this._save();
    }

    async _save() {
        if (this._job)
            return;
        const job = this._job = {cancel: new Gio.Cancellable(), minutes: 0};
        try {
            const name = `Replay ${GLib.DateTime.new_now_local().format('%Y-%m-%d %H.%M.%S')}`;
            const folder = clipsFolder(settings);
            GLib.mkdir_with_parents(folder, 0o755);
            const path = job.path = freePath(folder, name, settings.get_string('container'));
            this._face.emit_signal('Saving', new GLib.Variant('(sd)', [path, this.Seconds]));
            await this._finishPiece();
            const all = [...this._pieces];
            if (!all.length)
                throw new Error('empty');
            all.forEach(p => this._held.add(p.path));
            for (;;) {
                // the last ones that make up what was asked for
                const {minutes} = job;
                let i = minutes ? all.length : 0, seconds = 0;
                while (i > 0 && seconds < minutes * 60)
                    seconds += all[--i].seconds;
                const pick = all.slice(i);
                const lanes = [['system', 'audio_0'], ['mic', 'audio_1']].map(([lane, pad]) => ({name: lane, pad}))
                    .filter(l => pick.some(p => p.lanes.includes(l.name)));
                try {
                    // each film begins where the one before really ended; what the files themselves say is too short when
                    // the screen stands still, and the picture would run ahead of the sound
                    seconds = 0;
                    await copy('splitmuxsrc name=s', lanes, path, {codec: this._codec, cancellable: job.cancel, prepare: pipe => {
                        for (const p of pick) {
                            pipe.get_by_name('s').emit('add-fragment', p.path, seconds * Gst.SECOND, p.seconds * Gst.SECOND);
                            seconds += p.seconds;
                        }
                    }, tell: part => {
                        this.Progress = part;
                        this._tell('Progress');
                    }});
                    this._face.emit_signal('Saved', new GLib.Variant('(sd)', [path, seconds]));
                    break;
                } catch (e) {
                    if (!(e instanceof Cancelled))
                        throw e;
                    job.cancel = new Gio.Cancellable();
                }
            }
        } catch (e) {
            if (e.message !== 'empty')
                logError(e, 'saving');
            this._face.emit_signal('Failed', new GLib.Variant('(s)', [e.message]));
        } finally {
            this._held.clear();
            this._late.splice(0).forEach(path => GLib.unlink(path));
            this._job = null;
            this.Progress = 0;
            this._tell('Progress');
            if (!settings.get_boolean('enabled'))
                loop.quit();
        }
    }

    // Quick Cut: a clip that is still being written begins anew with only the last minutes
    Shorten(path, minutes) {
        if (this._job?.path === path) {
            this._job.minutes = minutes;
            this._job.cancel.cancel();
            return;
        }
        this._face.emit_signal('Saving', new GLib.Variant('(sd)', [path, minutes * 60]));
        shorten(path, minutes).then(seconds => this._face.emit_signal('Saved', new GLib.Variant('(sd)', [path, seconds]))).catch(e => {
            logError(e, 'shortening');
            this._face.emit_signal('Failed', new GLib.Variant('(s)', [e.message]));
        });
    }

    close() {
        this._run++;
        this._stop();
        removeFolder(BUFFER);
    }
}

if (!settings.get_boolean('enabled'))
    System.exit(0);
const replay = new Replay();
Gio.bus_own_name(Gio.BusType.SESSION, 'org.pharos.Replay', Gio.BusNameOwnerFlags.NONE, null, null, () => loop.quit());
loop.run();
replay.close();
