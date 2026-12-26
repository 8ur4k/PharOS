// Plays a clip the way the edit says, and writes the result. Both run through the same chain: the parts that stay are
// visited one after the other without a stop, a shader changes the picture and a curve the volume, by the time of the clip.
import Gdk from 'gi://Gdk?version=4.0';
import GLib from 'gi://GLib';
import Gst from 'gi://Gst?version=1.0';
import GstController from 'gi://GstController?version=1.0';

import {AAC, Cancelled, bitrate, encoder, exists, fit, hidden, marked, place, runPipeline} from './media.js';

const {FLUSH, ACCURATE, KEY_UNIT, SEGMENT} = Gst.SeekFlags;
const ns = t => Math.round(t * Gst.SECOND);
const DECODERS = {h264: ['vah264dec', 'avdec_h264', 'openh264dec'], hevc: ['vah265dec', 'avdec_h265']};

const decode = ({codec}) => {
    const name = DECODERS[codec]?.find(exists);
    return name ? `${codec === 'hevc' ? 'h265parse' : 'h264parse'} ! ${name} ! ${name.startsWith('va') ? 'vapostproc ! video/x-raw ! ' : ''}` : 'decodebin ! ';
};
const source = path => `filesrc ${place(path)} ! qtdemux name=s`;

// ---- the picture
const f = v => v.toFixed(4);
function shader(looks) {
    const lines = looks.map(({start, end, look, fadeIn, fadeOut}) => `if (time >= ${f(start - 0.002)} && time < ${f(end - 0.002)}) {
        ${{black: 'c = vec4(0.0, 0.0, 0.0, 1.0);', blur: 'c = blurred();', pixelate: 'c = pixels();'}[look] ?? ''}
        ${fadeIn ? `c.rgb *= clamp((time - ${f(start)}) / ${f(fadeIn)}, 0.0, 1.0);` : ''}
        ${fadeOut ? `c.rgb *= clamp((${f(end)} - time) / ${f(fadeOut)}, 0.0, 1.0);` : ''} }`);
    return `#ifdef GL_ES
precision highp float;
#endif
varying vec2 v_texcoord;
uniform sampler2D tex;
uniform float time, width, height;
vec4 pixels() {
    vec2 cells = vec2(floor(width / height * 24.0), 24.0), cell = (floor(v_texcoord * cells) + 0.5) / cells;
    vec4 sum = vec4(0.0);
    for (int i = 0; i < 16; i++) sum += texture2D(tex, cell + (vec2(mod(float(i), 4.0), floor(float(i) / 4.0)) - 1.5) / 4.0 / cells);
    return sum / 16.0;
}
vec4 blurred() {
    vec4 sum = vec4(0.0);
    float all = 0.0;
    for (int i = 0; i < 90; i++) {
        float r = sqrt((float(i) + 0.5) / 90.0), a = float(i) * 2.39996, w = exp(-3.0 * r * r);
        sum += w * texture2D(tex, clamp(v_texcoord + r * vec2(cos(a) * height / width, sin(a)) * 0.075, 0.001, 0.999));
        all += w;
    }
    return sum / all;
}
void main() {
    vec4 c = texture2D(tex, v_texcoord);
    ${lines.join('\n    ')}
    gl_FragColor = c;
}`;
}
const picture = looks => looks.length ? 'videoconvert ! glupload ! glcolorconvert ! video/x-raw(memory:GLMemory),format=RGBA ! glshader name=look ! gldownload ! ' : '';

// ---- the sound
const sounds = (clip, edit, more = () => '') => edit.sounds.map((lane, i) =>
    `s.audio_${clip.tracks.indexOf(lane)} ! queue name=gate${i + 1} ! ${clip.aac ? 'aacparse ! avdec_aac' : 'decodebin'} ! audioconvert ! audioresample ! ` +
    `audio/x-raw,format=F32LE,rate=48000,channels=2 ! volume name=${lane} ! ${more(lane, i)}mix.`);
