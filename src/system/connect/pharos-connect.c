/* PharOS Connect: one mouse, one keyboard and one clipboard for computers that stand side by side.
 *
 * The other side is another PharOS or the module PharOS Connect of Lighthouse on a Mac; both speak the same words.
 * This service finds them in the local network, keeps the encrypted line to those that were accepted once, and moves
 * the pointer and types here when the mouse and the keyboard of the other one come over; that also works on the login
 * and lock screens. What happens the other way round, the edge of the screen, the clipboard and the files belong to the
 * desktop (connect.js); it and Settings speak with this service through /run/pharos-connect.sock.
 *
 * In the network, port 47815:
 *   UDP   "PHAROS-CONNECT 1 ask|here <id> <kind> <name>": who is there. The id is the public key.
 *   TCP   Noise_XX_25519_ChaChaPoly_SHA256, then messages: one byte that tells what it is (enum below), and the rest.
 *         Of two computers that know each other the one with the smaller id calls first. Files and the clipboard take a line
 *         of their own, so that the mouse never waits for them.
 *
 * "pharos-connect give|take ..." is run by the desktop as the user: it reads or writes the files. So is "share", which
 * lets apps use the loudspeakers and microphones of linked computers (share.c); it gets its keys from here.
 */
#define _GNU_SOURCE
#include <arpa/inet.h>
#include <dirent.h>
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <glob.h>
#include <ifaddrs.h>
#include <limits.h>
#include <linux/netlink.h>
#include <linux/rtnetlink.h>
#include <linux/uinput.h>
#include <net/if.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <poll.h>
#include <signal.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/random.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <time.h>
#include <unistd.h>

#include "connect.h"

#define SOCKET "/run/pharos-connect.sock"
#define ON "/run/pharos-connect/on"
#define LEFT_BEHIND "/run/pharos-connect/left"
#define HOME "/var/lib/pharos-connect"
#define PORT 47815
#define PROLOGUE "pharos-connect-1"
#define FULL 262144             /* as much waits for the network before a file has to wait */
#define COUNT(a) (sizeof(a) / sizeof *(a))

enum {                          /* the messages; text unless something else stands there */
    HELLO = 1,                  /* kind width height session name: the first word of both */
    ASK, COMMIT, NONCE, REVEAL, YES, NO,                /* the first time; see "getting to know each other" */
    BULK,                       /* token: this line carries files */
    ENTER = 16,                 /* side place: the pointer comes in at this side; from now on the sender's mouse is ours */
    MOVE, BUTTON, SCROLL, KEY,  /* binary: x y in 1/16 | number down | x y in 1/120 of a notch | code of evdev, down */
    LEAVE,                      /* place: the pointer has gone back over the edge it came from */
    BACK,                       /* the sender takes its mouse back */
    PUSH = 32,                  /* side place strength(0-1000): somebody pushes against the edge to us */
    LINK, UNLINK,               /* session side | nothing */
    PLACE,                      /* side offset: where we stand, seen from the receiver and in its pixels, as every place */
    DATA,                       /* token what bytes count name: files are on their way */
    DROP,                       /* token: the files that came along with the pointer are let go here */
    FORGET,                     /* the sender does not know the receiver any more */
    SIZE,                       /* metre turns: pixels of the sender's screen in a metre, 0: unknown, or real sizes do not count
                                 * between the two; how often that was switched, odd: they do not. The larger number is the
                                 * newer wish and goes for both. Follows HELLO */
    PICTURE,                    /* token png(base64): what the files look like that DATA tells of next */
    MARK,                       /* side place place place: somebody arranges the screens, and here our lines 1 to 3 go on */
    PING = 47,
    SHARE,                      /* port salt gives: where its program for sound listens (0: nobody is logged in there), what its
                                 * keys are made with, and which of its devices others may use (connect.h) */
};
enum { LEFT, RIGHT, TOP, BOTTOM };
static const char *const SIDE[] = {"left", "right", "top", "bottom"};
static int side_of(const char *s) { for (int i = 0; i < 4; i++) if (!strcmp(s, SIDE[i])) return i; return -1; }

void die(const char *why) { fprintf(stderr, "%s: %s\n", why, strerror(errno)); exit(1); }
void *need(void *p) { if (!p) die("memory"); return p; }
u64 now(void) { struct timespec t; clock_gettime(CLOCK_BOOTTIME, &t); return t.tv_sec * 1000ull + t.tv_nsec / 1000000; }
void hex(char *to, const u8 *from, size_t n) { for (size_t i = 0; i < n; i++) sprintf(to + 2 * i, "%02x", from[i]); }
int unhex(u8 *to, const char *from, size_t n) {
    if (strlen(from) != 2 * n || strspn(from, "0123456789abcdef") != 2 * n) return 0;
    for (size_t i = 0; i < n; i++) sscanf(from + 2 * i, "%2hhx", to + i);
    return 1;
}
void chance(void *to, size_t n) { if (getrandom(to, n, 0) != (ssize_t)n) die("random"); }
/* a name from outside: one line, no more than fits, whole letters */
static void tidy(char *to, size_t size, const char *from) {
    size_t n = 0;
    while (*from == ' ') from++;
    for (; *from && n + 1 < size; from++) if ((u8)*from >= 32 && *from != 127) to[n++] = *from;
    if (*from) while (n && ((u8)to[n - 1] & 0xc0) == 0x80) n--;
    if (*from && n && (u8)to[n - 1] >= 0xc0) n--;
    to[n] = 0;
}

typedef struct { u8 *p; size_t n, size; } Buf;
static void put(Buf *b, const void *data, size_t n) {
    if (b->n + n > b->size) { b->size = (b->n + n) * 2; b->p = need(realloc(b->p, b->size)); }
    if (n) memcpy(b->p + b->n, data, n);
    b->n += n;
}
static void cut(Buf *b, size_t n) { memmove(b->p, b->p + n, b->n -= n); }
static void wipe(Buf *b) { free(b->p); *b = (Buf){0}; }

/* ---- encryption: the primitives come from OpenSSL, which every PharOS has */
static struct {
    void *(*raw_private)(int, void *, const u8 *, size_t), *(*raw_public)(int, void *, const u8 *, size_t);
    int (*get_public)(void *, u8 *, size_t *); void (*free_key)(void *);
    void *(*context)(void *, void *); void (*free_context)(void *);
    int (*derive_init)(void *), (*set_peer)(void *, void *), (*derive)(void *, u8 *, size_t *);
    void *(*cipher_new)(void); void (*cipher_free)(void *); const void *(*chacha)(void);
    int (*init)(void *, const void *, void *, const u8 *, const u8 *, int), (*update)(void *, u8 *, int *, const u8 *, int), (*final)(void *, u8 *, int *), (*ctrl)(void *, int, int, void *);
    const void *(*sha256)(void); int (*digest)(const void *, size_t, u8 *, unsigned *, const void *, void *);
    u8 *(*hmac)(const void *, const void *, int, const u8 *, size_t, u8 *, unsigned *);
} ssl;
void load_ssl(void) {
    static const char *const NAME[] = {"EVP_PKEY_new_raw_private_key", "EVP_PKEY_new_raw_public_key", "EVP_PKEY_get_raw_public_key", "EVP_PKEY_free", "EVP_PKEY_CTX_new",
        "EVP_PKEY_CTX_free", "EVP_PKEY_derive_init", "EVP_PKEY_derive_set_peer", "EVP_PKEY_derive", "EVP_CIPHER_CTX_new", "EVP_CIPHER_CTX_free", "EVP_chacha20_poly1305",
        "EVP_CipherInit_ex", "EVP_CipherUpdate", "EVP_CipherFinal_ex", "EVP_CIPHER_CTX_ctrl", "EVP_sha256", "EVP_Digest", "HMAC"};
    void *lib = NULL, **at = (void **)&ssl;
    char name[24];
    _Static_assert(COUNT(NAME) == sizeof ssl / sizeof(void *), "one name for each function");
    for (int v = 9; v >= 3 && !lib; v--) { snprintf(name, sizeof name, "libcrypto.so.%d", v); lib = dlopen(name, RTLD_NOW); }
    for (size_t i = 0; i < COUNT(NAME); i++) if (!lib || !(at[i] = dlsym(lib, NAME[i]))) { fprintf(stderr, "OpenSSL lacks %s\n", NAME[i]); exit(1); }
}
#define X25519 1034
static void sha(u8 out[32], const void *data, size_t n) { ssl.digest(data, n, out, NULL, ssl.sha256(), NULL); }
static void public_of(const u8 secret[32], u8 out[32]) {
    void *key = need(ssl.raw_private(X25519, NULL, secret, 32));
    size_t n = 32;
    ssl.get_public(key, out, &n);
    ssl.free_key(key);
}
static int shared(const u8 secret[32], const u8 other[32], u8 out[32]) {
    void *mine = ssl.raw_private(X25519, NULL, secret, 32), *theirs = ssl.raw_public(X25519, NULL, other, 32), *c = mine ? ssl.context(mine, NULL) : NULL;
    size_t n = 32;
    const int ok = c && theirs && ssl.derive_init(c) == 1 && ssl.set_peer(c, theirs) == 1 && ssl.derive(c, out, &n) == 1 && n == 32;
    if (c) ssl.free_context(c);
    if (mine) ssl.free_key(mine);
    if (theirs) ssl.free_key(theirs);
    return ok;
}
/* out has room for 16 bytes more than the text when it is sealed; opening gives 0 for a wrong seal */
int cipher(int seal, const u8 key[32], u64 count, const u8 *extra, size_t extra_n, const u8 *in, size_t n, u8 *out) {
    static _Thread_local void *c;
    u8 nonce[12] = {0};
    int k = 0, ok;
    if (!c) c = need(ssl.cipher_new());
    for (int i = 0; i < 8; i++) nonce[4 + i] = count >> 8 * i;
    if (!seal) n -= 16;
    ok = ssl.init(c, ssl.chacha(), NULL, key, nonce, seal) == 1;
    if (!seal) ok &= ssl.ctrl(c, 0x11 /* SET_TAG */, 16, (void *)(in + n)) == 1;
    if (extra_n) ok &= ssl.update(c, NULL, &k, extra, extra_n) == 1;
    if (n) ok &= ssl.update(c, out, &k, in, n) == 1;
    ok &= ssl.final(c, out + n, &k) == 1;
    if (seal) ok &= ssl.ctrl(c, 0x10 /* GET_TAG */, 16, out + n) == 1;
    return ok;
}

