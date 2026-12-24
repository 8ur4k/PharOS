// Adds a single call to the shell's own startup file: it is covered before its first frame (login@pharos/opening.js).
// Writes nothing if the expected place is not found; the desktop then opens the stock way.
const {Gio, GLib} = imports.gi;
const [lib, out] = ARGV, name = '/org/gnome/shell/ui/layout.js';
const [, raw] = GLib.file_get_contents(lib);
const magic = [...'GVariant'].map(c => c.charCodeAt(0));
let text = null;
for (let i = raw.indexOf(magic[0]); i >= 0 && !text; i = raw.indexOf(magic[0], i + 1)) {
    if (i % 8 || !magic.every((m, j) => raw[i + j] === m))
        continue;
    try {
        const bytes = Gio.Resource.new_from_data(new GLib.Bytes(raw.slice(i))).lookup_data(name, 0);
        text = new TextDecoder().decode(bytes.get_data());
    } catch {}
}
const at = 'this._systemBackground.show();\n        global.stage.show();';
if (!text || text.split(at).length !== 2) {
    printerr('curtain: expected place not found');
    imports.system.exit(1);
}
const add = `try {
            await (await import('file:///usr/share/gnome-shell/extensions/login@pharos/opening.js')).open(this);
        } catch (e) {
            logError(e, 'PharOS');
        }
        `;
GLib.file_set_contents(out, text.replace(at, add + at));
