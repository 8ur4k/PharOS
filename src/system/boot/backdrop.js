// Extracts the stock style sheets of the login screen and appends the lighthouse backdrop.
const {Gio, GLib} = imports.gi;
const [res, out] = ARGV, dir = '/org/gnome/shell/theme/', R = Gio.Resource.load(res);
const extra = '\n#lockDialogGroup { background-color: #000; background-image: url("file:///usr/share/pharos/dark.png"); background-size: cover; background-position: 0 0; }\n';
let n = 0;
for (const name of R.enumerate_children(dir, 0).filter(f => /^(gdm|gnome-shell[a-z-]*)\.css$/.test(f))) {
    const css = new TextDecoder().decode(R.lookup_data(dir + name, 0).get_data());
    if (css.length < 1000)
        continue;
    GLib.file_set_contents(`${out}/${name}`, css + extra);
    print(`backdrop: ${name}`);
    n++;
}
imports.system.exit(n ? 0 : 1);