/* ---- Noise_XX, as in the specification */
typedef struct {
    int caller, step, has_key;
    u8 h[32], ck[32], k[32], e[32], re[32], rs[32], send[32], recv[32];
    u64 n, sent, got;
} Noise;
static u8 my_secret[32], my_id[32];

static void mix_hash(Noise *s, const u8 *data, size_t n) {
    u8 both[32 + 128];
    memcpy(both, s->h, 32); memcpy(both + 32, data, n);
    sha(s->h, both, 32 + n);
}
static void hkdf(const u8 ck[32], const u8 *in, size_t n, u8 a[32], u8 b[32]) {
    u8 key[32], second[33];
    ssl.hmac(ssl.sha256(), ck, 32, in, n, key, NULL);
    ssl.hmac(ssl.sha256(), key, 32, (const u8 *)"\1", 1, second, NULL);
    second[32] = 2;
    ssl.hmac(ssl.sha256(), key, 32, second, 33, b, NULL);
    memcpy(a, second, 32);
}
static int mix_key(Noise *s, const u8 secret[32], const u8 other[32]) {
    u8 dh[32];
    if (!shared(secret, other, dh)) return 0;
    hkdf(s->ck, dh, 32, s->ck, s->k);
    s->has_key = 1; s->n = 0;
    return 1;
}
static void hide(Noise *s, const u8 *text, size_t n, Buf *out) {
    u8 sealed[64];
    if (!s->has_key) { mix_hash(s, text, n); put(out, text, n); return; }
    cipher(1, s->k, s->n++, s->h, 32, text, n, sealed);
    mix_hash(s, sealed, n + 16); put(out, sealed, n + 16);
}
static int unhide(Noise *s, const u8 *in, size_t n, u8 *text) {
    u8 h[32];
    if (!s->has_key) { mix_hash(s, in, n); return 1; }
    memcpy(h, s->h, 32); mix_hash(s, in, n);
    return cipher(0, s->k, s->n++, h, 32, in, n, text);
}
static void noise_begin(Noise *s, int caller) {
    *s = (Noise){.caller = caller};
    memcpy(s->h, "Noise_XX_25519_ChaChaPoly_SHA256", 32); memcpy(s->ck, s->h, 32);
    mix_hash(s, (const u8 *)PROLOGUE, sizeof PROLOGUE - 1);
}
/* whose turn is it? step 0 and 2 are the caller's */
static int noise_mine(const Noise *s) { return s->step < 3 && (s->step % 2 == 0) == s->caller; }
static int noise_done(const Noise *s) { return s->step == 3; }
static void noise_split(Noise *s) {
    u8 a[32], b[32];
    hkdf(s->ck, NULL, 0, a, b);
    memcpy(s->send, s->caller ? a : b, 32); memcpy(s->recv, s->caller ? b : a, 32);
}
static int noise_write(Noise *s, Buf *out) {
    u8 e[32];
    if (s->step < 2) {
        chance(s->e, 32); public_of(s->e, e);
        put(out, e, 32); mix_hash(s, e, 32);
    }
    if (s->step == 1) {
        if (!mix_key(s, s->e, s->re)) return 0;
        hide(s, my_id, 32, out);
        if (!mix_key(s, my_secret, s->re)) return 0;
    } else if (s->step == 2) {
        hide(s, my_id, 32, out);
        if (!mix_key(s, my_secret, s->re)) return 0;
    }
    hide(s, NULL, 0, out);
    if (++s->step == 3) noise_split(s);
    return 1;
}
static int noise_read(Noise *s, const u8 *in, size_t n) {
    static const size_t SIZE[] = {32, 96, 64};
    u8 none[1];
    if (n != SIZE[s->step]) return 0;
    if (s->step < 2) { memcpy(s->re, in, 32); mix_hash(s, in, 32); in += 32; }
    if (s->step == 1) {
        if (!mix_key(s, s->e, s->re) || !unhide(s, in, 48, s->rs) || !mix_key(s, s->e, s->rs)) return 0;
        in += 48;
    } else if (s->step == 2) {
        if (!unhide(s, in, 48, s->rs) || !mix_key(s, s->e, s->rs)) return 0;
        in += 48;
    }
    if (!unhide(s, in, s->has_key ? 16 : 0, none)) return 0;
    if (++s->step == 3) noise_split(s);
    return 1;
}

/* ---- what is known */
typedef struct Line Line;
typedef struct Client Client;
typedef struct {
    u8 id[32];
    char name[64], kind[12];
    int side, offset;           /* where it stands: beside which edge, and how far its beginning lies after ours */
    int w, h, density;          /* its screen, in its own pixels; how many of them are a metre, 0: unknown */
    int turns;                  /* how often somebody switched whether real sizes count, see SIZE */
    int fresh;                  /* has only just been accepted and has no place of its own yet */
    int untold;                 /* was given another place here while it was away: it hears of it when it comes */
    struct in_addr at;          /* where it was last */
    u64 session;                /* not 0: linked, the pointer goes over the edge without resistance */
    int leads;                  /* it has linked us, so its loudspeaker and microphone are meant to be ours too */
    int port, gives;            /* see SHARE */
    u8 salt[16];
    Line *line;
} Peer;
typedef struct { u8 id[32]; char name[64], kind[12]; struct in_addr at; u64 seen; } Near;
struct Line {
    int fd, connecting, over, bulk;
    Noise noise;
    Buf in, out;
    Peer *peer;
    u64 heard, born;
    /* the first time */
    int asking, asked;
    u8 mine[32], theirs[32], commit[32];
    char code[8], name[64], kind[12];
    /* files */
    char token[33];
    Client *client;
    Line *next;
};
struct Client {
    int fd, over, raw;          /* raw: carries files, no words */
    Buf in, out;
    Line *line;
    char token[33];
    u64 born;
    int hears;                  /* wants to be told */
    int port;                   /* "share": where it listens, and what its keys are made with */
    u8 salt[16];
    Client *next;
};
static Peer peer[16];
static Near near_[16];
static struct { u8 id[32]; char name[64], kind[12]; } blocked[32];
static int peers, nears, blocks, on, clip = 1, awake = 1, gives = SPEAKER | MICROPHONE, camera = 1, follow = 1, has, sees, locked, width = 1920, height = 1080, density, natural, tcp = -1, udp = -1, net = -1, stop;
static Line *lines;
static Client *clients, *media;     /* media: "share" */
static char my_name[64] = "PharOS";
static u64 search_at;           /* when to look around next, 0: not at all */
static int search_step;

static Peer *peer_by(const u8 id[32]) { for (int i = 0; i < peers; i++) if (!memcmp(peer[i].id, id, 32)) return &peer[i]; return NULL; }
static int is_blocked(const u8 id[32]) { for (int i = 0; i < blocks; i++) if (!memcmp(blocked[i].id, id, 32)) return 1; return 0; }
static void near_drop(const u8 id[32]) { for (int i = 0; i < nears; i++) if (!memcmp(near_[i].id, id, 32)) near_[i--] = near_[--nears]; }

static void save(void) {
    char id[65];
    FILE *f = fopen(HOME "/new", "w");
    if (!f) { perror("settings"); return; }
    fprintf(f, "on %d\nclip %d\nawake %d\ngives %d\ncamera %d\nfollow %d\nscreen %d %d\ndensity %d\n", on, clip, awake, gives, camera, follow, width, height, density);
    for (int i = 0; i < peers; i++) {
        hex(id, peer[i].id, 32);
        fprintf(f, "peer %s %s %s %d %d %d %s %s\n", id, peer[i].kind, SIDE[peer[i].side], peer[i].offset, peer[i].w, peer[i].h, inet_ntoa(peer[i].at), peer[i].name);
        fprintf(f, "size %s %d %d %d\n", id, peer[i].density, peer[i].turns, peer[i].untold);
    }
    for (int i = 0; i < blocks; i++) { hex(id, blocked[i].id, 32); fprintf(f, "block %s %s %s\n", id, blocked[i].kind, blocked[i].name); }
    if (fclose(f) || rename(HOME "/new", HOME "/settings")) perror("settings");
}
static void load(void) {
    char text[512], id[65], side[8], ip[16];
    int fd = open(HOME "/key", O_RDONLY | O_CLOEXEC);
    FILE *f;
    if (fd < 0 || read(fd, my_secret, 32) != 32) {
        chance(my_secret, 32);
        if ((fd = open(HOME "/key", O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0600)) < 0 || write(fd, my_secret, 32) != 32) die("key");
    }
    close(fd);
    public_of(my_secret, my_id);
    if (!(f = fopen(HOME "/settings", "r"))) return;
    while (fgets(text, sizeof text, f)) {
        int at = 0;
        text[strcspn(text, "\n")] = 0;
        sscanf(text, "on %d", &on); sscanf(text, "clip %d", &clip); sscanf(text, "awake %d", &awake); sscanf(text, "gives %d", &gives); sscanf(text, "camera %d", &camera); sscanf(text, "follow %d", &follow); sscanf(text, "screen %d %d", &width, &height); sscanf(text, "density %d", &density);
        if (peers) sscanf(text, "size %*s %d %d %d", &peer[peers - 1].density, &peer[peers - 1].turns, &peer[peers - 1].untold);     /* of the one in the line above */
        Peer *p = &peer[peers];
        if (peers < (int)COUNT(peer) && sscanf(text, "peer %64s %11s %7s %d %d %d %15s %n", id, p->kind, side, &p->offset, &p->w, &p->h, ip, &at) == 7 && at && unhex(p->id, id, 32) && side_of(side) >= 0) {
            p->side = side_of(side); inet_aton(ip, &p->at); tidy(p->name, sizeof p->name, text + at);
            peers++;
        }
        if (blocks < (int)COUNT(blocked) && sscanf(text, "block %64s %11s %n", id, blocked[blocks].kind, &at) == 2 && at && unhex(blocked[blocks].id, id, 32)) {
            tidy(blocked[blocks].name, sizeof blocked[blocks].name, text + at);
            blocks++;
        }
    }
    fclose(f);
}

