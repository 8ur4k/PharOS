shot(){ sleep ${2:-0.6}; gdbus call --session -d org.gnome.Shell -o /org/gnome/Shell/Screenshot -m org.gnome.Shell.Screenshot.Screenshot true false /tmp/n$1.png >/dev/null; }
ev(){ gdbus call --session -d org.gnome.Shell -o /org/gnome/Shell -m org.gnome.Shell.Eval "$1"; }
for i in $(seq 60); do ev "Main.extensionManager.lookup(\"desktop@pharos\").state" 2>/dev/null | grep -q 1 && break; sleep .5; done; sleep 1
ev 'globalThis.X=Main.extensionManager.lookup("desktop@pharos").stateObj; const S=global.stage.context.get_backend().get_default_seat(); globalThis._vp=S.create_virtual_device(imports.gi.Clutter.InputDeviceType.POINTER_DEVICE); globalThis._vk=S.create_virtual_device(imports.gi.Clutter.InputDeviceType.KEYBOARD_DEVICE); globalThis.D=X._dock; 1' >/dev/null
mv_(){ ev "_vp.notify_absolute_motion(imports.gi.GLib.get_monotonic_time(), $1, $2); 1" >/dev/null; sleep ${3:-0.05}; }
bt(){ ev "_vp.notify_button(imports.gi.GLib.get_monotonic_time(), $1, imports.gi.Clutter.ButtonState.$2); 1" >/dev/null; }
click(){ mv_ $1 $2; bt ${3:-1} PRESSED; bt ${3:-1} RELEASED; }
at(){ ev "(()=>{let i=$1; let [x,y]=i.get_transformed_position(); return '@'+Math.round(x+i.width/2)+' '+Math.round(y+i.height/2)+'@'})()" | cut -d@ -f2; }
say(){ echo "$1: $(ev "JSON.stringify($2)")"; }
key(){ ev "(()=>{const C=imports.gi.Clutter,t=imports.gi.GLib.get_monotonic_time(),k='$1'.split('+').map(n=>C['KEY_'+n]); k.forEach((c,i)=>_vk.notify_keyval(t+i,c,C.KeyState.PRESSED)); k.reverse().forEach((c,i)=>_vk.notify_keyval(t+9+i,c,C.KeyState.RELEASED));return 1})()" >/dev/null; }
ev "imports.gi.St.Settings.get().uninhibit_animations(); 1" >/dev/null
ev "Main.overview.visible" | grep -q true && { sleep 2; ev "Main.overview.hide(); 1" >/dev/null; sleep 1.5; }
export WAYLAND_DISPLAY=wayland-0
