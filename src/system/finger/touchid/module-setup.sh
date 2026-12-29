#!/usr/bin/bash
# Part of dracut: takes the program that wakes the chip into the initial system, where it runs before any driver is loaded.
check() { /usr/share/pharos/touchid/here; }
install() { inst_hook pre-udev 10 "$moddir/pharos-wake.sh"; inst_simple "$moddir/pharos-wake" /usr/bin/pharos-wake; }
