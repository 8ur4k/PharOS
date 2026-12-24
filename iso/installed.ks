# Runs in the new system at the end of its installation.
%post
grubby --update-kernel=ALL --args=plymouth.ignore-serial-consoles
sed -i '1s/$/ plymouth.ignore-serial-consoles/' /etc/kernel/cmdline
# the installer has done its work
dnf remove -y 'anaconda*' livesys-scripts dracut-live
rm -f /etc/dracut.conf.d/90-disc.conf
# the language is known now
/usr/local/libexec/pharos/bootscreen
%end

# On a Mac with a T2 chip the disc has taken the firmware of Wi-Fi and Bluetooth from macOS
# (get-apple-firmware.service of t2linux), which is gone now.
%post --nochroot
folder=/usr/lib/firmware/brcm
if [ -e /usr/libexec/get-apple-firmware ]; then cp -n $folder/*apple* /mnt/sysimage$folder/; fi
%end