/* ---- the desktop and Settings */
static void push_client(Client *c) {
    while (c->out.n) {
        const ssize_t n = send(c->fd, c->out.p, c->out.n, MSG_NOSIGNAL | MSG_DONTWAIT);
        if (n <= 0) { if (errno != EAGAIN) c->over = 1; return; }
        cut(&c->out, n);
    }
}
static void say_to(Client *c, const char *text) { put(&c->out, text, strlen(text)); push_client(c); }
__attribute__((format(printf, 1, 2))) static void say(const char *format, ...) {
    char text[512];
    va_list more;
    va_start(more, format); vsnprintf(text, sizeof text, format, more); va_end(more);
    for (Client *c = clients; c; c = c->next) if (c->hears && !c->raw) say_to(c, text);
}
static int online(const Peer *p) { return p->line && !p->line->over; }
static int rounded(double v) { return v < 0 ? v - 0.5 : v + 0.5; }
/* How many of our pixels are as long as one of its: two screens are laid beside each other as large as they really are.
 * Where one of the two does not know its size, or the person does not want it, a pixel is a pixel. */
static int metre(const Peer *p) { return p->turns & 1 ? 0 : density; }
static double scale(const Peer *p) { return metre(p) && p->density ? (double)density / p->density : 1; }
static int long_side(const Peer *p, int side) { return rounded((side < TOP ? p->h : p->w) * scale(p)); }
static int theirs(const Peer *p, int place) { return rounded(place / scale(p)); }
/* the measure along the edge: half of the difference, so that both stand in the middle of each other */
static int centred(const Peer *p, int side) { return ((side < TOP ? height : width) - long_side(p, side)) / 2; }
/* everything there is to know, with a dot at its end */
static void tell(Client *c) {
    char text[512], id[65];
    int real = 1;
    for (int i = 0; i < peers; i++) real &= ~peer[i].turns;
    hex(id, my_id, 32);
    snprintf(text, sizeof text, "on %d\nclip %d\nawake %d\nspeaker %d\nmicrophone %d\ncamera %d\nfollow %d\nlends %d\nreal %d\nscreen %d %d\nme %s %s\n", on, clip, awake, !!(gives & SPEAKER), !!(gives & MICROPHONE), camera, follow, !!media, real, width, height, id, my_name); say_to(c, text);
    for (int i = 0; i < peers; i++) {
        const Peer *p = &peer[i];
        hex(id, p->id, 32);
        snprintf(text, sizeof text, "peer %s %s %d %d %s %d %d %d %s\n", id, p->kind, online(p), !!p->session, SIDE[p->side], p->offset, long_side(p, TOP), long_side(p, LEFT), p->name); say_to(c, text);
    }
    for (int i = 0; i < nears; i++) { hex(id, near_[i].id, 32); snprintf(text, sizeof text, "near %s %s %s\n", id, near_[i].kind, near_[i].name); say_to(c, text); }
    for (int i = 0; i < blocks; i++) { hex(id, blocked[i].id, 32); snprintf(text, sizeof text, "blocked %s %s %s\n", id, blocked[i].kind, blocked[i].name); say_to(c, text); }
    for (Line *l = lines; l; l = l->next) if (!l->over && *l->code) {
        hex(id, l->noise.rs, 32);
        snprintf(text, sizeof text, "%s %s %s %s %s\n", l->asked ? "asks" : "waits", id, l->code, l->kind, l->name); say_to(c, text);
    }
    say_to(c, ".\n");
}
/* A locked computer lends its loudspeakers, but nobody can hear or see through it. */
static int given(void) { return ((gives & has) | (media && sees && camera ? CAMERA : 0)) & (locked ? SPEAKER : ~0); }
/* the program for the sound: who is linked, where its own one listens, and the keys for there and back */
static void share_key(u8 to[32], const u8 key[32], const u8 salt[16]) {
    u8 text[21 + 16] = "pharos-connect-share ";
    memcpy(text + 21, salt, 16);
    ssl.hmac(ssl.sha256(), key, 32, text, sizeof text, to, NULL);
}
static void tell_media(void) {
    int linked = 0;
    if (!media) return;
    for (int i = 0; i < peers; i++) {
        const Peer *p = &peer[i];
        char text[512], id[65], there[65], back[65];
        u8 key[32];
        if (!p->session || !online(p)) continue;
        linked = 1;
        if (!p->port) continue;
        hex(id, p->id, 32);
        share_key(key, p->line->noise.send, media->salt); hex(there, key, 32);
        share_key(key, p->line->noise.recv, p->salt); hex(back, key, 32);
        snprintf(text, sizeof text, "share %s %s %d %s %s %d %d %s\n", id, inet_ntoa(p->at), p->port, there, back, p->gives, p->leads && follow, p->name);
        say_to(media, text);
    }
    char mine[16];
    snprintf(mine, sizeof mine, ". %d\n", given());
    say_to(media, mine);
    if (!linked) media->over = 1;                       /* it ends then, and the desktop starts it anew for the next link */
}
static void tell_all(void) { tell_media(); for (Client *c = clients; c; c = c->next) if (c->hears && !c->raw) tell(c); }

/* ---- the lines to the others */
static void push_line(Line *l) {
    while (l->out.n) {
        const ssize_t n = send(l->fd, l->out.p, l->out.n, MSG_NOSIGNAL | MSG_DONTWAIT);
        if (n <= 0) { if (errno != EAGAIN) l->over = 1; return; }
        cut(&l->out, n);
    }
}
static void frame(Line *l, const u8 *data, size_t n) {
    const u8 size[2] = {n >> 8, n};
    put(&l->out, size, 2); put(&l->out, data, n);
}
static void send_raw(Line *l, int what, const void *data, size_t n) {
    static u8 plain[32768 + 1], sealed[sizeof plain + 16];
    if (l->over || !noise_done(&l->noise)) return;
    plain[0] = what;
    if (n) memcpy(plain + 1, data, n);
    cipher(1, l->noise.send, l->noise.sent++, NULL, 0, plain, n + 1, sealed);
    frame(l, sealed, n + 17);
    push_line(l);
}
__attribute__((format(printf, 3, 4))) static void send_text(Line *l, int what, const char *format, ...) {
    char text[512];
    va_list more;
    int n;
    va_start(more, format); n = vsnprintf(text, sizeof text, format, more); va_end(more);
    if (n >= (int)sizeof text) n = sizeof text - 1;
    send_raw(l, what, text, n);
}
static void shake(Line *l) {
    Buf b = {0};
    if (!noise_write(&l->noise, &b)) l->over = 1;
    frame(l, b.p, b.n); wipe(&b);
    push_line(l);
}
static Line *line_new(int fd, int caller) {
    Line *l = need(calloc(1, sizeof *l));
    l->fd = fd; l->heard = l->born = now();
    setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &(int){1}, sizeof(int));
    noise_begin(&l->noise, caller);
    l->next = lines; lines = l;
    return l;
}
static Line *dial(struct in_addr at) {
    const struct sockaddr_in a = {.sin_family = AF_INET, .sin_port = htons(PORT), .sin_addr = at};
    const int fd = socket(AF_INET, SOCK_STREAM | SOCK_NONBLOCK | SOCK_CLOEXEC, 0);
    if (fd < 0) return NULL;
    if (connect(fd, (void *)&a, sizeof a) && errno != EINPROGRESS) { close(fd); return NULL; }
    Line *l = line_new(fd, 1);
    l->connecting = 1;
    return l;
}
static struct in_addr far_end(const Line *l) {
    struct sockaddr_in a = {0};
    getpeername(l->fd, (void *)&a, &(socklen_t){sizeof a});
    return a.sin_addr;
}

/* ---- who is there */
static void shout(const char *word, const struct sockaddr_in *to) {
    char text[256], id[65];
    struct ifaddrs *all, *i;
    hex(id, my_id, 32);
    const int n = snprintf(text, sizeof text, "PHAROS-CONNECT 1 %s %s pharos %s", word, id, my_name);
    if (to) { sendto(udp, text, n, 0, (const void *)to, sizeof *to); return; }
    if (getifaddrs(&all)) return;
    for (i = all; i; i = i->ifa_next) {
        if (!i->ifa_addr || i->ifa_addr->sa_family != AF_INET || !(i->ifa_flags & IFF_BROADCAST) || !(i->ifa_flags & IFF_RUNNING) || !i->ifa_broadaddr) continue;
        struct sockaddr_in a = *(struct sockaddr_in *)i->ifa_broadaddr;
        a.sin_port = htons(PORT);
        sendto(udp, text, n, 0, (void *)&a, sizeof a);
    }
    freeifaddrs(all);
}
static void search(void) { search_step = 0; search_at = on ? now() : 0; }
static void call(Peer *p, struct in_addr at) {
    /* the other one also calls, a little later: the door of the first may be shut (firewall) */
    if (p->line || (memcmp(my_id, p->id, 32) > 0 && search_step < 3)) return;
    for (Line *l = lines; l; l = l->next) if (l->peer == p && !l->bulk && !l->over) return;
    p->at = at;
    Line *l = dial(at);
    if (l) l->peer = p;
}
static void heard_udp(void) {
    char text[300], word[8], hexed[65], kind[12];
    u8 id[32];
    struct sockaddr_in from;
    ssize_t n;
    while ((n = recvfrom(udp, text, sizeof text - 1, MSG_DONTWAIT, (void *)&from, &(socklen_t){sizeof from})) > 0) {
        int at = 0;
        text[n] = 0;
        if (sscanf(text, "PHAROS-CONNECT 1 %7s %64s %11s %n", word, hexed, kind, &at) != 3 || !at || !unhex(id, hexed, 32) || !memcmp(id, my_id, 32) || is_blocked(id)) continue;
        if (!strcmp(word, "ask")) { from.sin_port = htons(PORT); shout("here", &from); }
        Peer *p = peer_by(id);
        if (p) { call(p, from.sin_addr); continue; }
        near_drop(id);
        if (nears == COUNT(near_)) near_[0] = near_[--nears];
        Near *m = &near_[nears++];
        memcpy(m->id, id, 32); strcpy(m->kind, kind); tidy(m->name, sizeof m->name, text + at);
        m->at = from.sin_addr; m->seen = now();
        tell_all();
    }
}

