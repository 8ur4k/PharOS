#!/bin/bash
# The desktop's own settings, one per line: schema key value. install.sh applies them and
# remembers what was there before.
M=org.gnome.mutter; W=org.gnome.desktop.wm.keybindings; K=org.gnome.shell.keybindings; I=org.gnome.desktop.interface
cat <<L
org.gnome.desktop.wm.preferences button-layout 'close,minimize,maximize:'
$M overlay-key ''
$M center-new-windows true
$M edge-tiling true
$I enable-hot-corners false
$I enable-animations true
$I clock-show-date true
$I clock-show-weekday true
$I cursor-theme 'PharOS'
$I accent-color 'purple'
$I icon-theme 'PharOS'
$W switch-input-source ['<Control>space']
$W switch-input-source-backward ['<Shift><Control>space']
$W switch-applications ['<Super>Tab','<Alt>Tab']
$W switch-applications-backward ['<Shift><Super>Tab','<Shift><Alt>Tab']
$W switch-group ['<Super>Above_Tab']
$W switch-group-backward ['<Shift><Super>Above_Tab']
$W minimize ['<Super>m']
$W toggle-fullscreen ['<Control><Super>f']
$W switch-to-workspace-left ['<Control><Super>Left','<Super>Page_Up']
$W switch-to-workspace-right ['<Control><Super>Right','<Super>Page_Down']
$W panel-run-dialog []
$K toggle-overview ['<Control><Super>Up']
$K toggle-application-view []
$K toggle-message-tray []
$K toggle-quick-settings []
$K focus-active-notification []
$K screenshot ['<Shift><Super>3','<Shift>Print']
$K show-screenshot-ui ['<Shift><Super>4','<Shift><Super>5','Print']
org.gnome.settings-daemon.plugins.media-keys screensaver ['<Control><Super>q']
org.gnome.nautilus.preferences show-image-thumbnails 'always'
L
