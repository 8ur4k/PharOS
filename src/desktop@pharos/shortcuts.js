// Shortcuts live in Settings > Keyboard. This part tells the key daemon which keys the desktop
// listens to, and the menus what to write next to their entries.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {getInputSourceManager} from 'resource:///org/gnome/shell/ui/status/keyboard.js';

import {Signals} from './util.js';

const KEYS = '/run/pharos/keys';
const M = Clutter.ModifierType;
// in the order of the daemon: Control, Option, Shift, Command
const MIX = [M.CONTROL_MASK, M.MOD1_MASK, M.SHIFT_MASK, M.MOD4_MASK];
const SCHEMAS = {
    wm: 'org.gnome.desktop.wm.keybindings', mutter: 'org.gnome.mutter.keybindings', wayland: 'org.gnome.mutter.wayland.keybindings',
    shell: 'org.gnome.shell.keybindings', media: 'org.gnome.settings-daemon.plugins.media-keys',
};
const SIGNS = {
    space: '␣', escape: '⎋', return: '↩', tab: '⇥', backspace: '⌫', delete: '⌦', up: '↑', down: '↓', left: '←', right: '→',
    comma: ',', period: '.', minus: '-', plus: '+', equal: '=', slash: '/', bracketleft: '[', bracketright: ']',
};

// '<Alt><Super>h' > '⌥⌘H'
function sign(accelerator) {
    const has = re => re.test(accelerator), key = accelerator.replace(/<[^>]*>/g, '');
    if (!key)
        return null;
    return `${has(/<(control|ctrl|primary)>/i) ? '⌃' : ''}${has(/<alt>/i) ? '⌥' : ''}${has(/<shift>/i) ? '⇧' : ''}${has(/<super>/i) ? '⌘' : ''}` +
        (SIGNS[key.toLowerCase()] ?? (key.length === 1 ? key.toUpperCase() : key));
}

export class Shortcuts {
    constructor(settings) {
        this._signals = new Signals();
        this._from = {pharos: settings};
        const source = Gio.SettingsSchemaSource.get_default();
        for (const [name, id] of Object.entries(SCHEMAS)) {
            const settings_schema = source.lookup(id, true);
            if (settings_schema)
                this._from[name] = new Gio.Settings({settings_schema});
        }
        for (const from of Object.values(this._from))
            this._signals.on(from, 'changed', () => this._soon());
        this._signals.on(getInputSourceManager(), 'current-source-changed', () => this._soon());
        this._soon(3000);
    }

    // what stands next to a menu entry: the first shortcut set for it, or nothing
    hint(from, key) {
        for (const accelerator of this._from[from]?.get_strv(key) ?? []) {
            const text = sign(accelerator);
            if (text)
                return text;
        }
        return null;
    }

    // other programs take their keys a moment after the change
    _soon(wait = 700) {
        if (this._timer)
            GLib.source_remove(this._timer);
        this._timer = GLib.timeout_add(GLib.PRIORITY_LOW, wait, () => {
            this._timer = 0;
            this._tell();
            return GLib.SOURCE_REMOVE;
        });
    }

    _tell() {
        const list = [];
        for (let mix = 1; mix < 16; mix++) {
            const mask = MIX.reduce((sum, bit, n) => (mix & 1 << n ? sum | bit : sum), 0);
            if (mix === 4)
                continue;       // Shift alone only writes capitals
            for (let code = 1; code < 248; code++) {
                if (global.display.get_keybinding_action(code + 8, mask))
                    list.push(code * 16 + mix);
            }
        }
        try {
            const io = Gio.File.new_for_path(KEYS).open_readwrite(null);
            io.truncate(0, null);
            io.output_stream.write_all(new TextEncoder().encode(`${list.join(' ')} .`), null);
            io.close(null);
        } catch {
            // no key daemon on this computer
        }
    }

    destroy() {
        if (this._timer)
            GLib.source_remove(this._timer);
        this._timer = 0;
        this._signals.clear();
    }
}
