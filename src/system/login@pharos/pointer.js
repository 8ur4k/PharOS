// PharOS Connect: when the mouse of another computer has gone home, our pointer would be left standing at the edge like a
// second one, so it hides until somebody here moves it. It lives here because this also runs at the login screen, while the
// screen is locked, and in a desktop that has only just started and has not heard of the visitor.
import {whileConnecting} from '../desktop@pharos/link.js';

// returns what ends it
export function hidePointer() {
    const tracker = global.backend.get_cursor_tracker(), life = {};
    let left = false, hidden = false;
    const show = () => {
        tracker.disconnectObject(life);
        if (hidden)
            tracker.uninhibit_cursor_visibility();
        hidden = false;
    };
    const monitor = whileConnecting(() => {
        if (left)
            return;
        left = hidden = true;
        tracker.inhibit_cursor_visibility();
        // while nothing else moves, Mutter does not always tell the graphics card
        global.stage.queue_redraw();
        let place = null;
        tracker.connectObject('position-invalidated', () => {
            const mouse = global.backend.get_last_input_device(), at = global.get_pointer().slice(0, 2).join();
            if (!mouse || mouse.name.startsWith('PharOS Connect'))
                return;
            // no device: a new shell puts the pointer where the last one had it, or somebody steers from afar
            if (mouse.get_device_node() || (place ??= at) !== at)
                show();
        }, life);
    }, () => {
        left = false;
        show();
    }, 'left');
    return () => {
        monitor.cancel();
        show();
    };
}