/* ---- the pointer and the keyboard of the other one, here */
static int keys = -1, pointer = -1;
static Peer *guest;             /* whose mouse moves here now */
static Peer *host;              /* where our mouse is now */
static double px, py;
static u8 down[KEY_CNT / 8 + 1];
static int buttons, rest_x, rest_y;

static int device(const char *name, int mouse) {
    struct uinput_setup u = {.id = {.bustype = BUS_VIRTUAL, .vendor = 0x5048, .product = 0x4f54 + mouse}};
    const int fd = open("/dev/uinput", O_WRONLY | O_NONBLOCK | O_CLOEXEC);
    if (fd < 0) { perror("uinput"); return -1; }
    ioctl(fd, UI_SET_EVBIT, EV_KEY);
    if (mouse) {
        ioctl(fd, UI_SET_EVBIT, EV_ABS); ioctl(fd, UI_SET_EVBIT, EV_REL);
        for (int b = BTN_LEFT; b <= BTN_EXTRA; b++) ioctl(fd, UI_SET_KEYBIT, b);
        for (int a = ABS_X; a <= ABS_Y; a++) ioctl(fd, UI_ABS_SETUP, &(struct uinput_abs_setup){.code = a, .absinfo = {.maximum = 65535}});
        for (size_t i = 0; i < 4; i++) ioctl(fd, UI_SET_RELBIT, ((int[]){REL_WHEEL, REL_HWHEEL, REL_WHEEL_HI_RES, REL_HWHEEL_HI_RES})[i]);
    } else for (int c = 1; c < 248; c++) ioctl(fd, UI_SET_KEYBIT, c);
    strcpy(u.name, name);
    if (ioctl(fd, UI_DEV_SETUP, &u) || ioctl(fd, UI_DEV_CREATE)) { perror(name); close(fd); return -1; }
    return fd;
}
static void event(int fd, int type, int code, int value) {
    const struct input_event e = {.type = type, .code = code, .value = value};
    if (write(fd, &e, sizeof e) < 0) perror("input");
}
static void beat(int fd) { event(fd, EV_SYN, SYN_REPORT, 0); }
static void show_pointer(void) {
    event(pointer, EV_ABS, ABS_X, px * 65535 / (width - 1)); event(pointer, EV_ABS, ABS_Y, py * 65535 / (height - 1));
    beat(pointer);
}
static void press_key(int code, int is_down) {
    if (code <= 0 || code >= 248 || !!(down[code / 8] >> code % 8 & 1) == !!is_down) return;
    down[code / 8] ^= 1 << code % 8;
    event(keys, EV_KEY, code, !!is_down); beat(keys);
}
static void press_button(int number, int is_down) {
    if (number > 4 || !!(buttons >> number & 1) == !!is_down) return;
    buttons ^= 1 << number;
    event(pointer, EV_KEY, BTN_LEFT + number, !!is_down); beat(pointer);
}
/* high resolution for the apps that know it, whole notches for the others */
static void scroll(int x, int y) {
    if (natural) { x = -x; y = -y; }
    rest_x += x; rest_y += y;
    if (y) event(pointer, EV_REL, REL_WHEEL_HI_RES, y);
    if (rest_y / 120) { event(pointer, EV_REL, REL_WHEEL, rest_y / 120); rest_y %= 120; }
    if (x) event(pointer, EV_REL, REL_HWHEEL_HI_RES, x);
    if (rest_x / 120) { event(pointer, EV_REL, REL_HWHEEL, rest_x / 120); rest_x %= 120; }
    beat(pointer);
}
/* nothing may stay pressed when the other one goes */
static void guest_gone(void) {
    if (!guest) return;
    for (int c = 1; c < 248; c++) press_key(c, 0);
    for (int b = 0; b < 5; b++) press_button(b, 0);
    guest = NULL; rest_x = rest_y = 0;
    close(open(LEFT_BEHIND, O_WRONLY | O_CREAT | O_CLOEXEC, 0644));
    say("out\n");
}
static double clamp(double v, double most) { return v < 0 ? 0 : v > most ? most : v; }
/* place: along the edge, in the measure of our screen */
static void guest_comes(Peer *p, int side, int place) {
    guest_gone();
    if (host) { host = NULL; say("back %s %d\n", SIDE[side], place); }
    guest = p;
    unlink(LEFT_BEHIND);
    char id[65];
    hex(id, p->id, 32);
    say("in %s %s %d\n", id, SIDE[side], place);
    /* a little inside: at the edge itself the desktop would take the jump for a push of its own mouse */
    px = side == LEFT ? 1 : side == RIGHT ? width - 2 : clamp(place, width - 1);
    py = side == TOP ? 1 : side == BOTTOM ? height - 2 : clamp(place, height - 1);
    show_pointer();
}
static u64 at_edge;             /* the guest pushes against the way home with a button held: when the desktop was told last */
static void guest_leaves(int place) { send_text(guest->line, LEAVE, "%d", theirs(guest, place - guest->offset)); guest_gone(); }
static void guest_moves(double x, double y) {
    Peer *p = guest;
    const int side = p->side;
    px += x; py += y;
    const double past = side == LEFT ? -px : side == RIGHT ? px - (width - 1) : side == TOP ? -py : py - (height - 1), place = side < TOP ? py : px;
    px = clamp(px, width - 1); py = clamp(py, height - 1);
    /* back over the edge, but only where the other screen is; in the middle of a drag the desktop looks first whether
     * there are files in the hand, and says "leave". A quick hand is at the edge before its drag has begun, so it is asked
     * again as long as the push goes on. */
    const int over = past > 0 && place >= p->offset && place < p->offset + long_side(p, side);
    if (over && !buttons) { guest_leaves(place); return; }
    if (over && buttons == 1 && now() >= at_edge + 60) {
        static int stir;        /* an app begins its drag only when the pointer moves on, and at the edge it no longer does */
        say("edge\n"); at_edge = now();
        *(side < TOP ? &px : &py) += (stir ^= 1) * (side == LEFT || side == TOP ? 1 : -1);
    }
    show_pointer();
}

static void unlink_peer(Peer *p) {
    if (guest == p) guest_gone();
    if (host == p) { host = NULL; say("back %s %d\n", SIDE[p->side], -1); }
    p->session = 0;
}

/* ---- getting to know each other
 * The one who asks and the one who is asked show the same six numbers, so nobody can stand in between unseen. So that
 * these cannot be brought about by trying, the asked one first commits to its half (COMMIT) and shows it only when it has
 * the other half (NONCE, REVEAL). Then its person says yes, no, or never again. */
static void make_code(Line *l) {
    u8 all[96], sum[32];
    memcpy(all, l->noise.h, 32); memcpy(all + 32, l->asking ? l->mine : l->theirs, 32); memcpy(all + 64, l->asking ? l->theirs : l->mine, 32);
    sha(sum, all, sizeof all);
    snprintf(l->code, sizeof l->code, "%06u", ((u32)sum[0] << 24 | sum[1] << 16 | sum[2] << 8 | sum[3]) % 1000000);
}
static void send_size(const Peer *p) { if (online(p)) send_text(p->line, SIZE, "%d %d", metre(p), p->turns); }
static void send_share(const Peer *p) {
    char salt[33] = "0";
    if (!online(p)) return;
    if (media) hex(salt, media->salt, 16);
    send_text(p->line, SHARE, "%d %s %d", media ? media->port : 0, salt, given());
}
static void share_all(void) { for (int i = 0; i < peers; i++) send_share(&peer[i]); tell_media(); }
static void greet(const Peer *p) {
    send_text(p->line, HELLO, "pharos %d %d %016llx %s", width, height, (unsigned long long)p->session, my_name);
    send_size(p); send_share(p);
}
/* It takes more or less room than before, so it stays around the same middle. */
static void refit(Peer *p, int before) { p->offset += (before - long_side(p, p->side)) / 2; }
/* Both have reckoned by themselves then; that nothing is left between them, one of the two has the last word. */
static void send_place(const Peer *p) { send_text(p->line, PLACE, "%s %d", SIDE[p->side ^ 1], theirs(p, -p->offset)); }
static void settle(const Peer *p) { if (online(p) && memcmp(my_id, p->id, 32) < 0) send_place(p); }
/* Whether real sizes count between the two has been switched, here or there. The other one has to know our size before our
 * place, which has the last word. */
static void measure(Peer *p, int its_density, int turns) {
    const int before = long_side(p, p->side), switched = (turns ^ p->turns) & 1;
    p->density = its_density; p->turns = turns;
    refit(p, before);
    if (switched) send_size(p);
    settle(p);
}
static void known(Line *l) {    /* this line is now the one to this peer */
    Peer *p = l->peer;
    if (p->line && p->line != l) p->line->over = 1;
    p->line = l; p->at = far_end(l); p->port = 0;
    setsockopt(l->fd, SOL_SOCKET, SO_KEEPALIVE, &(int){1}, sizeof(int));
    setsockopt(l->fd, IPPROTO_TCP, TCP_KEEPIDLE, &(int){20}, sizeof(int)); setsockopt(l->fd, IPPROTO_TCP, TCP_KEEPINTVL, &(int){5}, sizeof(int));
    setsockopt(l->fd, IPPROTO_TCP, TCP_KEEPCNT, &(int){4}, sizeof(int)); setsockopt(l->fd, IPPROTO_TCP, TCP_USER_TIMEOUT, &(int){20000}, sizeof(int));
    /* the mouse goes first, also in the air */
    setsockopt(l->fd, IPPROTO_IP, IP_TOS, &(int){0xb8}, sizeof(int)); setsockopt(l->fd, SOL_SOCKET, SO_PRIORITY, &(int){6}, sizeof(int));
    greet(p);
}
static void accept_peer(Line *l) {
    Peer *p = peer_by(l->noise.rs);
    if (!p) {
        if (peers == COUNT(peer)) { l->over = 1; return; }
        p = &peer[peers++];
        *p = (Peer){.side = LEFT, .w = 1920, .h = 1080, .fresh = 1, .turns = p > peer && peer->turns & 1};      /* as with the others */
        memcpy(p->id, l->noise.rs, 32);
    }
    strcpy(p->name, l->name); strcpy(p->kind, l->kind);
    near_drop(p->id);
    l->asking = l->asked = 0; *l->code = 0;
    l->peer = p;
    known(l);
    save(); tell_all();
}
static Line *asked_by(const u8 id[32]) { for (Line *l = lines; l; l = l->next) if (!l->over && *l->code && !memcmp(l->noise.rs, id, 32)) return l; return NULL; }

