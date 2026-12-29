"""Touch ID behind a T2. bridgeOS speaks about it over the network inside the computer: RemoteXPC tells the port of
BiometricKit, and there one line of messages runs both ways, property lists with orders inside."""
import json
import plistlib
import select
import socket
import struct
import time
import uuid

LINK, OURS, THEIRS, PORT = 't2_ncm', 'fe80::aede:48ff:fe00:1122/64', 'fe80::aede:48ff:fe33:4455', 59602
MAGIC, OBJECT = 0x29b00b92, 0x42133742
WHO, ALL = 501, 0xffffffff


class ReaderError(Exception):
    pass


# ---- RemoteXPC, only as much as it takes to ask for a port
def put(value):
    if isinstance(value, dict):
        body = struct.pack('<I', len(value))
        for key, inner in value.items():
            name = key.encode() + b'\0'
            body += name + bytes(-len(name) % 4) + put(inner)
        return struct.pack('<II', 0xf000, len(body)) + body
    if isinstance(value, bool):
        return struct.pack('<II', 0x2000, value)
    if isinstance(value, int):
        return struct.pack('<IQ', 0x4000, value)
    if isinstance(value, uuid.UUID):
        return struct.pack('<I', 0xa000) + value.bytes
    text = value.encode() + b'\0'
    return struct.pack('<II', 0x9000, len(text)) + text + bytes(-len(text) % 4)


def get(b, at):
    kind, = struct.unpack_from('<I', b, at)
    at += 4
    if kind in (0xf000, 0xe000):        # dictionary, list
        size, count = struct.unpack_from('<II', b, at)
        end, at = at + 4 + size, at + 8
        out = {} if kind == 0xf000 else []
        for _ in range(count):
            if kind == 0xf000:
                stop = b.index(0, at)
                key, at = b[at:stop].decode(), stop + 1 + (-(stop + 1 - at) % 4)
                out[key], at = get(b, at)
            else:
                value, at = get(b, at)
                out.append(value)
        return out, end
    if kind in (0x9000, 0x8000):        # text, bytes
        size, = struct.unpack_from('<I', b, at)
        raw = b[at + 4:at + 4 + size]
        return raw[:-1].decode() if kind == 0x9000 else raw, at + 4 + size + (-size % 4)
    sizes = {0x1000: 0, 0x2000: 4, 0x3000: 8, 0x4000: 8, 0x5000: 8, 0x7000: 8, 0xa000: 16}
    if kind not in sizes:
        raise ReaderError('an answer of another kind')
    return None, at + sizes[kind]


def wrap(value, flags, number=0):
    body = b'' if value is None else struct.pack('<II', OBJECT, 5) + put(value)
    return struct.pack('<IIQQ', MAGIC, flags, len(body), number) + body


