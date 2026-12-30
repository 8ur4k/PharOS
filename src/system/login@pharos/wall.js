// The wallpaper of each account, where the login screen can find it: its light uncovers it while the desktop is still loading.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const OURS = '/usr/share/backgrounds/pharos/pharos-dark.jpg';
const kept = uid => Gio.File.new_for_path(`/var/cache/pharos/${uid}`);      // the folder: boot/pharos-bridge.service

// How it looks on the login screen; nobody but its owner can have put it there. A link is read, not followed:
// the kernel lets nobody follow the links of others in a folder that is open to all.
export function wallpaper(uid) {
    let file = Gio.File.new_for_path(OURS);
    try {
        const there = kept(uid).query_info('unix::uid,standard::symlink-target', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
        if (there.get_attribute_uint32('unix::uid') === uid) {
            const target = there.get_symlink_target();
            file = target ? Gio.File.new_for_path(target) : kept(uid);
        }
    } catch {
        // not logged in since there was such a folder
    }
    return `background-color: #000; background-image: url("${file.get_uri()}"); background-size: cover; background-position: center;`;
}

function keep(uri) {
    const from = Gio.File.new_for_uri(uri), to = kept(new Gio.Credentials().get_unix_user());
    const what = 'time::modified,standard::size,standard::symlink-target';
    const about = file => {
        try {
            return file.query_info(what, Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
        } catch {
            return null;
        }
    };
    const there = about(to), path = from.get_path();
    // what everybody can read stays where it is
    if (path?.startsWith('/usr/')) {
        if (there?.get_symlink_target() === path)
            return;
        if (there)
            to.delete(null);
        to.make_symbolic_link(path, null);
        return;
    }
    const mine = about(from);
    if (there && mine && ['time::modified', 'standard::size'].every(k => there.get_attribute_as_string(k) === mine.get_attribute_as_string(k)))
        return;
    if (there)
        to.delete(null);
    from.copy_async(to, Gio.FileCopyFlags.TARGET_DEFAULT_PERMS, GLib.PRIORITY_LOW, null, null, (_f, res) => {
        try {
            from.copy_finish(res);
        } catch (e) {
            logError(e, 'PharOS');
        }
    });
}

// returns what ends it
export function keepWallpaper() {
    const settings = new Gio.Settings({schema_id: 'org.gnome.desktop.background'}), look = St.Settings.get();
    const now = () => {
        try {
            keep(settings.get_string(Main.getStyleVariant() === 'light' ? 'picture-uri' : 'picture-uri-dark'));
        } catch (e) {
            logError(e, 'PharOS');      // the login screen shows ours
        }
    };
    const changed = settings.connect('changed', now), shade = look.connect('notify::color-scheme', now);
    now();
    return () => {
        settings.disconnect(changed);
        look.disconnect(shade);
    };
}