static Peer *pushed;            /* where somebody pushes to right now */
static void remove_peer(Peer *p) {
    unlink_peer(p);
    for (Line *l = lines; l; l = l->next) if (l->peer) { if (l->peer == p) { l->over = 1; l->peer = NULL; } else if (l->peer > p) l->peer--; }
    if (guest > p) guest--;
    if (host > p) host--;
    pushed = NULL;
    const int i = p - peer;
    memmove(p, p + 1, (--peers - i) * sizeof *p);
    save(); search(); tell_all();
}

/* the handshake is done: who is it? */
static void met(Line *l) {
    const u8 *id = l->noise.rs;
    if (is_blocked(id) || !memcmp(id, my_id, 32) || (l->peer && memcmp(l->peer->id, id, 32))) { l->over = 1; return; }
    if (l->bulk) { send_text(l, BULK, "%s", l->token); return; }
    if (l->asking) { send_text(l, ASK, "pharos %s", my_name); return; }
    /* one that is known and called; a caller tells first what it wants */
    if (l->peer) known(l);
}

/* the other end says whose files come; the desktop has a program waiting for them, or soon will */
static void meet_bulk(void) {
    for (Client *c = clients; c; c = c->next) if (c->raw && !c->line && !c->over)
        for (Line *l = lines; l; l = l->next) if (l->bulk && !l->client && !l->over && *l->token && !strcmp(l->token, c->token)) { l->client = c; c->line = l; break; }
}
static void message(Line *l, int what, char *text, size_t n) {
    const u8 *raw = (const u8 *)text;
    Peer *p = l->peer;
    char side[8], kind[12], token[33];
    int a = 0, b = 0, third = 0, at = 0, before;
    unsigned long long session = 0, bytes;
    if (l->bulk) { if (what == DATA && l->client) put(&l->client->out, text, n); return; }
    if (!p || p->line != l) {   /* not yet known on this line */
        if (what == BULK && peer_by(l->noise.rs)) { l->bulk = 1; l->peer = peer_by(l->noise.rs); tidy(l->token, sizeof l->token, text); meet_bulk(); }
        else if (what == HELLO && (p = peer_by(l->noise.rs))) { l->peer = p; known(l); message(l, what, text, n); }
        else if (what == HELLO || what == SIZE) send_raw(l, FORGET, NULL, 0);
        else if (what == ASK && !l->asking && !l->asked && sscanf(text, "%11s %n", l->kind, &at) == 1 && at) {
            u8 sum[32];
            tidy(l->name, sizeof l->name, text + at);
            for (Line *o = lines; o; o = o->next) if (o != l && o->asked && !memcmp(o->noise.rs, l->noise.rs, 32)) o->over = 1;
            l->asked = 1; chance(l->mine, 32); sha(sum, l->mine, 32); send_raw(l, COMMIT, sum, 32);
        } else if (what == COMMIT && l->asking && n == 32 && !l->commit[0]) { memcpy(l->commit, raw, 32); chance(l->mine, 32); send_raw(l, NONCE, l->mine, 32); }
        else if (what == NONCE && l->asked && n == 32 && !*l->code) {
            memcpy(l->theirs, raw, 32); send_raw(l, REVEAL, l->mine, 32); make_code(l);
            tell_all();
        } else if (what == REVEAL && l->asking && n == 32 && !*l->code) {
            u8 sum[32];
            sha(sum, raw, 32);
            if (memcmp(sum, l->commit, 32)) { l->over = 1; return; }
            memcpy(l->theirs, raw, 32); make_code(l);
            tell_all();
        } else if (what == YES && l->asking && *l->code) accept_peer(l);
        else if (what == NO && l->asking) { say("refused %s\n", l->name); l->over = 1; }
        else l->over = 1;
        return;
    }
    switch (what) {
    case HELLO:
        if (sscanf(text, "%11s %d %d %16llx %n", kind, &a, &b, &session, &at) != 4 || !at || a < 100 || b < 100) break;
        strcpy(p->kind, kind); before = long_side(p, p->side); p->w = a; p->h = b; tidy(p->name, sizeof p->name, text + at);
        if (metre(p) && p->density) refit(p, before);
        /* the line was gone for a moment, but neither of the two was switched off */
        if (session != p->session) p->session = 0;
        save(); tell_all();
        break;
    case SIZE:
        if (sscanf(text, "%d %d", &a, &b) < 1 || a < 0 || a > 100000 || (a == p->density && b <= p->turns && !p->fresh && !p->untold)) break;
        if (a != p->density || b > p->turns) measure(p, a, b > p->turns ? b : p->turns);
        if (p->fresh) p->offset = centred(p, p->side);
        if (p->untold) send_place(p);
        p->fresh = p->untold = 0;
        save(); tell_all();
        break;
    case ENTER: if (p->session && sscanf(text, "%7s %d", side, &a) == 2 && side_of(side) >= 0) guest_comes(p, side_of(side), a); break;
    case MOVE: if (guest == p && n == 4) guest_moves((int16_t)(raw[0] << 8 | raw[1]) / 16.0, (int16_t)(raw[2] << 8 | raw[3]) / 16.0); break;
    case BUTTON: if (guest == p && n == 2) press_button(raw[0], raw[1]); break;
    case SCROLL: if (guest == p && n == 4) scroll((int16_t)(raw[0] << 8 | raw[1]), (int16_t)(raw[2] << 8 | raw[3])); break;
    case KEY: if (guest == p && n == 3) press_key(raw[0] << 8 | raw[1], raw[2]); break;
    case BACK: if (guest == p) guest_gone(); break;
    case LEAVE: if (host == p) { host = NULL; say("back %s %d\n", SIDE[p->side], atoi(text)); } break;
    case PUSH: if (sscanf(text, "%7s %d %d", side, &a, &b) == 3 && side_of(side) >= 0) say("pushed %s %d %d\n", side, a, b); break;
    case LINK:
        if (sscanf(text, "%16llx %7s %d", &session, side, &a) != 3 || !session || side_of(side) < 0) break;
        p->session = session; p->side = side_of(side); p->offset = a; p->leads = 1; p->untold = 0;
        save(); tell_all();
        break;
    case UNLINK: unlink_peer(p); tell_all(); break;
    case PLACE: if (sscanf(text, "%7s %d", side, &a) == 2 && side_of(side) >= 0) { p->side = side_of(side); p->offset = a; p->untold = 0; save(); tell_all(); } break;
    case PICTURE:
        if (!p->session || strpbrk(text, "\r\n")) break;
        for (Client *c = clients; c; c = c->next) if (c->hears && !c->raw) { say_to(c, "picture "); say_to(c, text); say_to(c, "\n"); }
        break;
    case MARK: if (sscanf(text, "%7s %d %d %d", side, &a, &b, &third) == 4 && side_of(side) >= 0) say("marks %s %d %d %d\n", side, a, b, third); break;
    case DROP: if (guest == p) { tidy(token, sizeof token, text); say("drop %s\n", token); } break;
    case FORGET: remove_peer(p); break;
    case SHARE:
        if (sscanf(text, "%d %32s %d", &a, token, &b) != 3 || a < 0 || a > 65535 || (a && !unhex(p->salt, token, 16))) break;
        p->port = a; p->gives = b;
        tell_media();
        break;
    case DATA:
        if (p->session && sscanf(text, "%32s %11s %llu %d %n", token, kind, &bytes, &a, &at) == 4 && at) {
            char name[128], id[65];
            tidy(name, sizeof name, text + at); hex(id, p->id, 32);
            say("data %s %s %s %llu %d %s\n", id, token, kind, bytes, a, name);
        }
        break;
    }
}
static void heard(Line *l) {
    static u8 plain[65536];
    while (!l->over && l->in.n >= 2 && !(l->bulk && !l->client)) {      /* files wait for who takes them */
        const size_t n = l->in.p[0] << 8 | l->in.p[1];
        if (l->in.n < n + 2) return;
        if (!noise_done(&l->noise)) {
            if (noise_mine(&l->noise) || !noise_read(&l->noise, l->in.p + 2, n)) { l->over = 1; return; }
            if (noise_mine(&l->noise)) shake(l);
            cut(&l->in, n + 2);
            if (noise_done(&l->noise)) met(l);
            continue;
        }
        if (n < 17 || !cipher(0, l->noise.recv, l->noise.got++, NULL, 0, l->in.p + 2, n, plain)) { l->over = 1; return; }
        cut(&l->in, n + 2);
        plain[n - 16] = 0;
        message(l, plain[0], (char *)plain + 1, n - 17);
    }
}
static void line_ready(Line *l, int events) {
    if (l->connecting) {
        int wrong = 0;
        getsockopt(l->fd, SOL_SOCKET, SO_ERROR, &wrong, &(socklen_t){sizeof wrong});
        if (wrong) { l->over = 1; return; }
        l->connecting = 0;
        shake(l);
        return;
    }
    if (events & POLLOUT) push_line(l);
    if (events & (POLLIN | POLLHUP | POLLERR)) {
        u8 part[16384];
        ssize_t n;
        while ((n = recv(l->fd, part, sizeof part, MSG_DONTWAIT)) > 0) {
            put(&l->in, part, n);
            if (l->in.n > 4 * sizeof part) break;
        }
        const int ended = !n || (n < 0 && errno != EAGAIN);     /* what is heard may change errno */
        l->heard = now();
        heard(l);
        if (ended) l->over = 1;
    }
    if (l->client) push_client(l->client);
}