function follow(pipe, edit) {
    const curves = {};
    for (const lane of edit.sounds) {
        const curve = curves[lane] = new GstController.InterpolationControlSource({mode: GstController.InterpolationMode.LINEAR}), volume = pipe.get_by_name(lane);
        volume.add_control_binding(GstController.DirectControlBinding.new_absolute(volume, 'volume', curve));
        bend(curve, edit.volumes(lane));
    }
    return curves;
}
function bend(curve, points) {
    curve.unset_all();
    for (const [t, v] of points)
        curve.set(ns(Math.max(t, 0)), v);
}
// The filter wants time to run on without a jump, so what is left of the sound is put together before it.
const CLEAN = 'audiomixer ! audioconvert ! audio/x-raw,format=S16LE,rate=48000,channels=2 ! webrtcdsp echo-cancel=false gain-control=false noise-suppression-level=high ! ' +
    'audioconvert ! audio/x-raw,format=F32LE,rate=48000,channels=2 ! ';
const visit = ([from, to], flags) => Gst.Event.new_seek(1, Gst.Format.TIME, flags, Gst.SeekType.SET, ns(from), Gst.SeekType.SET, ns(to));

// ---- playing
export class Player {
    // shown(paintable): the picture lives there from now on; ended(): the end has been reached; failed(error)
    constructor(path, clip, edit, {shown, ended, failed}) {
        Object.assign(this, {path, clip, edit, shown, ended, failed, playing: false, at: edit.first});
        this._build();
    }

    _build() {
        this._looks = this.edit.looks;
        const pipe = this._pipe = Gst.parse_launch([source(this.path),
            `s.video_0 ! queue name=gate0 ! ${decode(this.clip)}${picture(this._looks)}videoconvertscale n-threads=4 ! gtk4paintablesink name=view`,
            ...this.edit.sounds.length ? ['audiomixer name=mix ! audioconvert ! autoaudiosink', ...sounds(this.clip, this.edit)] : [],
        ].join(' '));
        pipe.get_by_name('look')?.set_property('fragment', shader(this._looks));
        this._curves = follow(pipe, this.edit);
        const bus = this._bus = pipe.get_bus();
        let fresh = true;
        bus.add_signal_watch();
        bus.connect('message::async-done', () => {
            this._busy = false;
            // the old picture stays until there is a new one
            if (fresh)
                this.shown(pipe.get_by_name('view').paintable);
            fresh = false;
            if (this._next !== undefined)
                this.seek(this._next);
        });
        bus.connect('message::segment-done', () => {
            const next = this.edit.kept.findIndex(([from]) => from >= this._range[1] - 0.001);
            if (next >= 0)
                this._visit(next, null, 0);
        });
        bus.connect('message::eos', () => {
            this.pause();
            this.at = this.edit.last;
            this.ended();
        });
        bus.connect('message::error', (_b, message) => this.failed(message.parse_error()[0]));
        this._busy = true;
        this._next = this.at;
        pipe.set_state(Gst.State.PAUSED);
    }

    // from: null for the beginning of the part
    _visit(i, from, flags) {
        const all = this.edit.kept, [start, end] = all[i];
        this._range = [from ?? start, end];
        this._pipe.get_by_name('s').send_event(visit(this._range, flags | ACCURATE | (i < all.length - 1 ? SEGMENT : 0)));
    }

    // only the last of many quick wishes is fulfilled
    seek(t) {
        const all = this.edit.kept;
        if (!all.length)
            return;
        this.at = t;
        if (this._busy) {
            this._next = t;
            return;
        }
        this._next = undefined;
        this._busy = true;
        let i = all.findIndex(([, end]) => t < end - 0.001);
        if (i < 0)
            i = all.length - 1;
        this._visit(i, Math.min(Math.max(t, all[i][0]), all[i][1] - 0.02), FLUSH);
    }

    get time() {
        if (this._busy || !this.playing)
            return this.at;
        const [ok, at] = this._pipe.query_position(Gst.Format.TIME);
        if (ok && at > 0)
            this.at = at / Gst.SECOND;
        return this.at;
    }

    play() {
        if (this.at >= this.edit.last - 0.05 || this.at < this.edit.first)
            this.seek(this.edit.first);
        this.playing = true;
        this._pipe.set_state(Gst.State.PLAYING);
    }

    pause() {
        this.time;      // where it is now stays
        this.playing = false;
        this._pipe.set_state(Gst.State.PAUSED);
    }

