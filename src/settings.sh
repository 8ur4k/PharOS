#!/bin/bash
# The desktop's own settings, one per line: schema key value. install.sh applies them and
# remembers what was there before.
M=org.gnome.mutter; W=org.gnome.desktop.wm.keybindings; K=org.gnome.shell.keybindings; I=org.gnome.desktop.interface; P=org.gnome.settings-daemon.plugins.media-keys
# Command with a letter, a digit or an arrow belongs to the apps, unless the Mac uses it for the desktop.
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
$W activate-window-menu []
$W maximize []
$W unmaximize []
$W switch-to-workspace-1 []
$W switch-to-workspace-last []
$W move-to-workspace-1 []
$W move-to-workspace-last []
$W move-to-workspace-left ['<Shift><Control><Super>Left']
$W move-to-workspace-right ['<Shift><Control><Super>Right']
$W move-to-monitor-left []
$W move-to-monitor-right []
$W move-to-monitor-up []
$W move-to-monitor-down []
$M.keybindings toggle-tiled-left []
$M.keybindings toggle-tiled-right []
$M.keybindings switch-monitor ['XF86Display']
$K toggle-overview ['<Control><Super>Up']
$K toggle-application-view []
$K toggle-message-tray []
$K toggle-quick-settings []
$K focus-active-notification []
$K shift-overview-up []
$K shift-overview-down []
$(for n in 1 2 3 4 5 6 7 8 9; do echo "$K switch-to-application-$n []"; echo "$K open-new-window-application-$n []"; done)
$K screenshot ['<Shift><Super>3','<Shift>Print']
$K show-screenshot-ui ['<Shift><Super>4','<Shift><Super>5','Print']
$P screensaver ['<Control><Super>q']
$P logout ['<Shift><Super>q']
$P screenreader ['<Super>F5']
$P rotate-video-lock-static ['XF86RotationLockToggle']
org.gnome.nautilus.preferences show-image-thumbnails 'always'
L