/* ---- words from the desktop */
static int stands(const Peer *p, int side, int place) { return p->side == side && place >= p->offset && place < p->offset + long_side(p, side); }
static Peer *beside(int side, int place) {
    for (int i = 0; i < peers; i++) if (peer[i].session && online(&peer[i]) && stands(&peer[i], side, place)) return &peer[i];
    return NULL;
}
/* Which one is meant when somebody pushes against this edge: the one that stands right there, else one beside this edge, else
 * any that is free. Nothing in a computer can tell left from right; the edge does. */
static Peer *meant(int side, int place) {
    Peer *best = NULL;
    for (int i = 0, most = -1; i < peers; i++) {
        const int fits = (peer[i].side == side) + stands(&peer[i], side, place);
        if (online(&peer[i]) && !peer[i].session && fits > most) { best = &peer[i]; most = fits; }
    }
    return best;
}
/* Where it was arranged once it stays, whichever of the two was switched off since; only at another edge, or where our screen
 * no longer reaches it, it begins in the middle. */
static int kept(const Peer *p, int side) {
    return p->side == side && p->offset < (side < TOP ? height : width) && p->offset + long_side(p, side) > 0 ? p->offset : centred(p, side);
}

static char in_hand[33];        /* the files that went over with our pointer */
static int let_go;              /* maybe before they were on their way */
static char picture[32600];     /* what they look like, until they are on their way */
static const Client *sender;    /* the desktop our pointer went over from */
static void turn(void);
/* How many pixels of this screen are a metre, as the screen itself tells it (EDID); 0 if it does not, or nonsense. */
static int density_of(const char *connector, int w, int h) {
    char path[80];
    u8 e[128];
    glob_t found;
    int mm_w = 0, mm_h = 0;
    if (!*connector || connector[strspn(connector, "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-")]) return 0;
    snprintf(path, sizeof path, "/sys/class/drm/card*-%s/edid", connector);
    if (glob(path, 0, NULL, &found)) return 0;
    for (size_t i = 0; i < found.gl_pathc && !mm_w; i++) {
        const int fd = open(found.gl_pathv[i], O_RDONLY | O_CLOEXEC);
        if (fd < 0) continue;
        if (read(fd, e, sizeof e) == sizeof e) {
            mm_w = e[21] * 10; mm_h = e[22] * 10;               /* in centimetres; the first mode knows it better */
            const int fine_w = e[66] | (e[68] & 0xf0) << 4, fine_h = e[67] | (e[68] & 15) << 8;
            if ((e[54] || e[55]) && abs(fine_w - mm_w) < 12 && abs(fine_h - mm_h) < 12) { mm_w = fine_w; mm_h = fine_h; }
        }
        close(fd);
    }
    globfree(&found);
    if (w < h) { const int x = w; w = h; h = x; }               /* turned */
    /* some only tell their shape: 16 x 9 */
    if (h < 100 || mm_h < 50 || (mm_w == 160 && (mm_h == 90 || mm_h == 100))) return 0;
    const double shape = (double)w / h * mm_h / mm_w;
    return shape > 0.85 && shape < 1.18 ? rounded(w * 1000.0 / mm_w) : 0;
}
static void word(Client *c, char *text) {
    char w[4][72] = {"", "", "", ""};
    u8 id[32];
    int a = 0, b = 0, at = 0;
    if (sscanf(text, "%71s %71s %71s %71s", w[0], w[1], w[2], w[3]) < 1) return;
    const char *verb = w[0];
    Peer *p = unhex(id, w[1], 32) ? peer_by(id) : NULL;
    const int side = side_of(w[1]);
    a = atoi(w[2]); b = atoi(w[3]);
    /* the pointer and the keys come often, so they stand first */
    if (!strcmp(verb, "move") && host) {
        const int x = clamp(atof(w[1]) * 16 + 32768, 65535) - 32768, y = clamp(atof(w[2]) * 16 + 32768, 65535) - 32768;
        send_raw(host->line, MOVE, (u8[]){x >> 8, x, y >> 8, y}, 4);
    } else if (!strcmp(verb, "key") && host) send_raw(host->line, KEY, (u8[]){atoi(w[1]) >> 8, atoi(w[1]), a}, 3);
    else if (!strcmp(verb, "button") && host) send_raw(host->line, BUTTON, (u8[]){atoi(w[1]), a}, 2);
    else if (!strcmp(verb, "scroll") && host) { const int x = atoi(w[1]); send_raw(host->line, SCROLL, (u8[]){x >> 8, x, a >> 8, a}, 4); }
    else if (!strcmp(verb, "drop") && host) { let_go = 1; if (*in_hand) send_text(host->line, DROP, "%s", in_hand); }
    else if (!strcmp(verb, "picture")) snprintf(picture, sizeof picture, "%s", text + 8);
    else if (!strcmp(verb, "leave") && guest) guest_leaves(guest->side < TOP ? py : px);
    else if (!strcmp(verb, "at") && guest) { px = clamp(atof(w[1]), width - 1); py = clamp(atof(w[2]), height - 1); }
    else if (!strcmp(verb, "lock")) { locked = atoi(w[1]); share_all(); }
    else if (!strcmp(verb, "has")) { has = atoi(w[1]); share_all(); }                                   /* which devices there are, see connect.h */
    else if (!strcmp(verb, "camera") && c == media) { sees = !!atoi(w[1]); share_all(); }                  /* there is one */
    else if (!strcmp(verb, "media") && atoi(w[1]) > 0 && atoi(w[1]) < 65536 && unhex(c->salt, w[2], 16)) {       /* port salt */
        if (media) media->over = 1;
        media = c; c->port = atoi(w[1]); sees = 0;
        share_all(); tell_all();
    } else if (!strcmp(verb, "listen")) { c->hears = 1; tell(c); }
    else if (!strcmp(verb, "screen")) {
        const int x = atoi(w[1]), was = density;                /* width height natural-scrolling, the main screen: connector width height */
        char name[32] = "";
        int main_w = 0, main_h = 0;
        natural = b;
        if (x < 100 || a < 100) return;
        sscanf(text, "%*s %*s %*s %*s %31s %d %d", name, &main_w, &main_h);
        const int is = density_of(name, main_w, main_h);
        if (x == width && a == height && is == was) return;
        width = x; height = a;
        for (int i = 0; i < peers; i++) {
            Peer *q = &peer[i];
            const int length = long_side(q, q->side);
            density = is;
            /* the same places, in the new pixels */
            if (was && metre(q) && q->density) q->offset = rounded((double)q->offset * is / was); else refit(q, length);
            if (online(q)) { greet(q); if (is != was) settle(q); }
            density = was;
        }
        density = is; save(); tell_all();
    } else if (!strcmp(verb, "push") && side >= 0) {        /* side place strength */
        Peer *to = b ? meant(side, a) : pushed && online(pushed) ? pushed : NULL;
        if (pushed && to != pushed && online(pushed)) send_text(pushed->line, PUSH, "%s 0 0", SIDE[side ^ 1]);
        pushed = b ? to : NULL;
        if (to) send_text(to->line, PUSH, "%s %d %d", SIDE[side ^ 1], theirs(to, a - kept(to, side)), b);
    } else if (!strcmp(verb, "cross") && side >= 0) {       /* side place */
        Peer *to = beside(side, a);
        if (!to && (to = meant(side, a))) {
            chance(&to->session, sizeof to->session); to->leads = 0;
            to->offset = kept(to, side); to->side = side; to->untold = 0; save();
            send_text(to->line, LINK, "%016llx %s %d", (unsigned long long)to->session, SIDE[side ^ 1], theirs(to, -to->offset));
            tell_all();
        }
        if (!to) { say("back %s -1\n", w[1]); return; }
        guest_gone();
        unlink(LEFT_BEHIND);
        char name[65];
        host = to; sender = c; to->line->heard = now(); *in_hand = let_go = 0;
        send_text(to->line, ENTER, "%s %d", SIDE[side ^ 1], theirs(to, a - to->offset));
        hex(name, to->id, 32); say("over %s\n", name);
    } else if (!strcmp(verb, "back") && host) { send_raw(host->line, BACK, NULL, 0); host = NULL; }
    else if (!strcmp(verb, "find")) { nears = 0; search(); tell_all(); }
    else if (!strcmp(verb, "set")) {
        if (!strcmp(w[1], "real")) {
            for (int i = 0; i < peers; i++) if ((peer[i].turns & 1) == !!a) measure(&peer[i], peer[i].density, peer[i].turns + 1);
            save(); tell_all();
            return;
        }
        const int device = !strcmp(w[1], "speaker") ? SPEAKER : !strcmp(w[1], "microphone") ? MICROPHONE : 0;
        if (device) { gives = a ? gives | device : gives & ~device; save(); share_all(); tell_all(); return; }
        int *key = !strcmp(w[1], "on") ? &on : !strcmp(w[1], "clip") ? &clip : !strcmp(w[1], "awake") ? &awake : !strcmp(w[1], "camera") ? &camera : !strcmp(w[1], "follow") ? &follow : NULL;
        if (!key) return;
        *key = !!a; save();
        if (key == &on) turn();
        if (key == &camera) share_all();
        tell_all();
    } else if (!strcmp(verb, "ask")) {
        for (int i = 0; i < nears; i++) if (unhex(id, w[1], 32) && !memcmp(near_[i].id, id, 32)) {
            Line *l = dial(near_[i].at);
            if (!l) { say_to(c, "unreachable\n"); return; }
            l->asking = 1; strcpy(l->name, near_[i].name); strcpy(l->kind, near_[i].kind);
        }
    } else if (!strcmp(verb, "answer")) {                   /* id yes|no|block; the asking one takes its question back with "no" */
        Line *l = asked_by(id);
        if (!l) return;
        if (l->asked && !strcmp(w[2], "yes")) { send_raw(l, YES, NULL, 0); accept_peer(l); return; }
        if (!strcmp(w[2], "block") && blocks < (int)COUNT(blocked)) {
            memcpy(blocked[blocks].id, id, 32); strcpy(blocked[blocks].name, l->name); strcpy(blocked[blocks++].kind, l->kind);
            near_drop(id); save();
        }
        send_raw(l, NO, NULL, 0); l->over = 1; *l->code = 0;
        tell_all();
    } else if (!strcmp(verb, "unblock")) {
        for (int i = 0; i < blocks; i++) if (!memcmp(blocked[i].id, id, 32)) memmove(&blocked[i], &blocked[i + 1], (--blocks - i) * sizeof *blocked), i--;
        save(); search(); tell_all();
    } else if (!p) return;
    else if (!strcmp(verb, "place") && side_of(w[2]) >= 0) {        /* id side offset */
        p->side = side_of(w[2]); p->offset = b; p->untold = !online(p); save();
        if (online(p)) send_place(p);
        tell_all();
    } else if (!strcmp(verb, "mark") && side_of(w[2]) >= 0) {       /* id side offset: it would stand there; lines on both screens show where they meet */
        const int s = side_of(w[2]), from = b > 0 ? b : 0, ours = s < TOP ? height : width, end = b + long_side(p, s), to = end < ours ? end : ours;
        if (!online(p) || to <= from) return;
        const int lie[] = {from + (to - from) / 6, (from + to) / 2, to - (to - from) / 6};
        say("marks %s %d %d %d\n", SIDE[s], lie[0], lie[1], lie[2]);
        send_text(p->line, MARK, "%s %d %d %d", SIDE[s ^ 1], theirs(p, lie[0] - b), theirs(p, lie[1] - b), theirs(p, lie[2] - b));
    } else if (!strcmp(verb, "unlink")) { if (online(p)) send_raw(p->line, UNLINK, NULL, 0); unlink_peer(p); tell_all(); }
    else if (!strcmp(verb, "link") && online(p) && !p->session) {
        chance(&p->session, sizeof p->session); p->leads = p->untold = 0;
        send_text(p->line, LINK, "%016llx %s %d", (unsigned long long)p->session, SIDE[p->side ^ 1], theirs(p, -p->offset));
        tell_all();
    } else if (!strcmp(verb, "forget") || !strcmp(verb, "block")) {
        if (!strcmp(verb, "block") && blocks < (int)COUNT(blocked)) { memcpy(blocked[blocks].id, id, 32); strcpy(blocked[blocks].name, p->name); strcpy(blocked[blocks++].kind, p->kind); }
        if (online(p)) send_raw(p->line, FORGET, NULL, 0);
        remove_peer(p);
    } else if (!strcmp(verb, "give") && online(p) && p->session && sscanf(text, "%*s %*s %11s %n", w[2], &at) == 1 && at) {      /* id what bytes count name; the files follow */
        u8 token[16];
        Line *l = dial(p->at);
        if (!l) { c->over = 1; return; }
        chance(token, 16); hex(l->token, token, 16);
        l->bulk = 1; l->peer = p; l->client = c; c->line = l; c->raw = 1;
        setsockopt(l->fd, IPPROTO_IP, IP_TOS, &(int){0x20}, sizeof(int));     /* after everything else */
        if (!strcmp(w[2], "drag") && *picture) {
            char all[sizeof picture + 40];
            send_raw(p->line, PICTURE, (u8 *)all, snprintf(all, sizeof all, "%s %s", l->token, picture));
            *picture = 0;
        }
        send_text(p->line, DATA, "%s %s %s", l->token, w[2], text + at);
        if (p == host && !strcmp(w[2], "drag")) { strcpy(in_hand, l->token); if (let_go) send_text(p->line, DROP, "%s", in_hand); }
    }
}
static void client_ready(Client *c, int events) {
    if (events & POLLOUT) push_client(c);
    if (!(events & (POLLIN | POLLHUP | POLLERR))) return;
    u8 part[32768];
    const ssize_t n = recv(c->fd, part, sizeof part, MSG_DONTWAIT);
    if (!n || (n < 0 && errno != EAGAIN)) { c->over = 1; return; }
    if (n < 0) return;
    put(&c->in, part, n);
    while (!c->raw) {
        char *end = memchr(c->in.p, '\n', c->in.n);
        if (!end) { if (c->in.n > 65536) c->over = 1; return; }
        *end = 0;
        static char text[65536];
        const size_t size = end + 1 - (char *)c->in.p;
        if (size > sizeof text) { c->over = 1; return; }
        memcpy(text, c->in.p, size); cut(&c->in, size);
        if (!strncmp(text, "take ", 5)) { c->raw = 1; tidy(c->token, sizeof c->token, text + 5); meet_bulk(); if (c->line) { heard(c->line); push_client(c); } return; }
        word(c, text);
        if (!c->in.n) return;
    }
}