class Reader:
    def __init__(self, anew):
        """anew: nothing is saved, so the chip begins with an empty store. It has to hear that before anything else, and it
        would hide the fingers it knows."""
        self.events, self.unclear = [], False
        self._socket = self._reach(PORT)
        port = self._find()
        self._socket.close()
        self._socket = self._reach(port)
        said = json.loads(self._take().rstrip(b'\0'))
        self._frame(1, json.dumps({'MaxSupportedProtocolVersion': 1, 'OSBuild': 'Linux', 'ProcessName': 'pharos',
                                   'BridgeXPCVersion': said['BridgeXPCVersion']}).encode())
        if self._ask([0])[0]:
            raise ReaderError('it does not want to talk')
        try:
            self.order(1, room=4)
        except ReaderError:     # it always refuses this, but has to be asked
            pass
        if anew:
            for who in (ALL, WHO):
                self.order(0x31, struct.pack('<I', who))
        if self._ask([10, 2])[0]:
            raise ReaderError('it does not want to talk')

    def _reach(self, port):
        s = socket.socket(socket.AF_INET6, socket.SOCK_STREAM)
        s.settimeout(15)
        s.connect((THEIRS, port, 0, socket.if_nametoindex(LINK)))
        return s

    def _exactly(self, n):
        b = b''
        while len(b) < n:
            more = self._socket.recv(n - len(b))
            if not more:
                raise ReaderError('it hung up')
            b += more
        return b

    def _find(self):
        def send(kind, flags, stream, body=b''):        # HTTP/2
            self._socket.sendall(struct.pack('>I', len(body))[1:] + bytes([kind, flags]) + struct.pack('>I', stream) + body)

        self._socket.sendall(b'PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n')
        send(4, 0, 0, struct.pack('>HIHI', 3, 100, 4, 1 << 20))
        send(8, 0, 0, struct.pack('>I', (1 << 20) - 65535))
        send(1, 4, 1)
        send(0, 0, 1, wrap({}, 1))
        send(1, 4, 3)
        send(0, 0, 1, wrap(None, 0x201))
        send(0, 0, 3, wrap(None, 0x400001))
        hello = {'MessageType': 'Handshake', 'MessagingProtocolVersion': 7, 'UUID': uuid.uuid4(), 'Services': {},
                 'Properties': {'RemoteXPCVersionFlags': 0x0100000000000006, 'SensitivePropertiesVisible': False}}
        greeted, waiting = False, b''
        while True:
            head = self._exactly(9)
            kind, flags, stream = head[3], head[4], struct.unpack('>I', head[5:])[0] & 0x7fffffff
            body = self._exactly(int.from_bytes(head[:3], 'big'))
            if kind == 7:
                raise ReaderError('it hung up')
            if kind == 4 and not flags & 1:
                send(4, 1, 0)
                if not greeted:
                    greeted = True
                    send(0, 0, 1, wrap(hello, 0x101, 1))
            if kind or stream != 1:
                continue
            waiting += body
            while len(waiting) >= 24:
                magic, _flags, size, _number = struct.unpack_from('<IIQQ', waiting)
                if magic != MAGIC:
                    raise ReaderError('an answer of another kind')
                if len(waiting) < 24 + size:
                    break
                whole, waiting = waiting[24:24 + size], waiting[24 + size:]
                said = get(whole, 8)[0] if size else None
                if said and 'Services' in said:
                    send(7, 0, 0, struct.pack('>II', 0, 0))
                    try:
                        return int(said['Services']['com.apple.eos.BiometricKit']['Port'])
                    except KeyError:
                        raise ReaderError('it has no Touch ID') from None

    # ---- the line itself
    def _frame(self, kind, body):
        self._socket.sendall(struct.pack('<HHIQ', 0xb892, 1, kind, len(body)) + body)

    def _take(self):
        magic, version, _kind, size = struct.unpack('<HHIQ', self._exactly(16))
        if (magic, version) != (0xb892, 1) or size > 1 << 24:
            raise ReaderError('an answer of another kind')
        return self._exactly(size)

    def _send(self, number, answers, body):
        self._frame(2, plistlib.dumps([1, answers, number, body], fmt=plistlib.FMT_BINARY))

    def hear(self):
        """One message. What happens at the reader is confirmed and kept in "events" as (kind, content)."""
        _one, answers, number, body = plistlib.loads(self._take())
        if answers:
            return number, body
        self._send(number, True, [0])
        if isinstance(body, list) and len(body) > 2 and isinstance(body[2], bytes) and len(body[2]) >= 24:
            self.events.append((struct.unpack_from('<I', body[2], 8)[0] & 0xffff, body[2][24:]))
        return None, None

    def _ask(self, body):
        number = str(uuid.uuid4()).upper()
        self._send(number, False, body)
        while True:
            got, answer = self.hear()
            if got == number:
                return answer

    def event(self):
        """what happened at the reader, or None if nothing did for a moment"""
        while not self.events:
            if not select.select([self._socket], [], [], .2)[0]:
                return None
            self.hear()
        return self.events.pop(0)

    def tell(self, body):
        self._send(str(uuid.uuid4()).upper(), False, body)

    def order(self, command, data=b'', room=0, value=0, version=1):
        answer = self._ask([3, 0, struct.pack('<HHHH', 0x4d42, command, version, value) + data, room])
        if answer[0]:
            raise ReaderError(f'order {command:#x}: status {answer[0] & 0xffffffff:#x}')
        return answer[1] if len(answer) > 1 and isinstance(answer[1], bytes) else b''

    def close(self):
        self._socket.close()

    # ---- the fingers it knows, each 20 bytes: whose, and a name of its own
    def fingers(self):
        answer = self.order(0x42, struct.pack('<I', WHO), 1280)
        return [answer[i:i + 20] for i in range(0, len(answer), 20)]

    def free(self):
        return int.from_bytes(self.order(0x41, struct.pack('<I', WHO), 4), 'little')

    def restore(self, store):
        if self.fingers():      # still there, the T2 was not switched off
            return
        self.order(0x40, store.read('fingers-all'))
        self.order(0x40, store.read('fingers'))
        self.order(0x4b, store.read('tries'))

    def save(self, store):
        """the store of the reader, which only this very chip can read"""
        for who, name in ((WHO, 'fingers'), (ALL, 'fingers-all')):
            which = struct.pack('<II16x', who, 0)
            size, = struct.unpack('<I', self.order(0x3d, which, 4, version=2))
            piece = self.order(0x3e, which, size, version=2)
            if not size or len(piece) != size:
                raise ReaderError('it does not give its store')
            store.keep(name, piece)
            self.order(0x3f, which, version=2)
        self.save_tries(store)

    def save_tries(self, store):
        store.keep('tries', self.order(0x4a, room=4096))

    def prepare(self, anew):
        self.order(2, value=2)
        self.order(0x35, room=12)
        if not self.order(0x28, room=23)[22]:       # it has not measured itself yet
            self.order(0x20, self._ask([11])[0], value=3)
        self.stop()
        if anew:
            self.order(0x31, struct.pack('<I', WHO))
        until = time.monotonic() + 5
        while not self._ready():
            if time.monotonic() > until:
                raise ReaderError('it does not get ready')
            time.sleep(.2)

    def _ready(self):
        store = dict(struct.iter_unpack('<II', self.order(0x3c, room=4096)))
        whole, own = self.order(0x43, room=28), self.order(0x2e, struct.pack('<I', WHO), 32)
        return store.get(WHO, 0) & 3 == 3 and whole[12:] == struct.pack('<4i', 1, 1, 1, 1) and own[:12] == struct.pack('<3i', 1, 1, 1)

    # ---- work at the reader
    def stop(self):
        self.order(0x0c)

    def add(self, proof):
        self.order(3, struct.pack('<IIII', 0, WHO, 0, 16) + proof + bytes(36), version=2)

    def go_on(self):
        self.order(0x0e)

    def look_for(self, fingers):
        self.events.clear()
        self.tell([12, True])
        self.order(4, struct.pack('<II', 0x4001, WHO) + bytes(60) + struct.pack('<I', len(fingers)) + b''.join(fingers))

    def found(self):
        """the finger that lies there, b'' if the chip does not know it, None if nothing came; "unclear": it could not tell"""
        kind, body = self.event() or (0, b'')
        self.unclear = False
        if kind != 0x8002 or len(body) < 40:
            return None
        who, = struct.unpack_from('<i', body, 16)
        flags, = struct.unpack_from('<I', body, 36)
        if who == -1:
            self.unclear = flags & 15 == 1
            return None if self.unclear else b''
        return b'' if flags & 0x200 else body[16:36]

    def looked(self):
        self.stop()
        self.tell([12, False])

    def remove(self, finger):
        self.order(0x0d, finger)
