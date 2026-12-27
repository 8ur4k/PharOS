/* PharOS keys: Mac habits on a Linux keyboard.
 *
 * Command acts as Control for everything an app understands (copy, paste, new tab...) and as
 * Super for everything the desktop does (search, switch, quit, hide). Option moves by words and
 * types the third symbol of a key. The daemon takes the keyboards, translates, and types on a
 * virtual one. Nothing is stored, logged or sent anywhere. If it ends, the kernel gives the
 * keyboards back at once.
 *
 * The desktop writes what kind of window has the focus to FOCUS:
 * t = terminal, f = files, b = app with tabs, p = anything else,
 * k = Settings is waiting for a new shortcut: Command is Super, whatever comes with it,
 * r = the keyboard is lent to another computer (PharOS Connect): every key is itself.
 * To KEYS it writes which keys it listens to itself, as numbers: code * 16 + modifiers
 * (1 Control, 2 Option, 4 Shift, 8 Command). So a shortcut changed in Settings works at once.
 */
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <linux/input.h>
#include <linux/uinput.h>
#include <poll.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/inotify.h>
#include <sys/ioctl.h>
#include <time.h>
#include <unistd.h>

#define FOCUS "/run/pharos/focus"
#ifndef KEYS
#define KEYS "/run/pharos/keys"
#endif
#define NAME "PharOS keyboard"
#define MAXDEV 32
#define BIT(a, n) ((a)[(n) / 8] >> ((n) % 8) & 1)

enum { CTRL = 1, META = 2, ALT = 4, ALTGR = 8, SHIFT = 16 };
static const struct { int bit, code; } MODS[] = {
    {CTRL, KEY_LEFTCTRL}, {META, KEY_LEFTMETA}, {ALT, KEY_LEFTALT}, {ALTGR, KEY_RIGHTALT}, {SHIFT, KEY_LEFTSHIFT},
};

static struct { int fd; int grabbed; char path[300]; } dev[MAXDEV];
static int ndev, out = -1, emitted, switching;
static char focus = 'p';
static unsigned short sent[KEY_CNT];                /* physical key -> code it was sent as */
static int cmd, ctrl, alt, altgr, shift;            /* how many of each are held */
static unsigned short desk[KEY_CNT];                /* key -> modifiers it is a desktop shortcut with, one bit for each mixture */
static int told;                                    /* the desktop has said what it listens to */
static volatile sig_atomic_t stop;

static void put(int type, int code, int value) {
    struct input_event e = {0};
    e.type = type; e.code = code; e.value = value;
    if (write(out, &e, sizeof e) < 0 && errno != EAGAIN) stop = 1;
}
static void key(int code, int down) { put(EV_KEY, code, down); put(EV_SYN, SYN_REPORT, 0); }

static void want(int mods) {
    for (unsigned i = 0; i < sizeof MODS / sizeof *MODS; i++)
        if (emitted & MODS[i].bit && !(mods & MODS[i].bit)) key(MODS[i].code, 0);
    for (unsigned i = 0; i < sizeof MODS / sizeof *MODS; i++)
        if (mods & MODS[i].bit && !(emitted & MODS[i].bit)) key(MODS[i].code, 1);
    emitted = mods;
}

static int held(void) {
    return (ctrl || cmd ? CTRL : 0) | (alt ? ALT : 0) | (altgr ? ALTGR : 0) | (shift ? SHIFT : 0);
}

static int letter(int c) {
    return (c >= KEY_Q && c <= KEY_P) || (c >= KEY_A && c <= KEY_L) || (c >= KEY_Z && c <= KEY_M);
}
/* keys that type something: letters, digits, punctuation */
static int types(int c) {
    return letter(c) || (c >= KEY_1 && c <= KEY_EQUAL) || c == KEY_LEFTBRACE || c == KEY_RIGHTBRACE ||
        (c >= KEY_SEMICOLON && c <= KEY_GRAVE) || c == KEY_BACKSLASH || (c >= KEY_COMMA && c <= KEY_SLASH) || c == KEY_102ND;
}

