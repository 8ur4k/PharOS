. /root/lib.sh
K='X._desktop'
ev 'Main.messageTray.getSources().forEach(s=>s.destroy());1'>/dev/null; sleep 1; say tiles "$K.tiles.map(t=>[t.item.name,t.cell,t.x,t.y])"
# drag notes.txt left/down by 3 columns, 2 rows
A=$(at "$K.tiles.find(t=>t.item.name=='notes.txt')"); echo A=$A; mv_ 700 700; mv_ $A; bt 1 PRESSED; for i in 1 2 3 4 5 6; do mv_ $((${A% *}-54*i)) $((${A#* }+38*i)); done; shot 1 .3; bt 1 RELEASED; sleep .8; say moved "[$K.tiles.map(t=>[t.item.name,t.cell]),$K._places]"
# band
mv_ 1500 60; bt 1 PRESSED; mv_ 1600 200; mv_ 1900 400; shot 2 .3; say band "$K.chosen.size"; bt 1 RELEASED; sleep .3
ev "$K.newFolder();1" >/dev/null; sleep 1.5; shot 3 .2; say renaming "[$K.tiles.length, String(global.stage.key_focus)]"; for c in d e m o; do key $c; done; key Return; sleep 1; ls /root/Desktop; say focus "X._windowRules.desktopFocused"
# drag photo into the folder
A=$(at "$K.tiles.find(t=>t.item.name.startsWith('photo'))"); B=$(at "$K.tiles.find(t=>t.item.name=='Projects')"); mv_ $A; bt 1 PRESSED; for i in 1 2 3 4; do mv_ $((${A% *}+(${B% *}-${A% *})*i/4)) $((${A#* }+(${B#* }-${A#* })*i/4)); done; bt 1 RELEASED; sleep 2; ls -R /root/Desktop | head
key Escape; A=$(at "$K.tiles.find(t=>t.item.name=='demo')"); click $A; sleep .4; key Delete; sleep 1.5; ls /root/Desktop; say left "$K.tiles.map(t=>t.item.name)"
# double click opens
A=$(at "$K.tiles.find(t=>t.item.name=='notes.txt')"); mv_ 700 700; sleep .5; mv_ $A; bt 1 PRESSED; bt 1 RELEASED; bt 1 PRESSED; bt 1 RELEASED; sleep 7; say opened 'global.get_window_actors().map(a=>a.meta_window.title)'
# type, select all, copy through the menu, paste
for c in h i; do key $c; done; sleep .3; M='Main.panel.statusArea.pharosEdit'; pick(){ click $(at "$M"); sleep .5; click $(at "$M.menu._getMenuItems().find(i=>i.label?.text=='$1')"); sleep .8; }
pick 'Select All'; pick Copy; key End; pick Paste; pick Paste; shot 4 .5; ev 'imports.gi.St.Clipboard.get_default().get_text(0,(c,t)=>{globalThis.CT=t});1'>/dev/null; sleep .5; say clip CT
ev 'X._spotlight.open();1'>/dev/null; for c in n o t; do key $c; done; shot 5 2; key Escape; sleep .5; key Escape; sleep .5; say sp X._spotlight.isOpen
M='Main.panel.statusArea.pharosWindow'; pick 'Zoom'; sleep .6; shot 6; say zoom 'global.display.focus_window.is_maximized()'
