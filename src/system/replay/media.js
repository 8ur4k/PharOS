// What the recorder and the editor both do with clips: names, sizes, and copying or cutting a film without encoding it anew.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gst from 'gi://Gst?version=1.0';
import GstPbutils from 'gi://GstPbutils?version=1.0';

Gst.init(null);

export const SCHEMA = 'org.gnome.shell.extensions.pharos.replay';
// bits for each pixel of a frame
const QUALITY = {low: 0.035, fair: 0.06, high: 0.10, highest: 0.17};
// Written into each clip: which sound is on which track. The first is what players play.
const LANES = 'pharos-lanes ';

export const exists = name => !!Gst.ElementFactory.find(name);
// The processor of the computer has to do it if the graphics card cannot. In pieces that are worked on at the same
// time; the kind "camera" is by far the quickest and looks the same.
// Whole pictures are at most two seconds apart, so a clip can be cut and searched quickly.
export function encoder(codec, bitrate, fps) {
    const kbit = Math.round(bitrate / 1000), names = codec === 'hevc' ? ['vah265enc', 'vah265lpenc'] : ['vah264enc', 'vah264lpenc'];
    const card = names.find(exists);
    const parse = codec === 'hevc' && card ? 'h265parse' : 'h264parse';
    if (card)
        return {card, text: `${card} rate-control=vbr bitrate=${kbit} key-int-max=${2 * fps} ! ${parse}`};
    const n = Math.min(GLib.get_num_processors(), 8);
    return {card, text: 'openh264enc usage-type=camera complexity=low rate-control=bitrate adaptive-quantization=false ' +
        `background-detection=false scene-change-detection=false gop-size=${2 * fps} slice-mode=n-slices ` +
        `num-slices=${n} multi-thread=${n} bitrate=${bitrate} ! ${parse}`};
}

export function fit(width, height, most) {
    const by = Math.min(1, (most || height) / height, 7680 / width);
    return [width, height].map(v => Math.max(2, Math.round(v * by) & ~1));
}

// frames of a screen are much alike, so twice as many do not need twice the room
export function bitrate(width, height, fps, quality, codec) {
    const bits = width * height * 30 * (fps / 30) ** 0.7 * QUALITY[quality] * (codec === 'hevc' ? 0.65 : 1);
    return Math.round(Math.min(Math.max(bits, 1e6), 160e6));
}

export const AAC = 'audioconvert ! fdkaacenc bitrate=192000 ! aacparse';

export function clipsFolder(settings) {
    const chosen = settings.get_string('folder');
    return chosen || GLib.build_filenamev([GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_VIDEOS) ?? GLib.get_home_dir(), 'Replay Buffer']);
}

export function freePath(folder, name, ending) {
    for (let n = 1; ; n++) {
        const path = GLib.build_filenamev([folder, `${name}${n > 1 ? ` (${n})` : ''}.${ending}`]);
        if (!GLib.file_test(path, GLib.FileTest.EXISTS))
            return path;
    }
}

// Unfinished work lies hidden beside the place it is meant for, and is named after the process that writes it.
const OWN = /^\..*\.pharos-(\d+)-?\d?\.(mp4|mov)$/;
export function hidden(path) {
    const [folder, name] = [GLib.path_get_dirname(path), GLib.path_get_basename(path)], dot = name.lastIndexOf('.');
    return GLib.build_filenamev([folder, `.${name.slice(0, dot)}.pharos-${new Gio.Credentials().get_unix_pid()}${name.slice(dot)}`]);
}
// what a process left behind that is no longer there, after a power cut for example
export function sweep(folder) {
    let dir;
    try {
        dir = GLib.Dir.open(folder, 0);
    } catch {
        return;     // no clips yet
    }
    for (let name = dir.read_name(); name; name = dir.read_name()) {
        const pid = OWN.exec(name)?.[1];
        if (pid && !GLib.file_test(`/proc/${pid}`, GLib.FileTest.EXISTS))
            GLib.unlink(GLib.build_filenamev([folder, name]));
    }
}

