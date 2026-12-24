# Runs in the new system at the end of its installation.
%post
grubby --update-kernel=ALL --args=plymouth.ignore-serial-consoles
sed -i '1s/$/ plymouth.ignore-serial-consoles/' /etc/kernel/cmdline
# the installer has done its work
dnf remove -y 'anaconda*' livesys-scripts dracut-live
rm -f /usr/share/anaconda/post-scripts/90-pharos.ks /etc/dracut.conf.d/90-disc.conf
%end
