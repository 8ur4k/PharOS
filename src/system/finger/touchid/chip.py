"""The Secure Enclave of a T2: its mailbox, the credentials in it and the one account of PharOS. The mailbox is a function of
the T2 on the PCI bus that no driver takes. Its four buffers lie in one huge page of memory, which stays where it is until
the next restart, because the chip cannot be told to forget them."""
import ctypes
import fcntl
import glob
import hashlib
import mmap
import os
import secrets
import struct
import time
import uuid

PAGE, HUGE, ROOM = '/dev/hugepages/pharos-touchid', 2 << 20, 0x4000
KEYS, CREDENTIALS = 7, 10       # who is spoken to
BUFFERS = ((KEYS, 2), (KEYS, 3), (CREDENTIALS, 2), (CREDENTIALS, 3))
NOTE, MARK = 0x20000, b'PHAROS01'       # which buffers the chip has been told already
WHO, SESSION = 501, 1       # the first account of a Mac
ALIAS = -WHO
RULE = b'TouchIdEnrollment\0'


class ChipError(Exception):
    def __init__(self, why, status=0):
        super().__init__(f'{why}: {status}' if status else why)
        self.status = status


def awake():
    """the SMC tells whether the chip has heard pharos-wake"""
    with open('/dev/smc', 'r+b', buffering=0) as f:
        said = bytearray(struct.pack('<II32x', int.from_bytes(b'EFMS'), 1))
        fcntl.ioctl(f, 3 << 30 | len(said) << 16 | ord('S') << 8 | 1, said)
    return said[8] == 1


def set_to(path, value):
    with open(path, 'r+') as f:
        if f.read().strip() != value:
            f.seek(0)
            f.write(value)


def blob(b):
    return struct.pack('<I', len(b)) + b + bytes(-len(b) % 4)


