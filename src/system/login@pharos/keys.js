// The language of the keyboard in the bar, in capitals and a frame, as on a Mac: on the desktop, the login and the lock screen.
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// returns what ends it
export function frameKeys() {
    const {_container: box} = Main.panel.statusArea.keyboard;
    const renew = () => Main.panel.statusArea.keyboard._keymapChanged();        // makes the labels anew
    box.add_style_class_name('pharos-keys');
    const id = box.connect('child-added', (_b, label) => {
        const raise = () => (label.text = label.text.toUpperCase());
        label.connect('notify::text', raise);
        raise();
    });
    renew();
    return () => {
        box.disconnect(id);
        box.remove_style_class_name('pharos-keys');
        renew();
    };
}
