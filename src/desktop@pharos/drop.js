// Desktop files dropped on a window: a window of Files takes them into the folder it shows,
// any other app opens them if it can.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

import {DragMotionResult} from 'resource:///org/gnome/shell/ui/dnd.js';

import {openWith} from './util.js';
import {FILES} from './windows.js';

const MANAGER = 'org.freedesktop.FileManager1';
const ABOUT = 'id::filesystem,access::can-write,standard::display-name';

const about = file => new Promise(ok => {
    file.query_info_async(ABOUT, Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, null, (f, res) => {
        try {
            const info = f.query_info_finish(res);
            ok({file, name: info.get_display_name(), disk: info.get_attribute_string('id::filesystem'), open: info.get_attribute_boolean('access::can-write')});
        } catch {
            ok({file});
        }
    });
});

const openFolders = () => new Promise(ok => {
    Gio.DBus.session.call(MANAGER, `/${MANAGER.replaceAll('.', '/')}`, 'org.freedesktop.DBus.Properties', 'Get',
        new GLib.Variant('(ss)', [MANAGER, 'OpenWindowsWithLocations']), null, Gio.DBusCallFlags.NO_AUTO_START, -1, null, (bus, res) => {
            try {
                ok(bus.call_finish(res).recursiveUnpack()[0]);
            } catch {
                ok({});     // Files is not running
            }
        });
});

export class WindowDrop {
    constructor(desktop) {
        this._desktop = desktop;
        // everything dropped on a window passes its group
        global.window_group._delegate = this;
    }

    // A drag begins: which folders are open? Files is asked once, and not started for it.
    look() {
        this._folders = null;       // window of Files (its D-Bus path) -> its tabs
        this._takes = new Map();    // other windows -> whether their app opens these files
        this._asked = this._ask();
    }

    async _ask() {
        const windows = await openFolders(), folders = new Map();
        this._home = await about(this._desktop.dir);
        for (const [path, uris] of Object.entries(windows))
            folders.set(path, await Promise.all([...new Set(uris)].map(uri => about(Gio.File.new_for_uri(uri)))));
        this._folders = folders;
    }

    // the folder in front; its name is the title of the window, only the home folder has a title of its own
    _folder(win) {
        const tabs = this._folders?.get(win.get_gtk_window_object_path()) ?? [];
        return tabs.length < 2 ? tabs[0] : tabs.find(t => t.name === win.title) ?? tabs.find(t => t.file.get_path() === GLib.get_home_dir());
    }

    // what a drop at this place does: [sign at the pointer, action], or null
    _plan(win, source) {
        const {desktop, desktopFiles: files} = source, {MOVE_DROP, COPY_DROP} = DragMotionResult;
        const app = Shell.WindowTracker.get_default().get_window_app(win);
        if (app?.get_id() === FILES) {
            const folder = this._folder(win);
            if (folder?.file.get_uri() === 'trash:///')
                return [MOVE_DROP, () => desktop.trash(files)];
            if (!folder?.open || folder.file.equal(desktop.dir) || files.some(f => f.equal(folder.file) || folder.file.has_prefix(f)))
                return null;
            // to another disk it is a copy, as everywhere
            return folder.disk === this._home.disk
                ? [MOVE_DROP, () => desktop.move(files, folder.file)]
                : [COPY_DROP, () => desktop.copyTo(files, folder.file)];
        }
        if (!this._takes.has(win)) {
            const types = app?.get_app_info()?.get_supported_types() ?? [];
            this._takes.set(win, [...desktop.chosen].every(({item}) => types.some(t => Gio.content_type_is_a(item.kind, t))));
        }
        return this._takes.get(win) ? [COPY_DROP, () => openWith(app, files)] : null;
    }

    // the window under the pointer; the group of the windows has no size, so its own coordinates are worth nothing
    _under() {
        const [x, y] = global.get_pointer();
        return global.get_window_actors().filter(a => a.mapped).map(a => a.meta_window).findLast(w => {
            const f = w.get_frame_rect();
            return x >= f.x && x < f.x + f.width && y >= f.y && y < f.y + f.height;
        });
    }

    handleDragOver(source) {
        if (!source?.desktopFiles)
            return DragMotionResult.CONTINUE;
        const win = this._under();
        if (!win)       // the shadow of a window: the desktop is under it
            return this._desktop.handleDragOver(source);
        this._desktop.target = null;
        return this._plan(win, source)?.[0] ?? DragMotionResult.NO_DROP;
    }

    acceptDrop(source) {
        if (!source?.desktopFiles)
            return false;
        const win = this._under();
        if (!win)
            return this._desktop.acceptDrop(source);
        if (!this._folders) {
            // a quick hand is done before Files has answered
            this._asked.then(() => this._plan(win, source)?.[1]());
            return true;
        }
        const plan = this._plan(win, source);
        plan?.[1]();
        return !!plan;
    }

    destroy() {
        delete global.window_group._delegate;
    }
}
