import AccountsService from 'gi://AccountsService';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';

import {Extension, InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {ScreenShield} from 'resource:///org/gnome/shell/ui/screenShield.js';
import {UnlockDialog} from 'resource:///org/gnome/shell/ui/unlockDialog.js';

import {followLight} from './ambient.js';
import {stayAwake} from './awake.js';
import {answerTouch} from './finger.js';
import {Card, Clock, clockBox, places, sizeUp} from './front.js';
import {Curtain, bridged, heard, quiet, say, sayPointer, state, stay} from './opening.js';
import {frameKeys} from './keys.js';
import {hidePointer} from './pointer.js';
import {openPrivacy} from './privacy.js';
import {Shore} from './scene.js';
import {keepWallpaper} from './wall.js';

// Same places as on the login screen; the hint and the password take turns.
function arrange(dialog, m) {
    const {x, top} = places(m), off = Math.round(x - m.width / 2);
    dialog._pharosClock?.destroy();
    sizeUp(dialog, m);
    const bin = dialog._pharosClock = clockBox(m);
    dialog.insert_child_above(bin, dialog._backgroundGroup);
    dialog._clock._time.hide();
    dialog._clock._date.hide();
    dialog._clock._hint.hide();       // "Click or press a key": everybody knows
    dialog._clock.y_align = Clutter.ActorAlign.START;
    dialog._stack.translation_x = off;
    dialog._notificationsBox.translation_x = off;
    const place = () => {
        const y = dialog._stack.allocation.y1;
        if (Number.isFinite(y))
            dialog._stack.translation_y = top - y;
    };
    dialog._stack.connectObject('notify::allocation', place, bin);
    place();
}

// The mouse brings the question for the password, and with it the finger, as a key or a click does.
function askOnMotion(dialog) {
    const motion = new Clutter.MotionController();
    motion.connect('motion', () => {
        motion.enabled = false;
        dialog._showPrompt();
    });
    dialog.add_action(motion);
    // it listens only while the clock stands there alone
    dialog._promptBox.bind_property('visible', motion, 'enabled', GObject.BindingFlags.SYNC_CREATE | GObject.BindingFlags.INVERT_BOOLEAN);
}

// back to the stock lock screen
function plain(dialog) {
    dialog._pharosClock?.destroy();
    dialog._pharosClock = null;
    dialog._clock._time.show();
    dialog._clock._date.show();
    dialog._clock._hint.show();
    dialog._stack.translation_x = dialog._stack.translation_y = 0;
    dialog._notificationsBox.translation_x = 0;
}

// A picture that comes late in the middle of a repeated movement makes the clock of Mutter 51 run over, and the movement
// never ends. Only the shake after a wrong password or finger repeats, and the lock waits for its end before it opens.
const shake = original => async function ({repeatCount = 0, autoReverse, ...way}) {
    for (let i = 0; i <= repeatCount; i++)
        await original.call(this, autoReverse && i % 2 ? {...way, translation_x: -way.translation_x} : way);
};

export default class PharOS extends Extension {
    enable() {
        this._inject = new InjectionManager();
        this._plainKeys = frameKeys();
        this._showPointer = hidePointer();
        this._inject.overrideMethod(Clutter.Actor.prototype, 'easeAsync', shake);
        this._lockScreen();
        if (!Main.sessionMode.isGreeter) {
            this.privacy = openPrivacy(this._inject);
            this._awake = stayAwake();
            this._ambient = followLight();
            this._wallpaper = keepWallpaper();
        }
        // menus outside the lighthouse belong to it only while it is on screen
        const dress = () => {
            if (Main.sessionMode.isGreeter || Main.sessionMode.isLocked)
                Main.layoutManager.uiGroup.add_style_class_name('pharos-stage');
            else
                Main.layoutManager.uiGroup.remove_style_class_name('pharos-stage');
        };
        this._modeId = Main.sessionMode.connect('updated', dress);
        dress();
        if (Main.sessionMode.isGreeter) {
            let tries = 0;
            this._greeterId = GLib.timeout_add(GLib.PRIORITY_HIGH, 16, () => {
                const dialog = Main.screenShield?._dialog;
                if (!dialog?._authPrompt && ++tries < 600)
                    return GLib.SOURCE_CONTINUE;
                this._greeterId = 0;
                this._greeter(dialog).catch(err => {
                    // a plain login screen beats a pretty one nobody can use
                    logError(err, 'PharOS');
                    this._leaveGreeter();
                    state.curtain?.destroy();
                });
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    disable() {
        // Runs in the lock screen too: the picture there belongs to the dialog and
        // goes away with it, so only the hooks need undoing.
        if (this._greeterId)
            GLib.source_remove(this._greeterId);
        this._greeterId = 0;
        Main.sessionMode.disconnect(this._modeId);
        Main.layoutManager.uiGroup.remove_style_class_name('pharos-stage');
        this._inject.clear();
        this._inject = null;
        this._plainKeys();
        this._plainKeys = null;
        this._showPointer();
        this._showPointer = null;
        this.privacy?.destroy();
        this.privacy = null;
        this._awake?.();
        this._awake = null;
        this._ambient?.();
        this._ambient = null;
        this._wallpaper?.();
        this._wallpaper = null;
        if (this._dialog)
            this._leaveGreeter();
    }

    _leaveGreeter() {
        const dialog = this._dialog;
        this._dialog = null;
        if (!dialog)
            return;
        Main.layoutManager.disconnectObject(this);
        dialog._authPrompt.disconnectObject(this);
        this._quietReader();
        this._clock.destroy();
        this._card?.destroy();
        this._ahead?.curtain.destroy();
        this._shores.forEach(s => s.actor.destroy());
        this._clock = this._card = this._shores = this._ahead = null;
        delete dialog._getFixedTopActorAllocation;
        delete dialog._getCenterActorAllocation;
        dialog.remove_style_class_name('pharos');
        dialog._userSelectionBox.opacity = 255;
        dialog.queue_relayout();
    }

    // ---- login
    async _greeter(dialog) {
        this._dialog = dialog;
        this._shores = [];
        dialog.add_style_class_name('pharos');
        const clock = this._clock = Clock();
        dialog.add_child(clock);
        Main.panel.statusArea.dateMenu?.container.hide();
        const fit = () => {
            this._shores.forEach(s => s.actor.destroy());
            this._shores = Main.layoutManager.monitors.map(m => {
                const s = new Shore(m);
                s.actor.set_position(m.x, m.y);
                Main.screenShield._lockDialogGroup.insert_child_at_index(s.actor, 0);
                return s;
            });
            sizeUp(dialog, Main.layoutManager.primaryMonitor);
        };
        Main.layoutManager.connectObject('monitors-changed', fit, this);
        fit();

        // same column for the clock, the user list and the prompt
        const column = (_box, actor) => {
            const m = Main.layoutManager.primaryMonitor, {x, top} = places(m);
            const b = new Clutter.ActorBox(), [, , w, h] = actor.get_preferred_size();
            b.set_origin(Math.round(x - w / 2), top);
            b.set_size(w, Math.min(h, m.height - top));
            return b;
        };
        dialog._getFixedTopActorAllocation = column;
        dialog._getCenterActorAllocation = column;
        const Proto = Object.getPrototypeOf(dialog), self = this;
        this._inject.overrideMethod(Proto, 'vfunc_allocate', original => function (box) {
            original.call(this, box);
            if (!self._clock)
                return;
            const {x, clock: bottom} = places(Main.layoutManager.primaryMonitor), b = new Clutter.ActorBox();
            const [, , w, h] = clock.get_preferred_size();
            b.set_origin(Math.round(x - w / 2), bottom - h);
            b.set_size(w, h);
            clock.allocate(b);
            if (self._card)
                self._card.allocate(column(box, self._card));
        });
        dialog.queue_relayout();
        this._quietReader = answerTouch(dialog);
        this._farewell(Proto, dialog);

        const user = await this._people(dialog);
        // of the only person the wallpaper is loaded by now, for the light to set out at once
        if (user && bridged()) {
            const curtain = new Curtain();
            this._ahead = {curtain, wall: curtain.wall(user.get_uid())};
        }
        // the dark goes once nothing is left to load
        await quiet(GLib.get_monotonic_time() / 1000 + 5000);
        state.curtain?.rehearse();
        this._ahead?.curtain.warm(this._ahead.wall);
        this._shores?.forEach(s => s.rise());
        state.curtain?.fade(state.dark, 700, () => state.curtain.destroy());
    }

    // One person on this computer: go straight to their password, or to a button if they have none.
    async _people(dialog) {
        const items = () => [...dialog._userList._items.values()];
        const until = async (test, seconds) => {
            for (let i = 0; i < seconds * 20 && !test(); i++)
                await new Promise(ok => GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, 50, ok));
        };
        await until(() => dialog._userListLoaded && dialog._userSelectionBox.visible && items().every(i => i.user.is_loaded), 5);
        if (items().length !== 1)
            return null;
        const [item] = items();
        // the list leaves unseen, so its farewell copy must not be seen either
        const choose = () => {
            dialog._userList.emit('activate', item);
            for (const c of Main.uiGroup.get_children()) {
                if (c instanceof Clutter.Clone && c.source === dialog._userSelectionBox)
                    c.translation_x = -20000;
            }
        };
        const prompt = dialog._authPrompt;
        if (item.user.password_mode === AccountsService.UserPasswordMode.NONE) {
            dialog._userSelectionBox.opacity = 0;
            const card = this._card = Card(item.user, choose);
            dialog.add_child(card);
            // should they be asked something after all, the question takes the place of the button
            prompt.connectObject('prompted', () => card.hide(), 'reset', () => card.show(), this);
            card.button.grab_key_focus();
            return item.user;
        }
        let asked = false;
        prompt.connectObject('prompted', () => (asked = true), this);
        prompt.cancelButton.set({opacity: 0, reactive: false});
        choose();
        await until(() => asked, 5);
        return item.user;
    }

    // The questions fade from the login screen, and its light uncovers the wallpaper, which stays until the desktop takes over.
    _farewell(Proto, dialog) {
        const self = this;
        let curtain = null, wall = null, watch = 0;
        const back = () => {
            curtain?.destroy();
            curtain = wall = null;
            global.backend.get_cursor_tracker().disconnectObject(self);
        };
        this._inject.overrideMethod(Proto, '_startSession', () => function (service) {
            self._quietReader();
            ({curtain, wall} = self._ahead ?? {curtain: new Curtain()});
            self._ahead = null;
            const start = () => this._greeter.call_start_session_when_ready(service, true, null).catch(e => {
                logError(e);
                back();
            });
            if (!bridged()) {
                curtain.beam(start);
                return;
            }
            // The light sets out at once. If the new session takes the screen for a moment all the same, the picture
            // stops, and it does when the screen is back.
            wall ??= curtain.wall(this._user?.get_uid());
            // the pointer stays where it is when the desktop takes over
            const tracker = global.backend.get_cursor_tracker();
            tracker.disconnectObject(self);
            tracker.connectObject('position-invalidated', sayPointer, self);
            stay().then(kept => {
                sayPointer();
                start();
                if (kept)
                    this._loginScreenSessionActivated();
            }).catch(e => {
                logError(e, 'PharOS');
                back();
            });
        });
        this._inject.overrideMethod(Proto, '_loginScreenSessionActivated', original => function () {
            // the screen is here for a while, only for the light
            if (curtain && bridged() && heard()) {
                if (wall) {
                    curtain.warm(wall);
                    const under = wall, beam = curtain.beam(() => (under.box.opacity = 255));
                    wall = null;
                    curtain.open(() => {
                        curtain.drop(beam);
                        say('b');
                    });
                }
                watch ||= GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
                    if (heard())
                        return GLib.SOURCE_CONTINUE;
                    watch = 0;
                    if (this._greeterSessionProxy?.Active)      // nobody took over: this is the login screen again
                        this._loginScreenSessionActivated();
                    return GLib.SOURCE_REMOVE;
                });
                return;
            }
            original.call(this);
            back();
        });
        dialog._authPrompt.connectObject('reset', back, this);
    }

    // ---- lock
    _lockScreen() {
        const self = this;
        this._inject.overrideMethod(UnlockDialog.prototype, '_createBackground', original => function (monitorIndex) {
            const m = Main.layoutManager.monitors[monitorIndex];
            let shore;
            try {
                shore = new Shore(m);
            } catch (e) {
                // the picture is ours, the lock is not: without the one, keep the other
                logError(e, 'PharOS');
                original.call(this, monitorIndex);
                return;
            }
            shore.actor.set_position(m.x, m.y);
            this._backgroundGroup.add_child(shore.actor);
            this._pharos.push(shore);
            if (m !== Main.layoutManager.primaryMonitor)
                return;
            // the dialog is still being built at this point
            GLib.idle_add_once(GLib.PRIORITY_HIGH, () => {
                if (!this._pharos.includes(shore) || !this._stack)
                    return;
                try {
                    arrange(this, m);
                } catch (err) {
                    logError(err, 'PharOS');
                    plain(this);
                }
                self.privacy?.lockScreen?.(this);
            });
        });
        this._inject.overrideMethod(UnlockDialog.prototype, '_updateBackgroundEffects', original => function () {
            // no blur over the lighthouse; the stock picture keeps its own
            if (this._bgManagers.length)
                original.call(this);
        });
        this._inject.overrideMethod(UnlockDialog.prototype, '_updateBackgrounds', original => function () {
            this._pharos = [];
            original.call(this);
            this.add_style_class_name('pharos');
        });
        this._inject.overrideMethod(UnlockDialog.prototype, 'open', original => function () {
            askOnMotion(this);
            return original.call(this);
        });
        // back from a dark screen: the lighthouse rises
        this._inject.overrideMethod(ScreenShield.prototype, '_onUserBecameActive', original => function () {
            original.call(this);
            if (this._isLocked && !Main.sessionMode.isGreeter)
                this._dialog?._pharos?.forEach(s => s.rise());
        });
        // Unlocked: its light opens the desktop. The lock itself goes as soon as its picture covers the screen.
        this._inject.overrideMethod(ScreenShield.prototype, '_continueDeactivate', original => function (animate) {
            const seen = !this._isGreeter && !!this._dialog?._pharos?.length && this.lockScreenShown &&
                !this._longLightbox.visible && !this._shortLightbox.visible;
            if (!seen) {
                original.call(this, animate);
                return;
            }
            new Curtain().openOver(() => this._dialog && original.call(this, false));
        });
    }
}
