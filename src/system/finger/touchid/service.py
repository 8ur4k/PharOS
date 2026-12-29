"""Touch ID for the computer: speaks on the bus as net.reactivated.Fprint, as fprintd does for other readers, so whatever
asks for a finger (lock screen, password dialog, sudo, Settings) needs to know nothing of a T2. Two signals are
new: "Progress", after each touch how much of the finger the chip has, from 0 to 1, and "Known", the account and the name of
a finger that is refused because it is there already. Opening the account in the chip takes a second, so it stays open and
the service with it; without one the service ends after half a minute.
The chip compares the fingers; here only their names are known."""
import json
import os
import pwd
import signal
import subprocess
import sys
import threading

from gi.repository import Gio, GLib, GLibUnix

from chip import Account, Chip, ChipError
from reader import LINK, OURS, Reader, ReaderError

NAME = 'net.reactivated.Fprint'
MANAGER, DEVICE = '/net/reactivated/Fprint/Manager', '/net/reactivated/Fprint/Device/0'
FACES = Gio.DBusNodeInfo.new_for_xml(f"""<node>
<interface name="{NAME}.Manager">
 <method name="GetDevices"><arg type="ao" direction="out"/></method>
 <method name="GetDefaultDevice"><arg type="o" direction="out"/></method>
</interface>
<interface name="{NAME}.Device">
 <method name="ListEnrolledFingers"><arg type="s" direction="in"/><arg type="as" direction="out"/></method>
 <method name="DeleteEnrolledFingers"><arg type="s" direction="in"/></method>
 <method name="DeleteEnrolledFingers2"/>
 <method name="DeleteEnrolledFinger"><arg type="s" direction="in"/></method>
 <method name="Claim"><arg type="s" direction="in"/></method>
 <method name="Release"/>
 <method name="VerifyStart"><arg type="s" direction="in"/></method>
 <method name="VerifyStop"/>
 <method name="EnrollStart"><arg type="s" direction="in"/></method>
 <method name="EnrollStop"/>
 <signal name="VerifyFingerSelected"><arg type="s"/></signal>
 <signal name="VerifyFingerMatched"><arg type="s"/></signal>
 <signal name="VerifyStatus"><arg type="s"/><arg type="b"/></signal>
 <signal name="Progress"><arg type="d"/></signal>
 <signal name="Known"><arg type="s"/><arg type="s"/></signal>
 <signal name="EnrollStatus"><arg type="s"/><arg type="b"/></signal>
 <property name="name" type="s" access="read"/>
 <property name="num-enroll-stages" type="i" access="read"/>
 <property name="scan-type" type="s" access="read"/>
 <property name="finger-present" type="b" access="read"/>
 <property name="finger-needed" type="b" access="read"/>
</interface></node>""")
FINGERS = {f'{side}-{finger}' for side in ('left', 'right')
           for finger in ('thumb', 'index-finger', 'middle-finger', 'ring-finger', 'little-finger')}
STAGES = 20     # the chip tells how far it is; for programs that count touches it is cut into so many
UNCLEAR = {74: 'remove-and-retry', 86: 'finger-not-centered', **dict.fromkeys((78, 85, 87, 88, 93, 98), 'retry-scan')}
VERIFY, ENROLL, OTHERS = (f'net.reactivated.fprint.device.{what}' for what in ('verify', 'enroll', 'setusername'))

NEEDS = {'Claim': (VERIFY, ENROLL), 'ListEnrolledFingers': (VERIFY,), 'VerifyStart': (VERIFY,), 'EnrollStart': (ENROLL,),
         'DeleteEnrolledFinger': (ENROLL,), 'DeleteEnrolledFingers': (ENROLL,), 'DeleteEnrolledFingers2': (ENROLL,)}


class Refused(Exception):
    def __init__(self, name, why=''):
        super().__init__(why or name)
        self.name = f'{NAME}.Error.{name}'


