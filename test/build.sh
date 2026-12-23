cd /home/claude/os
for v in dark light; do npx sass --no-source-map -q --style=expanded scss/$v.scss src/desktop@pharos/stylesheet-$v.css 2>&1 | head -12; done
R=/srv/g51/root; E=$R/.local/share/gnome-shell/extensions; mkdir -p $R/bg $E $R/.config; cp -f src/backgrounds/* $R/bg/
rm -rf $E/*; cp -r src/desktop@pharos $E/; glib-compile-schemas $E/desktop@pharos/schemas
rm -rf $R/.config/gtk-4.0; cp -r src/gtk-4.0 $R/.config/; sed -i "s#@RUNTIME@#/tmp/xdg#" $R/.config/gtk-4.0/gtk.css; mkdir -p $R/.local/share/icons; rm -rf $R/.local/share/icons/*; cp -r src/icons/PharOS $R/.local/share/icons/; chown -R root:root $R/.local $R/.config
printf "[Settings]\ngtk-decoration-layout=close,minimize,maximize:\n" > $R/.config/gtk-4.0/settings.ini
cp src/settings.sh $R/settings.sh