/* does the desktop listen to this key? Until it has said so, the usual ones count */
static int desktop(int c, int mods) {
    const int mix = (mods & CTRL ? 1 : 0) | (mods & ALT ? 2 : 0) | (mods & SHIFT ? 4 : 0) | (mods & META ? 8 : 0);
    if (told) return desk[c] >> mix & 1;
    return mods & META && (c == KEY_SPACE || c == KEY_Q || c == KEY_H || c == KEY_W || (c == KEY_M && !(mods & ALT)) ||
        (c == KEY_ESC && mods & ALT) || (mods & CTRL && c == KEY_F) || (mods & SHIFT && c >= KEY_3 && c <= KEY_5));
}

/* what a key means with the modifiers held now; returns the code, sets the modifiers */
static int translate(int c, int *mods) {
    const int s = shift ? SHIFT : 0;
    *mods = held();
    if (cmd) {
        const int more = (ctrl ? CTRL : 0) | (alt || altgr ? ALT : 0) | s;
        if (focus == 'k') { *mods = META | more; return c; }
        if (switching || c == KEY_TAB) { switching = 1; *mods = META | s; return c; }
        if (c == KEY_GRAVE || c == KEY_102ND) { switching = 1; *mods = META | s; return KEY_GRAVE; }
        /* in an app with tabs, Command-W closes the tab */
        if (desktop(c, META | more) && !(c == KEY_W && !more && focus != 'p')) { *mods = META | more; return c; }
        if (ctrl || alt || altgr) { *mods = CTRL | more; return c; }
        switch (c) {
        case KEY_LEFT: *mods = s; return KEY_HOME;
        case KEY_RIGHT: *mods = s; return KEY_END;
        case KEY_UP: *mods = focus == 'f' ? ALT : CTRL | s; return focus == 'f' ? KEY_UP : KEY_HOME;
        case KEY_DOWN: *mods = focus == 'f' ? ALT : CTRL | s; return focus == 'f' ? KEY_DOWN : KEY_END;
        case KEY_LEFTBRACE: case KEY_RIGHTBRACE:
            if (focus == 'f' || focus == 'b') { *mods = ALT; return c == KEY_LEFTBRACE ? KEY_LEFT : KEY_RIGHT; }
            break;
        case KEY_BACKSPACE:
            if (focus == 'f') { *mods = 0; return KEY_DELETE; }
            if (focus == 't') { *mods = CTRL; return KEY_U; }
            want(SHIFT); key(KEY_HOME, 1); key(KEY_HOME, 0);
            *mods = 0;
            return KEY_BACKSPACE;
        }
        if (focus == 't' && letter(c)) *mods = CTRL | SHIFT;
        return c;
    }
    if (focus == 'k') { *mods = (*mods & ~ALTGR) | (altgr ? ALT : 0); return c; }
    if ((ctrl || alt || altgr) && desktop(c, (*mods & ~ALTGR) | (altgr ? ALT : 0))) { *mods = (*mods & ~ALTGR) | (altgr ? ALT : 0); return c; }
    if (ctrl && !alt && (c == KEY_LEFT || c == KEY_RIGHT || c == KEY_UP || c == KEY_DOWN)) {
        *mods = CTRL | META | s;
        return c;
    }
    if ((alt || altgr) && !ctrl) {
        if (c == KEY_LEFT || c == KEY_RIGHT || c == KEY_UP || c == KEY_DOWN || c == KEY_BACKSPACE || c == KEY_DELETE) {
            *mods = CTRL | s;
            return c;
        }
        if (types(c)) { *mods = ALTGR | s; return c; }
    }
    return c;
}

static int *modifier(int c) {
    switch (c) {
    case KEY_LEFTMETA: case KEY_RIGHTMETA: return &cmd;
    case KEY_LEFTCTRL: case KEY_RIGHTCTRL: return &ctrl;
    case KEY_LEFTALT: return &alt;
    case KEY_RIGHTALT: return &altgr;
    case KEY_LEFTSHIFT: case KEY_RIGHTSHIFT: return &shift;
    }
    return NULL;
}

