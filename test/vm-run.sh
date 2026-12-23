# vm-run.sh [ek çekirdek parametresi]
pkill qemu-system; sleep .5; rm -f /tmp/qmon /tmp/ser.log
setsid qemu-system-x86_64 -accel tcg,thread=multi,tb-size=1024 -cpu Nehalem -smp 2 -m 4000 -kernel /srv/vm/boot/vmlinuz -initrd /srv/vm/boot/initrd.img \
 -append "root=/dev/vda rw console=tty0 console=ttyS0 quiet splash plymouth.ignore-serial-consoles systemd.show_status=0 $*" \
 -drive file=/srv/disk.img,format=raw,if=virtio,cache=unsafe -device virtio-vga,xres=1024,yres=640 -display none \
 -device virtio-keyboard-pci -device virtio-mouse-pci -serial unix:/tmp/ser.sock,server=on,wait=off -monitor unix:/tmp/qmon,server=on,wait=off -netdev user,id=n -device virtio-net-pci,netdev=n >/tmp/qemu.log 2>&1 </dev/null &