export class Cancelled extends Error {}

// Runs a pipeline to its end. tell(part, seconds) hears how far it is; prepare(pipe) is called before it starts, and
// ready(pipe) before anything moves. With `gates`, the names of the first elements behind the demuxer "s", nothing gets
// past them until it stands before them and begin(pipe) has been called.
export function runPipeline(text, {tell = null, cancellable = null, prepare = null, ready = null, gates = [], begin = null} = {}) {
    return new Promise((done, fail) => {
        const pipe = Gst.parse_launch(text), bus = pipe.get_bus(), closed = gates.map(name => pipe.get_by_name(name));
        let timer = 0, opening = 0, cancelled = 0;
        const end = error => {
            for (const id of [timer, opening])
                id && GLib.source_remove(id);
            timer = opening = 0;
            if (cancelled)
                cancellable.disconnect(cancelled);
            bus.remove_signal_watch();
            pipe.set_state(Gst.State.NULL);
            if (error)
                fail(error);
            else
                done();
        };
        bus.add_signal_watch();
        bus.connect('message::eos', () => end());
        bus.connect('message::error', (_b, message) => end(message.parse_error()[0]));
        if (cancellable?.is_cancelled()) {
            end(new Cancelled());
            return;
        }
        // disconnect() from inside the signal would wait for itself
        cancelled = cancellable?.connect(() => GLib.idle_add_once(GLib.PRIORITY_DEFAULT, () => end(new Cancelled()))) ?? 0;
        let before = -1, still = 0;
        timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 200, () => {
            const [, at] = pipe.query_position(Gst.Format.TIME), [ok, all] = pipe.query_duration(Gst.Format.TIME);
            still = at === before ? still + 1 : 0;
            before = at;
            if (still === 100) {        // 20 seconds: better an error than a clip that is never ready
                end(new Error('no progress'));
                return GLib.SOURCE_REMOVE;
            }
            if (ok && all > 0)
                tell?.(Math.min(at / all, 1), at / Gst.SECOND);
            return GLib.SOURCE_CONTINUE;
        });
        prepare?.(pipe);
        if (ready) {
            const id = bus.connect('message::async-done', () => {
                bus.disconnect(id);
                ready(pipe);
                pipe.set_state(Gst.State.PLAYING);
            });
        }
        if (begin) {
            closed.forEach(gate => gate.set_locked_state(true));
            const input = pipe.get_by_name('s').get_static_pad('sink');
            opening = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 5, () => {
                // it rests once it stands before the closed gates; before that it would not listen
                if (input.get_task_state() !== Gst.TaskState.PAUSED)
                    return GLib.SOURCE_CONTINUE;
                opening = 0;
                closed.forEach(gate => {
                    gate.set_locked_state(false);
                    gate.sync_state_with_parent();
                });
                begin(pipe);
                pipe.set_state(Gst.State.PLAYING);
                return GLib.SOURCE_REMOVE;
            });
        }
        pipe.set_state(ready || begin ? Gst.State.PAUSED : Gst.State.PLAYING);
    });
}

const quote = text => `"${text.replace(/[\\"]/g, '\\$&')}"`;
export const place = path => `location=${quote(path)}`;
export const marked = names => `taginject tags=${quote(`comment="${LANES}${names.join(' ')}"`)} scope=global`;

