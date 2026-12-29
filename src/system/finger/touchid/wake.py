"""Tells a T2 what the start-up program of a Mac tells it before macOS begins; without it the part of the chip that knows the
fingers sleeps. It goes through the SMC, whose driver lets nobody else write there, so this runs right at the start, before
that driver is loaded, and only then. The chip needs some seconds; nobody waits for them here."""
import ctypes
import mmap
import os
import re
import struct
import sys
import time

READ, WRITE = 0x10, 0x11
STATUS = 0x4005


class Smc:
    def __init__(self):
        with open('/proc/iomem') as f:
            place = re.search(r'^ *([0-9a-f]+)-([0-9a-f]+) : APP0001:00$', f.read(), re.M)
        start, end = (int(n, 16) for n in place.groups())
        if not start or end - start < STATUS:
            sys.exit('the SMC is not where it should be')
        fd = os.open('/dev/mem', os.O_RDWR | os.O_SYNC)
        self._map = mmap.mmap(fd, end + 1 - start, offset=start)
        os.close(fd)

    def _byte(self, at):
        return ctypes.c_uint8.from_buffer(self._map, at)

    def _do(self, order, key):
        ctypes.c_uint32.from_buffer(self._map, 0x78).value = int.from_bytes(key, 'little')
        self._byte(0x7e).value = 0
        self._byte(0x7f).value = order
        until = time.monotonic() + 1
        while not self._byte(STATUS).value & 0x20:
            if time.monotonic() > until:
                sys.exit('the SMC does not answer')
            time.sleep(.001)
        if self._byte(0x7f).value:
            sys.exit(f'the SMC refuses {key.decode()}')

    def _clear(self):
        if self._byte(STATUS).value:
            self._byte(STATUS).value = 0

    def read(self, key, size):
        self._clear()
        self._do(READ, key)
        return bytes(self._byte(i).value for i in range(size))

    def write(self, key, data):
        self._clear()
        for i, b in enumerate(data):
            self._byte(i).value = b
        self._byte(0x7d).value = len(data)
        self._do(WRITE, key)


if os.path.exists('/sys/bus/platform/drivers/macsmc-acpi'):
    sys.exit('too late, the driver of the SMC is there')
with open('/sys/class/dmi/id/bios_version') as f:
    version = re.search(r'\(iBridge: (\d+)\.(\d+)\.(\d+)\.(\d+)\.(\d+),(\d+)', f.read())
smc = Smc()
if smc.read(b'EFMV', 32) == b'\xfe' + bytes(31):      # nobody has told it yet
    smc.write(b'EFMV', b'\1\1\0\0' + struct.pack('<6I', *map(int, version.groups())) + bytes(4))
    smc.write(b'EFMS', b'\0')
    smc.write(b'EFBS', b'\x11')