class Store:
    """a folder only root can read; what is written is whole or not there"""
    def __init__(self, folder):
        self._folder = folder
        os.makedirs(folder, 0o700, exist_ok=True)

    def has(self, name):
        return os.path.exists(f'{self._folder}/{name}')

    def read(self, name):
        with open(f'{self._folder}/{name}', 'rb') as f:
            return f.read()

    def keep(self, name, data):
        path = f'{self._folder}/{name}'
        fd = os.open(f'{path}.new', os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with open(fd, 'wb') as f:
            f.write(data)
            f.flush()
            os.fsync(fd)
        os.rename(f'{path}.new', path)
        fd = os.open(self._folder, os.O_RDONLY)
        os.fsync(fd)
        os.close(fd)


class Session:
    """the chip and the reader, ready to look at a finger"""
    def __init__(self, store, names):
        self._store = store
        self.reader = None
        self.account = Account(Chip(), store)
        if not store.has('bag'):
            self.account.make()
        try:
            self.account.load()
            for words in (['link', 'set', LINK, 'up'], ['-6', 'addr', 'replace', OURS, 'dev', LINK, 'nodad']):
                subprocess.run(['ip', *words], check=True)
            # the reader has to know the account before its keys are opened
            anew = not store.has('fingers-all')
            self.reader = Reader(anew)
            if not anew:
                self.reader.restore(store)
            self.proof = self.account.unlock()
            self.reader.prepare(anew)
            # what nobody has a name for opens nothing and only takes room
            nameless = [f for f in self.reader.fingers() if f not in names]
            for finger in nameless:
                self.reader.remove(finger)
            if nameless:
                self.save()
        except BaseException:
            self.close()
            raise

    def save(self):
        """only a line that begins after the change gives the new store"""
        self.reader.close()
        self.reader = Reader(False)
        self.reader.save(self._store)

    def close(self):
        if self.reader:
            self.reader.close()
        self.account.close()


class Service:
    def __init__(self, store):
        self._store = store
        self._names = json.loads(store.read('names')) if store.has('names') else {}     # {account: {finger: hex}}
        self._bus = Gio.bus_get_sync(Gio.BusType.SYSTEM)
        self._lock = threading.RLock()      # one call after the other
        self._holder = self._user = self._watch = self._session = self._work = None
        self._kind = ''     # what the reader is doing: Verify or Enroll
        self._stop = threading.Event()
        self._slept = False
        self._end = 0
        self._loop = GLib.MainLoop()
        for path, face in ((MANAGER, FACES.interfaces[0]), (DEVICE, FACES.interfaces[1])):
            self._bus.register_object(path, face, self._called, self._property, None)
        self._bus.signal_subscribe('org.freedesktop.login1', 'org.freedesktop.login1.Manager', 'PrepareForSleep',
                                   '/org/freedesktop/login1', None, Gio.DBusSignalFlags.NONE, self._sleeps)
        Gio.bus_own_name_on_connection(self._bus, NAME, Gio.BusNameOwnerFlags.NONE, None, lambda *_: self._loop.quit())
        GLibUnix.signal_add(GLib.PRIORITY_DEFAULT, signal.SIGTERM, self._loop.quit)
        self._rest()
        self._prepare()

    def run(self):
        self._loop.run()
        with self._lock:
            self._halt()
            self._close()

    # ---- the bus
    def _property(self, _bus, _sender, _path, _face, name):
        return {'name': GLib.Variant('s', 'Touch ID'), 'num-enroll-stages': GLib.Variant('i', STAGES),
                'scan-type': GLib.Variant('s', 'press')}.get(name, GLib.Variant('b', False))

    def _called(self, _bus, sender, _path, _face, method, args, call):
        threading.Thread(target=self._answer, args=(sender, method, args.unpack(), call), daemon=True).start()

    def _answer(self, sender, method, args, call):
        try:
            # outside the lock: the question for the password may itself ask us for a finger
            if method in ('Claim', 'ListEnrolledFingers', 'DeleteEnrolledFingers'):
                args = [self._account(sender, *args)]
            if method in NEEDS:
                self._allowed(sender, *NEEDS[method])
            with self._lock:
                self._rest(False)
                try:
                    said = getattr(self, f'_{method}')(sender, *args)
                finally:
                    if not self._holder:
                        self._rest()
                call.return_value(said)
                if method == 'VerifyStart':     # PAM throws away what comes before the answer, and then nobody is asked for a finger
                    self._look_out(*args)
        except Refused as e:
            call.return_dbus_error(e.name, str(e))
        except (ChipError, ReaderError, OSError, subprocess.CalledProcessError, GLib.Error) as e:
            print(f'{method}: {e}', file=sys.stderr, flush=True)
            call.return_dbus_error(f'{NAME}.Error.Internal', 'The reader does not answer')

    def _say(self, name, form, *what):
        self._bus.emit_signal(None, DEVICE, f'{NAME}.Device', name, GLib.Variant(form, what))

    def _rest(self, begin=True):
        """ends the program once nobody has needed it for a while and no account is open"""
        if self._end:
            GLib.source_remove(self._end)
        self._end = GLib.timeout_add_seconds(30, self._loop.quit) if begin and not self._session else 0

    def _sleeps(self, _bus, _sender, _path, _face, _name, args):
        if args.unpack()[0]:
            self._slept = True
        else:
            self._prepare()

    def _prepare(self):
        """opens the account before somebody asks for a finger, so that no touch has to wait for it"""
        def work():
            with self._lock:
                if self._holder or not self._names or (self._session and not self._slept):
                    return
                self._rest(False)
                try:
                    self._open()
                except (ChipError, ReaderError, OSError, subprocess.CalledProcessError) as e:
                    print(f'preparing: {e}', file=sys.stderr, flush=True)
                self._rest()
        threading.Thread(target=work, daemon=True).start()

    def _allowed(self, sender, *actions):
        for action in actions:
            (yes, _ask, _details), = self._bus.call_sync(
                'org.freedesktop.PolicyKit1', '/org/freedesktop/PolicyKit1/Authority', 'org.freedesktop.PolicyKit1.Authority',
                'CheckAuthorization', GLib.Variant('((sa{sv})sa{ss}us)', (('system-bus-name', {'name': GLib.Variant('s', sender)}), action, {}, 1, '')),
                GLib.VariantType('((bba{ss}))'), Gio.DBusCallFlags.NONE, GLib.MAXINT32, None).unpack()
            if yes:
                return
        raise Refused('PermissionDenied', 'Not allowed')

    def _account(self, sender, name):
        uid, = self._bus.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'GetConnectionUnixUser',
                                   GLib.Variant('(s)', (sender,)), GLib.VariantType('(u)'), Gio.DBusCallFlags.NONE, -1, None).unpack()
        own = pwd.getpwuid(uid).pw_name
        if name and name != own:
            self._allowed(sender, OTHERS)
        return name or own

    # ---- the manager
    def _usable(self):
        """is there Touch ID, and is the account in the chip ours, or can it be? (that of a macOS beside us is not touched)"""
        return self._store.has('bag') or Account(Chip(), self._store).possible()

    def _GetDevices(self, _sender):
        return GLib.Variant('(ao)', ([DEVICE] if self._usable() else [],))

    def _GetDefaultDevice(self, _sender):
        if not self._usable():
            raise Refused('NoSuchDevice', 'No devices available')
        return GLib.Variant('(o)', (DEVICE,))

    # ---- the reader
    def _had(self, user):
        had = self._names.get(user)
        if not had:
            raise Refused('NoEnrolledPrints', 'No fingerprints')
        return had

    def _ListEnrolledFingers(self, _sender, user):
        return GLib.Variant('(as)', (list(self._had(user)),))

    def _Claim(self, sender, user):
        if self._holder:
            raise Refused('AlreadyInUse', 'The reader is in use')
        if user in self._names:
            self._open()
        self._holder, self._user = sender, user
        self._watch = Gio.bus_watch_name_on_connection(self._bus, sender, Gio.BusNameWatcherFlags.NONE, None, self._left)

    def _left(self, _bus, sender):
        def release():
            with self._lock:
                if self._holder == sender:
                    self._Release(sender)
                    self._rest()
        threading.Thread(target=release, daemon=True).start()

    def _held(self, sender):
        if self._holder != sender:
            raise Refused('ClaimDevice', 'The reader was not claimed')

    def _Release(self, sender):
        self._held(sender)
        self._halt()
        Gio.bus_unwatch_name(self._watch)
        self._holder = self._user = self._watch = None
        self._prepare()     # adding and removing close it

    def _open(self):
        """the chip forgets the conversation while the computer sleeps"""
        if self._slept:
            self._close()
        self._slept = False
        if not self._session:
            self._session = Session(self._store, {bytes.fromhex(f) for had in self._names.values() for f in had.values()})
        return self._session

    def _close(self):
        session, self._session = self._session, None
        if session:
            try:
                session.close()
            except (ChipError, OSError) as e:
                print(f'closing: {e}', file=sys.stderr, flush=True)

    def _idle(self):
        if self._work:
            raise Refused('AlreadyInUse', 'The reader is at work')

    def _start(self, kind, work, *args):
        self._stop.clear()
        self._kind = kind
        self._work = threading.Thread(target=self._do, args=(work, *args), daemon=True)
        self._work.start()

    def _halt(self):
        if self._work:
            self._stop.set()
            self._work.join()
            self._work = None

    def _end_of(self, sender, kind):
        self._held(sender)
        if not self._work or self._kind != kind:
            raise Refused('NoActionInProgress', 'Nothing to stop')
        self._halt()

    def _do(self, work, *args):
        """Gives the last word on it. When the line breaks, as it does in sleep, looking for a finger begins again."""
        said = 'disconnected'
        for _ in range(4 if self._kind == 'Verify' else 1):
            try:
                said = work(self._open(), *args)
                break
            except (ChipError, ReaderError, OSError, subprocess.CalledProcessError) as e:
                print(f'{self._kind}: {e}', file=sys.stderr, flush=True)
                self._close()
                if self._stop.wait(2):
                    return
        if said:
            self._told(said, True)

    def _told(self, what, over=False):
        self._say(f'{self._kind}Status', '(sb)', f'{self._kind.lower()}-{what}', over)

    # ---- looking for a finger
    def _wanted(self, finger):
        had = self._had(self._user)
        if finger in had:
            had = {finger: had[finger]}
        elif finger != 'any':
            raise Refused('NoEnrolledPrints', 'This finger is not known')
        return {bytes.fromhex(f): name for name, f in had.items()}

    def _VerifyStart(self, sender, finger):
        self._held(sender)
        self._idle()
        self._wanted(finger)

    def _look_out(self, finger):
        self._say('VerifyFingerSelected', '(s)', finger)
        self._start('Verify', self._verify, self._wanted(finger))

    def _VerifyStop(self, sender):
        self._end_of(sender, 'Verify')

    def _verify(self, session, had):
        finger = self._look(session, had)
        if finger is None:
            return None
        session.reader.save_tries(self._store)
        if not finger:
            return 'no-match'
        self._say('VerifyFingerMatched', '(s)', had[finger])
        return 'match'

    def _look(self, session, had):
        """the finger that lies there: one of these, b'' for another one, None when it was stopped"""
        session.reader.look_for(list(had))
        try:
            while not self._stop.is_set():
                if self._slept:
                    raise ReaderError('it slept')
                finger = session.reader.found()
                if finger is not None:
                    return finger if finger in had else b''
                if session.reader.unclear:
                    self._told('retry-scan')
        finally:
            session.reader.looked()
        return None

    # ---- adding and removing
    def _EnrollStart(self, sender, finger):
        self._held(sender)
        if finger not in FINGERS:
            raise Refused('InvalidFingername', 'No such finger')
        if finger in self._names.get(self._user, {}):
            raise Refused('FingerAlreadyEnrolled', 'This finger is there already')
        self._idle()
        self._close()       # a proof of now, not of this morning
        self._open()
        self._start('Enroll', self._enroll, finger)

    def _EnrollStop(self, sender):
        self._end_of(sender, 'Enroll')

    def _enroll(self, session, finger):
        reader = session.reader
        if not reader.free():
            return 'data-full'
        before, self._part = set(reader.fingers()), 0
        if before:      # the first touch: is it a finger that is known already?
            known = self._look(session, dict.fromkeys(before))
            if known is None:
                return None
            if known:
                self._say('Known', '(ss)', *next((user, name) for user, had in self._names.items() for name, f in had.items() if f == known.hex()))
                return 'duplicate'
            self._came(0)
        reader.add(session.proof)
        done = False
        try:
            while not done:
                if self._stop.is_set():
                    return None
                event = reader.event()
                if not event:
                    continue
                kind, body = event
                if kind == 0x8003:
                    done = True
                elif kind == 0x8001:
                    code = int.from_bytes(body[:4], 'little')
                    if code in (66, 67, 68):
                        return 'failed'
                    if code == 70 or 100 <= code <= 355:
                        reader.go_on()
                    if code in UNCLEAR:
                        self._told(UNCLEAR[code])
                    elif 100 <= code <= 355:
                        self._came((code - 100) / 255)
        finally:
            if not done:
                reader.stop()
        session.save()
        new = set(session.reader.fingers()) - before
        if len(new) != 1:
            raise ReaderError('it did not keep the finger')
        self._names.setdefault(self._user, {})[finger] = new.pop().hex()
        self._keep_names()
        self._close()       # the next one begins from the start
        return 'completed'

    def _came(self, part):
        """Good touches near the end no longer change what the chip tells; each one moves on a little here."""
        before, self._part = self._part, min(max(part, self._part + .01), .99)
        self._say('Progress', '(d)', self._part)
        for _ in range(int(before * STAGES), int(self._part * STAGES)):
            self._told('stage-passed')

    def _keep_names(self):
        self._store.keep('names', json.dumps(self._names).encode())

    def _remove(self, user, fingers):
        """The names go first: from then on the finger opens nothing, whatever happens to the rest."""
        had = self._had(user)
        gone = [bytes.fromhex(had.pop(f)) for f in fingers]
        if not had:
            del self._names[user]
        self._keep_names()
        session = self._open()
        there_still = session.reader.fingers()
        for finger in gone:
            if finger in there_still:
                session.reader.remove(finger)
        session.save()
        self._close()

    def _DeleteEnrolledFinger(self, sender, finger):
        self._held(sender)
        if finger not in FINGERS:
            raise Refused('InvalidFingername', 'No such finger')
        self._idle()
        if finger not in self._had(self._user):
            raise Refused('NoEnrolledPrints', 'This finger is not known')
        self._remove(self._user, [finger])

    def _DeleteEnrolledFingers2(self, sender):
        self._held(sender)
        self._idle()
        self._remove(self._user, list(self._had(self._user)))

    def _DeleteEnrolledFingers(self, _sender, user):
        if self._holder:
            raise Refused('AlreadyInUse', 'The reader is in use')
        self._remove(user, list(self._had(user)))


if __name__ == '__main__':
    Service(Store('/var/lib/pharos-finger')).run()
