import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GnomeDesktop from 'gi://GnomeDesktop';
import St from 'gi://St';

import {Extension, InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {ScreenShield} from 'resource:///org/gnome/shell/ui/screenShield.js';
import {UnlockDialog} from 'resource:///org/gnome/shell/ui/unlockDialog.js';

import {bridged, say, state} from './opening.js';
import {Scene} from './scene.js';

const COLUMN = 0.225, TOP = 0.40, GAP = 0.035;     // the interface stands on the left, the lighthouse on the right

const Clock = () => {
    const box = new St.BoxLayout({style_class: 'pharos-clock', orientation: Clutter.Orientation.VERTICAL});
    const date = new St.Label({style_class: 'pharos-date', x_align: Clutter.ActorAlign.CENTER});
    const time = new St.Label({style_class: 'pharos-time', x_align: Clutter.ActorAlign.CENTER});
    box.add_child(date);
    box.add_child(time);
    const wall = new GnomeDesktop.WallClock({time_only: true});
    const tick = () => {
        time.text = wall.clock.trim();
        date.text = GLib.DateTime.new_now_local().format('%-d %B %A');
    };
    const id = wall.connect('notify::clock', tick);
    tick();
    box.connect('destroy', () => wall.disconnect(id));
    return box;
};

// low screens get smaller letters, so that everything stays above the clouds
function sizeUp(dialog, m) {
    const h = m.height / St.ThemeContext.get_for_stage(global.stage).scale_factor;
    if (h < 900)
        dialog.add_style_class_name('pharos-low');
    else
        dialog.remove_style_class_name('pharos-low');
}

// Same places as on the login screen; the hint and the password take turns.
function arrange(dialog, m) {
    const off = Math.round(m.width * (COLUMN - 0.5)), top = Math.round(m.height * TOP);
    dialog._pharosClock?.destroy();
    sizeUp(dialog, m);
    const bin = dialog._pharosClock = new St.Bin({
        x: m.x, y: m.y, width: Math.round(m.width * COLUMN) * 2, height: Math.round(top - m.height * GAP),
        y_align: Clutter.ActorAlign.END, child: Clock(),
    });
    bin.child.set({x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.END, x_expand: true, y_expand: true});
    dialog.insert_child_above(bin, dialog._backgroundGroup);
    dialog._clock._time.hide();
    dialog._clock._date.hide();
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

// back to the stock lock screen
function plain(dialog) {
    dialog._pharosClock?.destroy();
    dialog._pharosClock = null;
    dialog._clock._time.show();
    dialog._clock._date.show();
    dialog._stack.translation_x = dialog._stack.translation_y = 0;
    dialog._notificationsBox.translation_x = 0;
}

export default class PharOS extends Extension {
    enable() {
        this._inject = new InjectionManager();
        this._lockScreen();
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
            this._greeterTries = 0;
            this._greeterId = GLib.timeout_add(GLib.PRIORITY_HIGH, 16, () => {
                if (!Main.screenShield?._dialog?._authPrompt && ++this._greeterTries < 600)
                    return GLib.SOURCE_CONTINUE;
                this._greeterId = 0;
                const dialog = Main.screenShield?._dialog;
                try {
                    if (dialog)
                        this._greeter(dialog);
                } catch (err) {
                    // a plain login screen beats a pretty one nobody can use
                    logError(err, 'PharOS');
                    this._scene?.destroy();
                    this._scene = null;
                    delete dialog._getFixedTopActorAllocation;
                    delete dialog._getCenterActorAllocation;
                    dialog.remove_style_class_name('pharos');
                    dialog.opacity = 255;
                    dialog.queue_relayout();
                }
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    disable() {
        // Runs in the lock screen too: the scene there belongs to the dialog and
        // goes away with it, so only the hooks need undoing.
        if (this._greeterId)
            GLib.source_remove(this._greeterId);
        this._greeterId = 0;
        Main.sessionMode.disconnect(this._modeId);
        Main.layoutManager.uiGroup.remove_style_class_name('pharos-stage');
        this._inject.clear();
        this._inject = null;
        this._scene?.destroy();
        this._scene = null;
    }

    // ---- login
    _greeter(dialog) {
        const m = Main.layoutManager.primaryMonitor;
        const scene = this._scene = new Scene(this.dir, m);
        dialog.insert_child_at_index(scene.actor, 0);
        dialog.add_style_class_name('pharos');
        sizeUp(dialog, m);
        const clock = Clock();
        dialog.add_child(clock);
        Main.panel.statusArea.dateMenu?.container.hide();

        // same column for the clock, the user list and the prompt
        const cx = Math.round(m.width * COLUMN), top = Math.round(m.height * TOP);
        const column = (_box, actor) => {
            const b = new Clutter.ActorBox(), [, , w, h] = actor.get_preferred_size();
            b.set_origin(Math.round(cx - w / 2), top);
            b.set_size(w, Math.min(h, m.height - top));
            return b;
        };
        dialog._getFixedTopActorAllocation = column;
        dialog._getCenterActorAllocation = column;
        const Proto = Object.getPrototypeOf(dialog);
        const inject = this._inject;
        inject.overrideMethod(Proto, 'vfunc_allocate', original => function (box) {
            original.call(this, box);
            if (scene.actor.get_parent() !== this)
                return;
            const b = new Clutter.ActorBox();
            b.set_origin(0, 0);
            b.set_size(m.width, m.height);
            scene.actor.allocate(b);
            const [, , w, h] = clock.get_preferred_size();
            b.set_origin(Math.round(cx - w / 2), Math.round(top - h - m.height * GAP));
            b.set_size(w, h);
            clock.allocate(b);
        });
        dialog.remove_all_transitions();
        dialog.opacity = 255;
        dialog.queue_relayout();

        Main.uiGroup.add_child(scene.light);
        scene.light.set_position(m.x, m.y);
        this._farewell(Proto, dialog, scene,
            [clock, dialog._userSelectionBox, dialog._authPrompt, dialog._bottomButtonGroup, Main.layoutManager.panelBox]);
        this._intro = () => this._playIntro(dialog, scene, clock);
        this._intro();
    }

    _playIntro(dialog, scene, clock) {
        // One person on this computer: go straight to their password.
        // The list leaves in the dark, so its farewell copy must not be seen either.
        let picked = false;
        const pick = () => {
            const items = [...dialog._userList?._items?.values() ?? []];
            if (picked && items.length > 1)     // somebody else after all: leave the way back open
                dialog._authPrompt.cancelButton?.set({opacity: 255, reactive: true});
            if (picked || items.length !== 1 || !dialog._userSelectionBox.visible)
                return;
            picked = true;
            dialog._authPrompt.cancelButton?.set({opacity: 0, reactive: false});
            dialog._userList.emit('activate', items[0]);
            for (const c of Main.uiGroup.get_children()) {
                if (c instanceof Clutter.Clone && c.source === dialog._userSelectionBox)
                    c.translation_x = -20000;
            }
        };
        console.log('PharOS: login screen is ready');
        const t0 = scene.now();
        let asked = 0;
        dialog._authPrompt.connectObject('prompted', () => (asked ||= scene.now()), scene.actor);
        scene.play({
            rise: false, calm: !state.unseen, join: state.unseen, start: -0.7,
            ui: [clock, dialog._userSelectionBox, dialog._authPrompt, dialog._bottomButtonGroup, Main.layoutManager.panelBox],
            each: pick,
            // Someone has to be asked something before the light opens this screen. Without a
            // password nobody is: the desktop is next, and the light is kept for it.
            ready: () => scene.live && (dialog._authPrompt.visible && asked && scene.now() - asked > 250 && !!dialog._authPrompt._queryingService) ||
                (dialog._userSelectionBox.visible && dialog._userList?._items?.size > 1) || scene.now() - t0 > 5000,
        });
        if (state.unseen) {
            // on stage in a moment; the rest of the preparations go on under the turning light
            state.unseen = false;
            GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, 250, () => {
                try {
                    scene.rehearse(1);
                } finally {
                    say('3');
                }
            });
        }
    }

    // The desktop is on its way: lights down to the glowing lamp, which is also the first
    // thing the desktop shows. Nothing is seen to stop or to start again.
    _farewell(Proto, dialog, scene, ui) {
        let gone = false, watch = 0;
        const back = () => {
            if (!gone)
                return;
            gone = false;
            scene.still();
            for (const a of ui) {
                a.remove_all_transitions();
                a.opacity = 255;
            }
        };
        this._inject.overrideMethod(Proto, '_startSession', original => function (service) {
            try {
                gone = true;
                for (const a of ui) {
                    if (scene.shown)
                        a.ease({opacity: 0, duration: 300, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
                    else
                        a.opacity = 0;      // never seen so far, and not now either
                }
                if (bridged())
                    scene.turn();       // it goes on turning until the desktop takes over
                else
                    scene.rest();
            } catch (e) {
                logError(e, 'PharOS');
                back();
                original.call(this, service);
                return;
            }
            GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, 480, () =>
                this._greeter.call_start_session_when_ready(service, true, null).catch(e => {
                    logError(e);
                    back();
                }));
        });
        this._inject.overrideMethod(Proto, '_loginScreenSessionActivated', original => function () {
            // the screen comes back here for a while, only to keep the light turning
            if (gone && bridged()) {
                watch ||= GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
                    if (bridged())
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
        dialog._authPrompt.connectObject('reset', () => back(), scene.actor);
        scene.actor.connect('destroy', () => watch && GLib.source_remove(watch));
    }

    // ---- lock
    _lockScreen() {
        const dir = this.dir;
        this._inject.overrideMethod(UnlockDialog.prototype, '_createBackground', original => function (monitorIndex) {
            let scene;
            const m = Main.layoutManager.monitors[monitorIndex];
            try {
                scene = new Scene(dir, m);
            } catch (e) {
                // the picture is ours, the lock is not: without the one, keep the other
                logError(e, 'PharOS');
                original.call(this, monitorIndex);
                return;
            }
            scene.actor.set_position(m.x, m.y);
            this._backgroundGroup.add_child(scene.actor);
            (this._pharos ??= []).push(scene);
            scene.primary = m === Main.layoutManager.primaryMonitor;
            if (scene.primary) {
                // the dialog is still being built at this point
                GLib.idle_add_once(GLib.PRIORITY_HIGH, () => {
                    if (!this._pharos?.includes(scene) || !this._stack)
                        return;
                    try {
                        arrange(this, m);
                    } catch (err) {
                        logError(err, 'PharOS');
                        plain(this);
                    }
                });
            }
        });
        // back from a dark screen: one quick pass of the light
        this._inject.overrideMethod(ScreenShield.prototype, '_onUserBecameActive', original => function () {
            original.call(this);
            const d = this._dialog, scene = d?._pharos?.find(s => s.primary);
            if (!this._isLocked || Main.sessionMode.isGreeter || !scene || scene.playing)
                return;
            try {
                if (scene.light.get_parent() !== d)
                    d.add_child(scene.light);
                scene.light.set_position(scene.actor.x, scene.actor.y);
                scene.play({
                    rise: false, start: -0.25, speed: 1.3,
                    ui: [d._pharosClock, d._stack, d._notificationsBox, d._bottomButtonGroup, Main.layoutManager.panelBox].filter(a => a),
                });
            } catch (e) {
                logError(e, 'PharOS');
                scene.still();
            }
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
    }
}