/* ---- files, as a stream: "d" or "f", the length of the path (2 bytes), the path, the size (8 bytes), what is in it; "e" at the end.
 * These run as the user, started by the desktop. */
static int whole(int fd, void *data, size_t n, int out) {
    for (size_t done = 0; done < n;) {
        const ssize_t k = out ? write(fd, (u8 *)data + done, n - done) : read(fd, (u8 *)data + done, n - done);
        if (k <= 0) { if (k < 0 && errno == EINTR) continue; return 0; }
        done += k;
    }
    return 1;
}
int to_service(void) {
    const struct sockaddr_un a = {AF_UNIX, SOCKET};
    const int fd = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
    if (connect(fd, (void *)&a, sizeof a)) die(SOCKET);
    return fd;
}
/* prints how far it is, in percent, when that has changed */
static u64 total, moved;
static void progress(size_t n) {
    static int said = -1;
    moved += n;
    const int at = total ? moved * 100 / total : 100;
    if (at != said) { printf("%d\n", said = at); fflush(stdout); }
}
static void walk(const char *path, const char *name, void (*each)(const char *, const char *, const struct stat *)) {
    struct stat s;
    if (lstat(path, &s) || (!S_ISREG(s.st_mode) && !S_ISDIR(s.st_mode))) return;   /* no links: they lead nowhere over there */
    each(path, name, &s);
    if (!S_ISDIR(s.st_mode)) return;
    DIR *d = opendir(path);
    for (struct dirent *e; d && (e = readdir(d));) {
        char path_[PATH_MAX], name_[PATH_MAX];
        if (!strcmp(e->d_name, ".") || !strcmp(e->d_name, "..")) continue;
        if (snprintf(path_, sizeof path_, "%s/%s", path, e->d_name) >= PATH_MAX || snprintf(name_, sizeof name_, "%s/%s", name, e->d_name) >= PATH_MAX) continue;
        walk(path_, name_, each);
    }
    if (d) closedir(d);
}
static int out;
static void add_up(const char *path, const char *name, const struct stat *s) { (void)path; (void)name; if (S_ISREG(s->st_mode)) total += s->st_size; }
static void give_one(const char *path, const char *name, const struct stat *s) {
    static u8 part[65536];
    const u16 n = strlen(name);
    const u64 size = S_ISREG(s->st_mode) ? s->st_size : 0;
    const int in = S_ISREG(s->st_mode) ? open(path, O_RDONLY | O_CLOEXEC) : -1;
    if (S_ISREG(s->st_mode) && in < 0) die(path);
    u8 head[3] = {S_ISREG(s->st_mode) ? 'f' : 'd', n >> 8, n}, tail[8];
    for (int i = 0; i < 8; i++) tail[i] = size >> (56 - 8 * i);
    if (!whole(out, head, 3, 1) || !whole(out, (void *)name, n, 1) || !whole(out, tail, 8, 1)) die("give");
    for (u64 left = size; left;) {
        const size_t want = left < sizeof part ? left : sizeof part;
        const ssize_t k = read(in, part, want);
        if (k <= 0) { fprintf(stderr, "it has become shorter: %s\n", path); exit(1); }
        if (!whole(out, part, k, 1)) die("give");
        left -= k; progress(k);
    }
    if (in >= 0) close(in);
}
static int give(int n, char **arg) {    /* id what path...; what: "clip" (one file for each form), "clipfiles", "drag" */
    char text[512], name[128];
    u8 answer;
    for (int i = 2; i < n; i++) walk(arg[i], strrchr(arg[i], '/') + 1, add_up);
    if (!strcmp(arg[1], "clipfiles") && total > 1u << 30) return 0;     /* nobody has asked for them yet; dragging has no limit */
    out = to_service();
    tidy(name, sizeof name, n > 2 ? strrchr(arg[2], '/') + 1 : "");
    const int k = snprintf(text, sizeof text, "give %s %s %llu %d %s\n", arg[0], arg[1], (unsigned long long)total, n - 2, name);
    if (!whole(out, text, k, 1)) die("give");
    for (int i = 2; i < n; i++) walk(arg[i], strrchr(arg[i], '/') + 1, give_one);
    if (!whole(out, "e", 1, 1)) die("give");
    return !whole(out, &answer, 1, 0);          /* the other end says that it has everything */
}
static int take(const char *token, const char *folder, const char *bytes) {
    static u8 part[65536];
    char text[64], path[PATH_MAX];
    const int in = to_service();
    total = strtoull(bytes, NULL, 10);
    umask(077);
    if (chdir(folder)) die(folder);
    if (!whole(in, text, snprintf(text, sizeof text, "take %s\n", token), 1)) die("take");
    for (;;) {
        u8 head[3], tail[8];
        u64 size = 0;
        if (!whole(in, head, 1, 0)) die("take");
        if (head[0] == 'e') return !whole(in, "k", 1, 1);
        if (!whole(in, head + 1, 2, 0)) die("take");
        const size_t n = head[1] << 8 | head[2];
        if (!n || n >= sizeof path || !whole(in, path, n, 0) || !whole(in, tail, 8, 0)) die("take");
        path[n] = 0;
        for (int i = 0; i < 8; i++) size = size << 8 | tail[i];
        /* nothing may lead out of the folder */
        if (*path == '/' || strlen(path) != n) { fprintf(stderr, "bad path\n"); return 1; }
        for (const char *s = path; s; s = strchr(s, '/')) { if (*s == '/') s++; if (!strcmp(s, "..") || !strncmp(s, "../", 3)) { fprintf(stderr, "bad path\n"); return 1; } }
        if (head[0] == 'd') { if (mkdir(path, 0700) && errno != EEXIST) die(path); continue; }
        const int fd = open(path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600);
        if (fd < 0) die(path);
        while (size) {
            const size_t want = size < sizeof part ? size : sizeof part;
            if (!whole(in, part, want, 0) || !whole(fd, part, want, 1)) { unlink(path); die(path); }
            size -= want; progress(want);
        }
        if (close(fd)) die(path);
    }
}