static void press(int c, int down) {
    int *m = modifier(c), mods, code;
    if (c <= 0 || c >= KEY_CNT) return;
    if (m) {
        if (down == !!sent[c]) return;
        sent[c] = down ? c : 0;
        *m += down ? 1 : -1;
        if (focus == 'r') { key(c, down); return; }
        if (!cmd) switching = 0;
        want(switching ? META | (shift ? SHIFT : 0) : held());
        return;
    }
    if (down) {
        if (sent[c]) return;
        if (focus == 'r') code = c; else { code = translate(c, &mods); want(mods); }
        sent[c] = code;
        key(code, 1);
    } else if (sent[c]) {
        key(sent[c], 0);
        sent[c] = 0;
    }
}

static void release_all(void) {
    for (int c = 0; c < KEY_CNT; c++) {
        if (sent[c] && (!modifier(c) || focus == 'r')) key(sent[c], 0);
        sent[c] = 0;
    }
    cmd = ctrl = alt = altgr = shift = switching = 0;
    want(0);
}

static void drop(int i) {
    close(dev[i].fd);
    dev[i] = dev[--ndev];
    release_all();
}

static void add(const char *name) {
    unsigned char ev[EV_CNT / 8 + 1] = {0}, k[KEY_CNT / 8 + 1] = {0};
    char path[300], label[256] = "";
    int fd;
    if (strncmp(name, "event", 5) || ndev == MAXDEV) return;
    snprintf(path, sizeof path, "/dev/input/%s", name);
    for (int i = 0; i < ndev; i++) if (!strcmp(dev[i].path, path)) return;
    if ((fd = open(path, O_RDONLY | O_NONBLOCK | O_CLOEXEC)) < 0) return;
    ioctl(fd, EVIOCGNAME(sizeof label - 1), label);
    ioctl(fd, EVIOCGBIT(0, sizeof ev), ev);
    ioctl(fd, EVIOCGBIT(EV_KEY, sizeof k), k);
    if (!strcmp(label, NAME) || BIT(ev, EV_REL) || BIT(ev, EV_ABS) || !BIT(k, KEY_A) || !BIT(k, KEY_Z) || !BIT(k, KEY_SPACE)) {
        close(fd);
        return;
    }
    dev[ndev].fd = fd; dev[ndev].grabbed = 0; strcpy(dev[ndev].path, path);
    ndev++;
}

/* a keyboard is taken only while none of its keys is down, so nothing gets stuck */
static int grab(void) {
    int waiting = 0;
    for (int i = 0; i < ndev; i++) {
        unsigned char k[KEY_CNT / 8 + 1] = {0};
        struct input_event e;
        int busy = 0;
        if (dev[i].grabbed) continue;
        ioctl(dev[i].fd, EVIOCGKEY(sizeof k), k);
        for (unsigned n = 0; n < sizeof k; n++) busy |= k[n];
        if (busy) { waiting = 1; continue; }
        while (read(dev[i].fd, &e, sizeof e) > 0);
        if (!ioctl(dev[i].fd, EVIOCGRAB, 1)) dev[i].grabbed = 1; else waiting = 1;
    }
    return waiting;
}

/* lent or back: what is held comes up under its old name, Command and its like go down again under the new one */
static void turn(char to) {
    const int lent = to == 'r', change = lent != (focus == 'r');
    focus = to;
    if (!change) return;
    switching = 0;
    want(0);
    for (int c = 0; c < KEY_CNT; c++) {
        if (!sent[c]) continue;
        if (modifier(c)) { key(c, lent); continue; }
        key(sent[c], 0);
        sent[c] = 0;
    }
    if (!lent) want(held());
}

static void read_focus(void) {
    char c;
    int fd = open(FOCUS, O_RDONLY | O_CLOEXEC | O_NOFOLLOW);
    if (fd < 0) return;
    if (read(fd, &c, 1) == 1 && strchr("tfbpkr", c)) turn(c);
    close(fd);
}