    change(edit) {
        const kept = JSON.stringify(this.edit.kept), before = JSON.stringify(this._looks);
        this.edit = edit;
        for (const lane of edit.sounds)
            bend(this._curves[lane], edit.volumes(lane));
        const {looks} = edit, seen = JSON.stringify(looks) !== before;
        if (!!looks.length !== !!this._looks.length) {
            this.close();
            this._build();
            if (this.playing)
                this._pipe.set_state(Gst.State.PLAYING);
            return;
        }
        this._looks = looks;
        if (seen) {
            const look = this._pipe.get_by_name('look');
            look.set_property('fragment', shader(looks));
            look.set_property('update-shader', true);
        }
        if (seen || JSON.stringify(edit.kept) !== kept)
            this.seek(this.time);
    }

    close() {
        this._bus.remove_signal_watch();
        this._pipe.set_state(Gst.State.NULL);
    }
}

// ---- writing
export function outcome(clip, {height, fps, quality, codec}) {
    const [w, h] = fit(clip.width, clip.height, height), rate = Math.min(fps || 240, Math.round(clip.fps));
    const bits = quality === 'source' && clip.bitrate ? Math.max(clip.bitrate * w * h / clip.width / clip.height, 1e6) * (codec === clip.codec ? 1 : codec === 'hevc' ? 0.65 : 1.5)
        : bitrate(w, h, rate, quality === 'source' ? 'high' : quality, codec);
    return {width: w, height: h, rate, bits: Math.round(bits)};
}

// how: height, fps (0: as it is), quality, codec, lanes: each sound also on a track of its own, clean: less noise from the microphone;
// before(): the film is complete and about to get its name
export async function write(path, clip, edit, to, how, {cancellable, tell, before = () => {}}) {
    const {width, height, rate, bits} = outcome(clip, how), temp = hidden(to), apart = how.lanes && edit.sounds.length > 1;
    const tracks = !edit.sounds.length ? [] : apart ? ['mix', ...edit.sounds] : [edit.sounds.length > 1 ? 'mix' : edit.sounds[0]];
    const {card, text} = encoder(how.codec, bits, rate), {looks} = edit;
    // only the sound is different: the picture goes along as it is
    const untouched = !looks.length && clip.codec === how.codec && how.quality === 'source' && width === clip.width && height === clip.height &&
        rate === Math.round(clip.fps) && edit.lanes.video.every(p => !p.removed);
    const pipeline = [`${/mov$/.test(to) ? 'qtmux' : 'mp4mux'} name=mux ! filesink ${place(temp)}`, source(path),
        ...untouched ? [`s.video_0 ! queue name=gate0 ! ${clip.codec === 'hevc' ? 'h265parse' : 'h264parse'} ! ${marked(tracks)} ! queue ! mux.video_0`] : [
            `s.video_0 ! queue name=gate0 ! ${decode(clip)}${picture(looks)}videoconvertscale n-threads=4 !`,
            rate < Math.round(clip.fps) ? `videorate drop-only=true max-rate=${rate} !` : '',
            `video/x-raw,format=${card ? 'NV12' : 'I420'},width=${width},height=${height} ! capssetter caps="video/x-raw,framerate=${rate}/1" !`,
            `${card ? 'vapostproc ! ' : ''}${text} ! ${marked(tracks)} ! queue ! mux.video_0`],
        ...edit.sounds.length ? [`audiomixer name=mix ! audiodynamic characteristics=soft-knee threshold=0.8 ratio=0.25 ! ${AAC} ! queue ! mux.audio_0`,
            ...sounds(clip, edit, (lane, i) => (how.clean && lane === 'mic' ? CLEAN : '') + (apart ? `tee name=t${i} t${i}. ! queue max-size-time=0 max-size-bytes=0 max-size-buffers=0 ! ${AAC} ! queue ! mux.audio_${i + 1} t${i}. ! queue ! ` : ''))] : [],
    ].join(' ');
    const all = edit.kept, long = edit.length;
    let i = 0, done = 0;
    const next = demux => demux.send_event(visit(all[i], ACCURATE | (i < all.length - 1 ? SEGMENT : 0)));
    try {
        await runPipeline(pipeline, {
            cancellable,
            // how far it is comes from the time of the clip
            tell: (_part, at) => {
                if (at >= all[i][0] && at <= all[i][1])
                    tell((done + at - all[i][0]) / long);
            },
            // The file must not see a jump backwards. So nothing gets past the gates until the first part has been found.
            gates: ['gate0', ...edit.sounds.map((_l, n) => `gate${n + 1}`)], pads: clip.tracks.length + 1,
            begin: pipe => {
                follow(pipe, edit);
                pipe.get_by_name('look')?.set_property('fragment', shader(looks));
                const demux = pipe.get_by_name('s');
                pipe.get_bus().connect('message::segment-done', () => {
                    done += all[i][1] - all[i][0];
                    i++;
                    next(demux);
                });
                next(demux);
            },
        });
        before();
        GLib.rename(temp, to);
    } catch (e) {
        GLib.unlink(temp);
        throw e;
    }
}