/* ---- the service */
static void quit(int s) { (void)s; stop = 1; }
static int listener(int kind) {
    const struct sockaddr_in a = {.sin_family = AF_INET, .sin_port = htons(PORT)};
    const int fd = socket(AF_INET, kind | SOCK_NONBLOCK | SOCK_CLOEXEC, 0);
    setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &(int){1}, sizeof(int));
    if (kind == SOCK_DGRAM) setsockopt(fd, SOL_SOCKET, SO_BROADCAST, &(int){1}, sizeof(int));
    if (fd < 0 || bind(fd, (void *)&a, sizeof a) || (kind == SOCK_STREAM && listen(fd, 8))) die("port");
    return fd;
}
static void read_name(void) {   /* the name the person gave the computer, else the one in the network */
    static const char *const FROM[] = {"/etc/hostname", "/etc/machine-info"};
    char text[256];
    for (int i = 0; i < 2; i++) {
        FILE *f = fopen(FROM[i], "r");
        while (f && fgets(text, sizeof text, f)) {
            char *at = text;
            text[strcspn(text, "\n")] = 0;
            if (i) { if (strncmp(at, "PRETTY_HOSTNAME=", 16)) continue; at += 16; at += *at == '"'; at[strcspn(at, "\"")] = 0; }
            if (*at && strcmp(at, "localhost")) tidy(my_name, sizeof my_name, at);
        }
        if (f) fclose(f);
    }
}
static void sweep(void) {       /* takes away what is over */
    for (Line **at = &lines, *l; (l = *at);) {
        if (!l->over) { at = &l->next; continue; }
        *at = l->next;
        if (l->client) { l->client->line = NULL; if (l->client->out.n) push_client(l->client); l->client->over = 1; }
        if (l->peer && l->peer->line == l) {
            Peer *p = l->peer;
            if (guest == p) guest_gone();
            if (host == p) { host = NULL; say("back %s -1\n", SIDE[p->side]); }
            p->line = NULL;
            say("pushed %s 0 0\n", SIDE[p->side]);
            search();
            tell_all();
        } else if (*l->code) { *l->code = 0; tell_all(); }
        close(l->fd); wipe(&l->in); wipe(&l->out); free(l);
    }
    int ended = 0;
    for (Client **at = &clients, *c; (c = *at);) {
        if (!c->over) { at = &c->next; continue; }
        *at = c->next;
        if (c->line) { c->line->client = NULL; if (c->line->out.n) c->line->born = now(); else c->line->over = 1; }
        /* the desktop has gone, so our mouse comes home */
        if (c == sender && host) { send_raw(host->line, BACK, NULL, 0); host = NULL; }
        if (c == media) { media = NULL; ended = 1; }
        close(c->fd); wipe(&c->in); wipe(&c->out); free(c);
    }
    if (ended) { share_all(); tell_all(); }
}
/* what the clock brings; returns how long there is nothing to do, -1: for ever */
static int clock_work(void) {
    const u64 t = now();
    long long wait = -1;
#define UNTIL(when) do { const long long left = (long long)(when) - (long long)t; if (wait < 0 || left < wait) wait = left < 0 ? 0 : left; } while (0)
    if (search_at) {
        if (t >= search_at) {
            static const int PAUSE[] = {700, 2000, 5000, 15000, 30000, 60000, 0};
            /* one that was there a moment ago may not hear a call to everybody */
            for (int i = 0; i < peers; i++) if (!peer[i].line && peer[i].at.s_addr) shout("ask", &(struct sockaddr_in){.sin_family = AF_INET, .sin_port = htons(PORT), .sin_addr = peer[i].at});
            shout("ask", NULL);
            search_at = PAUSE[search_step] ? t + PAUSE[search_step++] : 0;
        }
        if (search_at) UNTIL(search_at);
    }
    Peer *busy = guest ? guest : host;
    static u64 ping_at;
    if (busy && online(busy)) {         /* while a mouse is away, a dead line has to be noticed at once */
        if (t >= ping_at) { send_raw(busy->line, PING, NULL, 0); ping_at = t + 400; }
        if (t > busy->line->heard + 2000) busy->line->over = 1;
        UNTIL(ping_at);
    }
    for (Line *l = lines; l; l = l->next) if (!l->over && (l->bulk ? !l->client : !(l->peer && l->peer->line == l))) {
        /* one that does not say who it is, or whose question nobody answers */
        const u64 most = l->born + (l->asking || l->asked ? 120000 : 10000);
        if (t >= most) l->over = 1; else UNTIL(most);
    }
    for (Client *c = clients; c; c = c->next) if (c->raw && !c->line) { if (t >= c->born + 15000) c->over = 1; else UNTIL(c->born + 15000); }
    for (Line *l = lines; l; l = l->next) if (l->over) return 0;
    return wait > 60000 ? 60000 : wait;
}
/* the network and the devices are there only while it is on; the file tells the desktop that there is something to hear */
static void turn(void) {
    if (on == (tcp >= 0)) return;
    if (on) {
        net = socket(AF_NETLINK, SOCK_RAW | SOCK_NONBLOCK | SOCK_CLOEXEC, NETLINK_ROUTE);
        bind(net, (void *)&(struct sockaddr_nl){.nl_family = AF_NETLINK, .nl_groups = RTMGRP_IPV4_IFADDR}, sizeof(struct sockaddr_nl));
        tcp = listener(SOCK_STREAM); udp = listener(SOCK_DGRAM);
        keys = device("PharOS Connect keyboard", 0); pointer = device("PharOS Connect pointer", 1);
        if (keys < 0 || pointer < 0) exit(1);
        close(open(ON, O_WRONLY | O_CREAT | O_CLOEXEC, 0644));
        search();
        return;
    }
    unlink(ON);
    for (int i = 0; i < peers; i++) unlink_peer(&peer[i]);
    unlink(LEFT_BEHIND);
    for (Line *l = lines; l; l = l->next) l->over = 1;
    sweep();
    nears = 0; search_at = 0;
    for (int i = 0; i < 5; i++) { int *fd = (int *[]){&net, &tcp, &udp, &keys, &pointer}[i]; close(*fd); *fd = -1; }
}
static void run(void) {
    enum { MOST = 96 };
    turn();
    u64 idle = now();
    while (!stop) {
        struct pollfd p[MOST];
        void *who[MOST];
        int n = 4, first_client;
        int wait = clock_work();
        sweep();
        if (on || clients) idle = now();
        else if (now() > idle + 3000) break;    /* off, and nobody asks: systemd starts it again when somebody does */
        else if (wait < 0 || wait > 3100) wait = 3100;
        p[0] = (struct pollfd){3, POLLIN, 0}; p[1] = (struct pollfd){tcp, POLLIN, 0}; p[2] = (struct pollfd){udp, POLLIN, 0}; p[3] = (struct pollfd){net, POLLIN, 0};
        for (Line *l = lines; l && n < MOST / 2; l = l->next) {
            /* what a file brings waits until its program has taken the last part */
            const int full = l->bulk && noise_done(&l->noise) && (!l->client || l->client->out.n > FULL);
            who[n] = l; p[n++] = (struct pollfd){l->fd, (full ? 0 : POLLIN) | (l->out.n || l->connecting ? POLLOUT : 0), 0};
        }
        first_client = n;
        for (Client *c = clients; c && n < MOST; c = c->next) {
            const int full = c->raw && (!c->line || c->line->out.n > FULL);
            who[n] = c; p[n++] = (struct pollfd){c->fd, (full ? 0 : POLLIN) | (c->out.n ? POLLOUT : 0), 0};
        }
        if (poll(p, n, wait) < 0) { if (errno == EINTR) continue; die("poll"); }
        if (p[0].revents) {
            const int fd = accept4(3, NULL, NULL, SOCK_CLOEXEC | SOCK_NONBLOCK);
            if (fd >= 0) {
                Client *c = need(calloc(1, sizeof *c));
                c->fd = fd; c->born = now(); c->next = clients; clients = c;
            }
        }
        if (p[1].revents) {
            const int fd = accept4(tcp, NULL, NULL, SOCK_CLOEXEC | SOCK_NONBLOCK);
            int strangers = 0;
            for (Line *l = lines; l; l = l->next) strangers += !l->peer;
            if (fd >= 0) { if (strangers < 8) line_new(fd, 0); else close(fd); }
        }
        if (p[2].revents) heard_udp();
        if (p[3].revents) { char junk[4096]; while (recv(net, junk, sizeof junk, 0) > 0) continue; search(); }
        for (int i = 4; i < first_client; i++) if (p[i].revents) line_ready(who[i], p[i].revents);
        for (int i = first_client; i < n; i++) {
            Client *c = who[i];
            if (!p[i].revents || c->over) continue;
            client_ready(c, p[i].revents);
        }
        for (Client *c = clients; c; c = c->next) if (c->raw && c->line && noise_done(&c->line->noise) && c->in.n) {
            for (size_t at = 0; at < c->in.n; at += 16384) send_raw(c->line, DATA, c->in.p + at, c->in.n - at < 16384 ? c->in.n - at : 16384);
            c->in.n = 0;
        }
    }
    guest_gone();
}

int main(int n, char **arg) {
    signal(SIGPIPE, SIG_IGN);
    if (n >= 4 && !strcmp(arg[1], "give")) return give(n - 2, arg + 2);
    if (n == 5 && !strcmp(arg[1], "take")) return take(arg[2], arg[3], arg[4]);
    if (n == 5 && !strcmp(arg[1], "share")) return share(arg + 2);
    sigaction(SIGTERM, &(struct sigaction){.sa_handler = quit}, NULL); sigaction(SIGINT, &(struct sigaction){.sa_handler = quit}, NULL);
    load_ssl();
    read_name();
    load();
    run();
    return 0;
}