static void read_keys(void) {
    static char text[16384];
    unsigned short fresh[KEY_CNT] = {0};
    size_t n = 0;
    ssize_t r;
    int number = 0, digits = 0, any = 0;
    const int fd = open(KEYS, O_RDONLY | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK);
    if (fd < 0) return;
    while (n < sizeof text && (r = read(fd, text + n, sizeof text - n)) > 0) n += r;
    close(fd);
    /* only a list that is closed by a dot is complete */
    for (size_t i = 0; i < n; i++) {
        if (text[i] >= '0' && text[i] <= '9' && digits < 5) { number = number * 10 + text[i] - '0'; digits++; continue; }
        if (digits && number / 16 > 0 && number / 16 < KEY_CNT) { fresh[number / 16] |= 1 << number % 16; any = 1; }
        number = digits = 0;
        if (text[i] == '.') { if (any) { memcpy(desk, fresh, sizeof desk); told = 1; } return; }
        if (text[i] != ' ') return;
    }
}

static int create(void) {
    struct uinput_setup u = {0};
    int fd = open("/dev/uinput", O_WRONLY | O_NONBLOCK | O_CLOEXEC);
    if (fd < 0) return -1;
    ioctl(fd, UI_SET_EVBIT, EV_KEY);
    for (int c = 1; c < 248; c++) ioctl(fd, UI_SET_KEYBIT, c);
    u.id.bustype = BUS_VIRTUAL; u.id.vendor = 0x5048; u.id.product = 0x4f53;
    strcpy(u.name, NAME);
    if (ioctl(fd, UI_DEV_SETUP, &u) || ioctl(fd, UI_DEV_CREATE)) { close(fd); return -1; }
    return fd;
}

static void quit(int s) { (void)s; stop = 1; }

int main(void) {
    struct dirent *d;
    DIR *dir;
    int note, waiting;
    signal(SIGTERM, quit); signal(SIGINT, quit);
    if ((out = create()) < 0) { perror("uinput"); return 1; }
    usleep(300000);
    note = inotify_init1(IN_NONBLOCK | IN_CLOEXEC);
    inotify_add_watch(note, "/dev/input", IN_CREATE | IN_ATTRIB);
    inotify_add_watch(note, FOCUS, IN_CLOSE_WRITE | IN_MODIFY);
    inotify_add_watch(note, KEYS, IN_CLOSE_WRITE);
    read_focus();
    read_keys();
    if ((dir = opendir("/dev/input"))) {
        while ((d = readdir(dir))) add(d->d_name);
        closedir(dir);
    }
    waiting = grab();
    while (!stop) {
        struct pollfd p[MAXDEV + 1];
        const int n = ndev;
        for (int i = 0; i < n; i++) { p[i].fd = dev[i].grabbed ? dev[i].fd : -1; p[i].events = POLLIN; p[i].revents = 0; }
        p[n].fd = note; p[n].events = POLLIN; p[n].revents = 0;
        if (poll(p, n + 1, waiting ? 100 : -1) < 0 && errno != EINTR) break;
        for (int i = n - 1; i >= 0; i--) {
            struct input_event e[64];
            ssize_t r;
            if (!p[i].revents) continue;
            while ((r = read(dev[i].fd, e, sizeof e)) > 0)
                for (size_t q = 0; q < r / sizeof *e; q++)
                    if (e[q].type == EV_KEY && e[q].value != 2) press(e[q].code, e[q].value);
            if (r < 0 && errno != EAGAIN) drop(i);
        }
        if (p[n].revents) {
            char buf[4096] __attribute__((aligned(8)));
            ssize_t r = read(note, buf, sizeof buf);
            for (char *b = buf; r > 0 && b < buf + r;) {
                struct inotify_event *v = (void *)b;
                if (v->len) add(v->name); else { read_focus(); read_keys(); }
                b += sizeof *v + v->len;
            }
            waiting = 1;
        }
        if (waiting) waiting = grab();
    }
    release_all();
    ioctl(out, UI_DEV_DESTROY);
    return 0;
}
