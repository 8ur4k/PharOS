// Speaks with a program of ours over its socket, in lines: "word value value".
import Gio from 'gi://Gio';

Gio._promisify(Gio.DataInputStream.prototype, 'read_line_async');
Gio._promisify(Gio.SocketClient.prototype, 'connect_async');

// there, and open to this account
export function reachable(path) {
    try {
        return Gio.File.new_for_path(path).query_info('access::can-write', Gio.FileQueryInfoFlags.NONE, null).get_attribute_boolean('access::can-write');
    } catch {
        return false;
    }
}

// PharOS Connect: its socket, and a file that is there while it is on ("on"), another one while a visitor has gone home and
// left our pointer behind ("left"). Returns what ends the watching.
export const CONNECT = '/run/pharos-connect.sock';
export function whileConnecting(begin, end, what = 'on') {
    const file = Gio.File.new_for_path(`/run/pharos-connect/${what}`), look = () => file.query_exists(null) ? begin() : end();
    const monitor = file.monitor_file(Gio.FileMonitorFlags.NONE, null);
    monitor.connect('changed', look);
    look();
    return monitor;
}

// Listens as long as "actor" lives. heard: one function for each first word; it gets the words after it. gone: the
// program has ended. first: said as soon as the line is there. Returns what speaks to it.
export function listen(path, actor, heard, gone = () => {}, first = null) {
    const stop = new Gio.Cancellable();
    let link;
    const say = words => link?.get_socket().send_with_blocking(new TextEncoder().encode(`${words}\n`), false, null);
    const read = async () => {
        link = await new Gio.SocketClient().connect_async(new Gio.UnixSocketAddress({path}), stop);
        if (first)
            say(first);
        const lines = new Gio.DataInputStream({base_stream: link.get_input_stream()});
        for (;;) {
            const [text] = await lines.read_line_async(0, stop);
            if (text === null) {
                gone();
                return;
            }
            const [what, ...rest] = new TextDecoder().decode(text).split(' ');
            heard[what]?.(...rest);
        }
    };
    read().catch(e => !e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED) && logError(e, 'PharOS')).finally(() => link?.close(null));
    actor.connect('destroy', () => stop.cancel());
    return say;
}