// Film and sound of `source` go into `path` as they are. lanes: the tracks with sound in it ("system", "mic"); with
// both of them a track with everything comes first, because players play only one.
export async function copy(source, lanes, path, options) {
    const mux = /mov$/.test(path) ? 'qtmux' : 'mp4mux', both = lanes.length > 1, temp = hidden(path);
    const names = both ? ['mix', ...lanes.map(l => l.name)] : lanes.map(l => l.name);
    const text = [`${mux} name=mux ! filesink ${place(temp)}`, source,
        `s.video_0 ! queue ! ${/hevc/.test(options.codec) ? 'h265parse' : 'h264parse'} ! ${marked(names)} ! mux.video_0`,
        ...both ? [`audiomixer name=mix ! audiodynamic characteristics=soft-knee threshold=0.8 ratio=0.25 ! ${AAC} ! queue ! mux.audio_0`] : [],
        ...lanes.map(({pad}, i) => both
            ? `s.${pad} ! queue ! aacparse ! tee name=t${i} t${i}. ! queue max-size-time=0 max-size-bytes=0 max-size-buffers=0 ! mux.audio_${i + 1} ` +
              `t${i}. ! queue ! avdec_aac ! audioconvert ! audioresample ! mix.`
            : `s.${pad} ! queue ! aacparse ! mux.audio_0`),
    ].join(' ');
    try {
        await runPipeline(text, options);
        GLib.rename(temp, path);
    } catch (e) {
        GLib.unlink(temp);
        throw e;
    }
}

// {duration, width, height, fps, codec, bitrate, aac, tracks: the sounds in their order: mix, system, mic or other,
// sounds: those that can be edited}
export function probe(path) {
    const info = new GstPbutils.Discoverer({timeout: 15 * Gst.SECOND}).discover_uri(GLib.filename_to_uri(path, null));
    const [video] = info.get_video_streams(), sounds = info.get_audio_streams();
    if (!video)
        throw new Error('no picture');
    const [said, comment] = info.get_stream_info().get_tags()?.get_string('comment') ?? [false, ''];
    const names = said && comment.startsWith(LANES) ? comment.slice(LANES.length).split(' ') : [];
    const about = video.get_caps().to_string(), tracks = sounds.map((_s, i) => names.length === sounds.length ? names[i] : 'other');
    const apart = tracks.filter(t => t === 'system' || t === 'mic');
    return {
        duration: info.get_duration() / Gst.SECOND, width: video.get_width(), height: video.get_height(),
        fps: video.get_framerate_num() / (video.get_framerate_denom() || 1) || 60,
        codec: /x-h265/.test(about) ? 'hevc' : /x-h264/.test(about) ? 'h264' : null, bitrate: video.get_bitrate(),
        aac: sounds.every(a => /mpegversion=\(int\)4/.test(a.get_caps().to_string())),
        tracks, sounds: apart.length ? apart : tracks.slice(0, 1),
    };
}

// Quick Cut: only the last minutes stay, from a whole picture on. The film is written anew in two parts and the first is
// thrown away; the one before goes to the Trash. Gives the new length.
export async function shorten(path, minutes) {
    const {duration, codec, tracks} = probe(path), mov = /mov$/.test(path), temp = hidden(path), dot = temp.lastIndexOf('.');
    const part = n => `${temp.slice(0, dot)}-${n}${temp.slice(dot)}`;
    const text = [`splitmuxsink name=mux max-size-time=0 muxer-factory=${mov ? 'qtmux' : 'mp4mux'} ${place(`${temp.slice(0, dot).replaceAll('%', '%%')}-%d${temp.slice(dot)}`)}`,
        `filesrc ${place(path)} ! qtdemux name=s s.video_0 ! queue ! ${codec === 'hevc' ? 'h265parse' : 'h264parse'} !`,
        `${marked(tracks)} ! mux.video`,
        ...tracks.map((_t, i) => `s.audio_${i} ! queue ! aacparse ! mux.audio_${i}`),
    ].join(' ');
    try {
        // whole pictures are at most four seconds apart
        const from = Math.max(duration - minutes * 60 - 4, 0);
        await runPipeline(text, {ready: pipe => pipe.get_by_name('mux').emit('split-at-running-time', from * Gst.SECOND)});
        const left = probe(part(1)).duration;
        Gio.File.new_for_path(path).trash(null);
        GLib.rename(part(1), path);
        return left;
    } finally {
        GLib.unlink(part(0));
        GLib.unlink(part(1));
    }
}
