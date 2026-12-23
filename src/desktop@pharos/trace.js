// A stopwatch for smoothness. tools/measure.sh writes a label into a file; for the next
// seconds every frame is timed, and the result goes to the journal. Idle otherwise.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const SECONDS = 5;

export class Trace {
    constructor() {
        this._file = Gio.File.new_for_path(GLib.build_filenamev([GLib.get_user_runtime_dir(), 'pharos-trace']));
        this._monitor = this._file.monitor_file(Gio.FileMonitorFlags.NONE, null);
        this._monitor.connect('changed', (_m, _f, _o, event) => {
            if (event === Gio.FileMonitorEvent.CHANGES_DONE_HINT)
                this._run();
        });
    }

    _run() {
        let label;
        try {
            label = new TextDecoder().decode(this._file.load_contents(null)[1]).trim();
        } catch {
            return;
        }
        this._clock?.stop();
        const clock = this._clock = new Clutter.Timeline({actor: Main.layoutManager.uiGroup, duration: SECONDS * 1000}), gaps = [];
        let last = 0;
        const paint = global.stage.connect('after-paint', () => {
            const now = GLib.get_monotonic_time() / 1000;
            if (last)
                gaps.push(now - last);
            last = now;
        });
        // a frame is only drawn when something changes
        clock.connect('new-frame', () => global.stage.queue_redraw());
        clock.connect('stopped', () => {
            global.stage.disconnect(paint);
            const slow = gaps.filter(g => g > 34).map(g => Math.round(g)).sort((a, b) => b - a);
            console.log(`PharOS: trace ${label}: ${gaps.length} frames, ${slow.length} slow: ${slow.slice(0, 8).join(' ')}`);
        });
        clock.start();
    }

    destroy() {
        this._clock?.stop();
        this._monitor.cancel();
    }
}