class Chip:
    def __init__(self):
        if not awake():
            raise ChipError('asleep')
        self._device = next(d for d in glob.glob('/sys/bus/pci/devices/*') if self._is(d))
        set_to(f'{self._device}/power/control', 'on')
        set_to(f'{self._device}/enable', '1')
        with open(f'{self._device}/resource4', 'r+b', buffering=0) as f:
            self._bar = mmap.mmap(f.fileno(), 0x10000)
        self._count = 0
        if self._read(0x108) == 0xffffffff:
            raise ChipError('asleep')
        self._buffers()

    @staticmethod
    def _is(device):
        with open(f'{device}/vendor') as vendor, open(f'{device}/device') as kind:
            return (vendor.read(), kind.read()) == ('0x106b\n', '0x1802\n')

    def _read(self, at):
        return ctypes.c_uint32.from_buffer(self._bar, at).value

    def _write(self, at, value):
        ctypes.c_uint32.from_buffer(self._bar, at).value = value

    def _buffers(self):
        with open('/proc/sys/vm/nr_hugepages', 'r+') as f:
            if int(f.read()) < 1:
                f.seek(0)
                f.write('1')
        fd = os.open(PAGE, os.O_RDWR | os.O_CREAT, 0o600)
        try:
            os.ftruncate(fd, HUGE)
            self._memory = mmap.mmap(fd, HUGE)
        finally:
            os.close(fd)
        self._memory[HUGE - 1] = 0      # now it is really there
        with open('/proc/self/pagemap', 'rb') as f:
            f.seek(ctypes.addressof(ctypes.c_char.from_buffer(self._memory)) // mmap.PAGESIZE * 8)
            entry, = struct.unpack('<Q', f.read(8))
        place = (entry & (1 << 55) - 1) * mmap.PAGESIZE
        if not entry >> 63 or not place or place % HUGE or place >> 44:
            raise ChipError('no memory the chip can reach')
        with open(f'{self._device}/config', 'r+b', buffering=0) as f:      # may read and write memory
            f.seek(4)
            command, = struct.unpack('<H', f.read(2))
            if command & 6 != 6:
                f.seek(4)
                f.write(struct.pack('<H', command | 6))
        if self._memory[NOTE:NOTE + 8] != MARK:
            self._memory[NOTE:NOTE + 16] = MARK + bytes(8)
        for n, (whom, code) in enumerate(BUFFERS):
            if self._memory[NOTE + 8 + n]:
                continue
            self._memory[NOTE + 8 + n] = 1      # even without an answer the chip may know it now
            said = self._talk([code << 16 | whom << 24 | (n + 1) << 8, place + n * ROOM >> 12, ROOM],
                              lambda m, n=n: m[0] & 0x1f == 0 and m[0] >> 8 & 255 == n + 1)
            if said[1]:
                raise ChipError(f'buffer {n}', said[1])

    def _wait(self, at, bit):
        until = time.monotonic() + 5
        while self._read(at) & bit:
            if time.monotonic() > until:
                raise ChipError('no answer')
            time.sleep(.0002)

    def _talk(self, words, mine):
        self._wait(0x10c, 1 << 16)
        for i, word in enumerate([*words, 0]):
            self._write(0x820 + 4 * i, word)
        for _ in range(32):     # it also tells things nobody asked for
            self._wait(0x108, 1 << 17)
            message = [self._read(0x810 + i) for i in (0, 4, 8, 12)]
            if mine(message):
                return message
        raise ChipError('no answer')

    def ask_keys(self, order, body):
        head = struct.pack('<IQIQ32xQ', 2, time.monotonic_ns() // 1000, 0, 0, int(time.time()))
        whole = struct.pack('<I', 0x50) + hashlib.sha256(head + body).digest()[:16] + head + body
        self._memory[0:2 * ROOM] = bytes(2 * ROOM)
        self._memory[0:len(whole)] = whole
        self._count = self._count % 255 + 1
        got = self._talk([KEYS | order << 8 | self._count << 16, len(whole) << 16, 0],
                         lambda m: m[0] & 0xffffff == (KEYS | (order | 0x80) << 8 | self._count << 16))
        answer = self._memory[ROOM:ROOM + (got[1] >> 16)]
        self._memory[0:2 * ROOM] = bytes(2 * ROOM)
        if got[0] >> 24:
            raise ChipError(f'order {order:#x}', struct.unpack('b', bytes([got[0] >> 24]))[0])
        size, = struct.unpack_from('<I', answer)
        covered = 0x48 if struct.unpack_from('<I', answer, 20)[0] == 1 else 0x50
        if size not in (0x48, 0x50) or hashlib.sha256(answer[20:4 + covered] + answer[4 + size:]).digest()[:16] != answer[4:20]:
            raise ChipError(f'order {order:#x}: a damaged answer')
        return answer[4 + size:]

    def ask_credentials(self, order, body):
        whole = b'DRCS' + bytes([order, 0, 0, 1]) + body
        self._memory[2 * ROOM:4 * ROOM] = bytes(2 * ROOM)
        self._memory[2 * ROOM:2 * ROOM + len(whole)] = whole
        got = self._talk([CREDENTIALS | 1 << 8 | len(whole) << 16, 0, 0], lambda m: m[0] & 0xffff == (CREDENTIALS | 1 << 8))
        answer = self._memory[3 * ROOM:3 * ROOM + (got[0] >> 16)]
        self._memory[2 * ROOM:4 * ROOM] = bytes(2 * ROOM)
        if got[1]:
            raise ChipError(f'credentials {order:#x}', got[1])
        return answer


class Credential:
    """a proof in the chip; its name is as good as a password while it exists"""
    def __init__(self, chip, secret=None):
        self._chip = chip
        self.name = chip.ask_credentials(0x24, struct.pack('<I', WHO))[:16]
        try:
            if secret:
                chip.ask_credentials(0x28, self.name + struct.pack('<II', 5, len(secret)) + secret + bytes(4))
            else:
                self.allowed(True)
            chip.ask_credentials(0x13, self.name)
        except BaseException:
            self.close()
            raise

    def allowed(self, only_ask):
        answer = self._chip.ask_credentials(3, self.name + RULE + bytes([only_ask]) + bytes(8))
        return struct.unpack_from('<I', answer)[0] == 1

    def close(self):
        self._chip.ask_credentials(2, self.name)


class Account:
    """The account in the chip that the fingers belong to. The chip keeps nothing over a restart: what brings the account back
    lies in the store, for root only, and "bag" is written last, so without it there is none."""
    def __init__(self, chip, store):
        self._chip, self._store, self._proofs = chip, store, []
        self._handle = 0

    def _known(self):
        """does the chip hold an account, ours or that of macOS?"""
        try:
            answer = self._chip.ask_keys(0x51, struct.pack('<IQQiIiI', 0, SESSION, 0, -1, 0, -1, 0))
        except ChipError as e:
            if e.status == -3:
                return False
            raise
        return struct.unpack_from('<iI', answer) != (-3, 0)

    def possible(self):
        return self._store.has('bag') or not self._known()

    def make(self):
        if self._known():
            raise ChipError('there is an account already')
        account = uuid.uuid4()
        proof = Credential(self._chip, secrets.token_bytes(32))
        try:
            self._store.keep('account', str(account).encode())
            self._store.keep('secret', proof.name)      # the chip takes the name itself as the secret of the account
            answer = self._chip.ask_keys(1, struct.pack('<IQIi', 5, SESSION, 0x4100, -1) + blob(proof.name) + blob(b'')
                                         + blob(account.bytes) + blob(b'') + struct.pack('<QQ', 6, 0) + blob(b''))
            version, handle = struct.unpack_from('<Ii', answer)
            if version != 5 or handle <= 0:
                raise ChipError('no account')
            answer = self._chip.ask_keys(2, struct.pack('<IQi', 1, SESSION, handle) + blob(b''))
            form, size = struct.unpack_from('<II', answer)
            if form != 1 or not size or len(answer) != 8 + size + -size % 4:
                raise ChipError('no keys')
            self._store.keep('keys', answer[8:8 + size])
            self._store.keep('bag', self._name(handle))
        finally:
            proof.close()

    def _name(self, handle):
        return self._chip.ask_keys(6, struct.pack('<IQi', 0, SESSION, handle))[8:24]

    def _locked(self):
        answer = self._chip.ask_keys(0x19, struct.pack('<IQiII', 1, SESSION, ALIAS, 0, 0))
        at = answer.find(b'\x0c\x03sls\x02')
        return at < 0 or int.from_bytes(answer[at + 7:at + 7 + answer[at + 6]], 'big') != 0

    def load(self):
        saved = self._store.read('keys')
        status, handle = struct.unpack('<Ii', self._chip.ask_keys(3, struct.pack('<IQI', 0, SESSION, len(saved)) + saved + bytes(-len(saved) % 4)))
        if status or handle <= 0:
            raise ChipError('the keys do not load', status)
        self._handle = handle
        self._chip.ask_keys(0x0d, struct.pack('<IQIiI', 0, SESSION, handle, ALIAS, 0))
        if self._name(handle) != self._store.read('bag') or self._name(ALIAS) != self._store.read('bag'):
            raise ChipError('other keys')
        self._chip.ask_keys(0x23, struct.pack('<IQi', 0, SESSION, ALIAS))

    def unlock(self):
        """gives back the name of the proof that new fingers need"""
        secret = Credential(self._chip, self._store.read('secret'))
        self._proofs.append(secret)
        proof = Credential(self._chip)
        self._proofs.append(proof)
        answer = self._chip.ask_keys(0x21, struct.pack('<IQiI', 1, SESSION, self._handle, 16) + secret.name + struct.pack('<I', 16)
                                     + proof.name + struct.pack('<Q', 0x100))
        if struct.unpack_from('<I', answer)[0] != 1 or not proof.allowed(False):
            raise ChipError('the account stays closed')
        if self._locked():
            self._chip.ask_keys(0x18, struct.pack('<IQiIQI', 0, SESSION, ALIAS, 0, 0x100, 16) + secret.name)
        return proof.name

    def close(self):
        while self._proofs:
            self._proofs.pop().close()
        if self._handle:
            self._chip.ask_keys(5, struct.pack('<IQI', 0, SESSION, self._handle))
            self._handle = 0