// one whole picture, as the edit shows it
export async function still(path, clip, edit, at, to) {
    const {looks} = edit;
    await runPipeline(`${source(path)} s.video_0 ! queue name=gate0 ! ${decode(clip)}${picture(looks)}videoconvert ! pngenc snapshot=true ! filesink ${place(to)}`, {
        gates: ['gate0'], pads: clip.tracks.length + 1,
        begin(pipe) {
            pipe.get_by_name('look')?.set_property('fragment', shader(looks));
            pipe.get_by_name('s').send_event(visit([Math.min(at, clip.duration - 0.05), clip.duration], ACCURATE));
        },
    });
}

// ---- for the time line
// small pictures, evenly spread; got(textures) comes twice: after the first eight and at the end
export function pictures(path, clip, count, cancellable, got) {
    const height = 90, width = Math.round(clip.width / clip.height * height / 4) * 4, list = [];
    const pipe = Gst.parse_launch(`${source(path)} s.video_0 ! ${decode(clip)}videoconvertscale ! video/x-raw,format=RGB,width=${width},height=${height} ! fakesink name=out sync=false`);
    const bus = pipe.get_bus(), out = pipe.get_by_name('out');
    const end = () => {
        cancellable.disconnect(stop);
        bus.remove_signal_watch();
        pipe.set_state(Gst.State.NULL);
        got(list);
    };
    const stop = cancellable.connect(() => GLib.idle_add_once(GLib.PRIORITY_DEFAULT, end));
    let i = -1;
    bus.add_signal_watch();
    bus.connect('message::error', end);
    bus.connect('message::async-done', () => {
        const buffer = i >= 0 ? out.last_sample?.get_buffer() : null;
        if (buffer)
            list.push(Gdk.MemoryTexture.new(width, height, Gdk.MemoryFormat.R8G8B8, new GLib.Bytes(buffer.extract_dup(0, buffer.get_size())), Math.ceil(width * 3 / 4) * 4));
        if (i === 7)
            got([...list]);
        if (++i === count)
            end();
        else
            pipe.seek_simple(Gst.Format.TIME, FLUSH | KEY_UNIT, ns(clip.duration * (i + 0.5) / count));
    });
    pipe.set_state(Gst.State.PAUSED);
}

// the loudest moment of each small piece, 0 to 1
export async function wave(path, clip, lane, cancellable) {
    const pieces = 2400, each = Math.max(clip.duration / pieces, 0.01), out = new Float32Array(Math.ceil(clip.duration / each));
    await runPipeline(`${source(path)} s.audio_${clip.tracks.indexOf(lane)} ! queue ! ${clip.aac ? 'aacparse ! avdec_aac' : 'decodebin'} ! audioconvert ! ` +
        `audio/x-raw,channels=1 ! level interval=${ns(each)} ! fakesink sync=false`, {
        cancellable,
        prepare: pipe => pipe.get_bus().connect('message::element', (_b, message) => {
            const said = message.get_structure().to_string(), at = Number(/ stream-time=\D*64\)(\d+)/.exec(said)?.[1]) / Gst.SECOND;
            const peak = Number(/ peak=[^<]*<\s*([-\d.einf]+)/.exec(said)?.[1]);
            out[Math.floor(at / each + 0.5)] = Number.isFinite(peak) ? 10 ** (peak / 20) : 0;      // outside of the list: nothing
        }),
    }).catch(e => {
        if (!(e instanceof Cancelled))
            throw e;
    });
    const top = Math.max(out.reduce((a, b) => Math.max(a, b), 0), 0.05);
    return out.map(v => Math.min(v / top, 1));
}
