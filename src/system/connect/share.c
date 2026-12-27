/* The loudspeakers and microphones of linked computers, as devices of this one ("pharos-connect share", run by the desktop
 * as the user while somebody is linked).
 *
 * The service says who is there and with which keys; the sound itself goes from here straight to the same program of the
 * other computer, as UDP. One packet: what it is (1 byte), its number (8 bytes, only grows, the nonce), then sealed:
 *   SOUND   for the loudspeakers of the receiver: the block with this number and the one before it, see flow.h
 *   VOICE   what a microphone of the sender hears, in the same form
 *   WISH    1 byte: what the sender wants to have now. Repeated while it lasts, and forgotten when it is no longer heard, so
 *           that no microphone can stay open behind somebody's back.
 * Every device is there as long as the link; it costs something only while an app uses it. Which real loudspeaker and
 * microphone are taken for the others is decided by sound.lua (property "pharos.connect"), never one of these again. */
#define _GNU_SOURCE
#include <arpa/inet.h>
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <poll.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <time.h>
#include <unistd.h>

#include "connect.h"
#include "flow.h"

enum { SOUND = 1, VOICE, WISH, KINDS };
enum { HEAD = 9, PACKET = HEAD + 2 * FLOW_BYTES + 16, AGAIN = 400, FORGOTTEN = 1500, SILENT = 2000 };     /* the last three in ms */

/* ---- PipeWire, as much of it as is needed here */
typedef struct { u32 offset, size; int stride, flags; } Chunk;
typedef struct { u32 type, flags; int64_t fd; u32 map_offset, max; void *data; Chunk *chunk; } Data;
typedef struct { u32 n_metas, n_datas; void *metas; Data *datas; } Spa;
typedef struct { Spa *buffer; void *user; u64 size, wanted, time; } Buffer;
typedef struct { void *link[2]; const void *funcs; void *data; void *removed, *priv; } Hook;
typedef struct { u32 version; void *destroy; void (*state)(void *, int, int, const char *); void *unused[5]; void (*process)(void *); void *rest[3]; } Events;
static struct {
    void (*init)(int *, char ***);
    void *(*loop_new)(const char *, const void *), *(*loop_of)(void *); int (*loop_start)(void *); void (*lock)(void *), (*unlock)(void *);
    void *(*context_new)(void *, void *, size_t), *(*connect)(void *, void *, size_t);
    void *(*properties)(const char *, ...);
    void *(*stream_new)(void *, const char *, void *); void (*listen)(void *, Hook *, const Events *, void *);
    int (*stream_connect)(void *, int, u32, int, const void **, u32); void (*stream_destroy)(void *);
    Buffer *(*take)(void *); int (*give)(void *, Buffer *);
} pw;
static void load_pipewire(void) {
    static const char *const NAME[] = {"pw_init", "pw_thread_loop_new", "pw_thread_loop_get_loop", "pw_thread_loop_start", "pw_thread_loop_lock", "pw_thread_loop_unlock",
        "pw_context_new", "pw_context_connect", "pw_properties_new", "pw_stream_new", "pw_stream_add_listener", "pw_stream_connect", "pw_stream_destroy",
        "pw_stream_dequeue_buffer", "pw_stream_queue_buffer"};
    void *lib = dlopen("libpipewire-0.3.so.0", RTLD_NOW), **at = (void **)&pw;
    _Static_assert(sizeof NAME / sizeof *NAME == sizeof pw / sizeof(void *), "one name for each function");
    for (size_t i = 0; i < sizeof NAME / sizeof *NAME; i++) if (!lib || !(at[i] = dlsym(lib, NAME[i]))) { fprintf(stderr, "PipeWire lacks %s\n", NAME[i]); exit(1); }
}
enum { IN, OUT };                       /* seen from us: IN gets sound from apps or a microphone, OUT plays it */
enum { STREAMING = 3, AUTOCONNECT = 1, MAP_BUFFERS = 4, RT_PROCESS = 16, S16 = 0x103, F32 = 0x11b };
/* two channels, 48000 a second */
static const void *form(u32 samples) {
    static u32 pod[2][36];
    u32 *p = pod[samples == F32], n = 2;
    const u32 plain[][4] = {{1, 3 /* Id */, 1 /* audio */}, {2, 3, 1 /* raw */}, {0x10001, 3, samples}, {0x10003, 4 /* Int */, 48000}, {0x10004, 4, 2}};
    p[n++] = 0x40003; p[n++] = 3;       /* a format, one that may be chosen */
    for (int i = 0; i < 5; i++) { p[n++] = plain[i][0]; p[n++] = 0; p[n++] = 4; p[n++] = plain[i][1]; p[n++] = plain[i][2]; p[n++] = 0; }
    p[0] = (n - 2) * 4; p[1] = 15;      /* an object */
    return p;
}

/* ---- who is there */
typedef struct Peer Peer;
typedef struct {                        /* one stream of PipeWire */
    Peer *peer;
    void *stream;
    Hook hook;
    int kind, running;
    u64 number;                         /* of the next block, and what of it is there already */
    int filled;
    u8 block[2][FLOW_BYTES];
} Pipe;
struct Peer {
    char id[65], name[64];
    struct sockaddr_in at;
    u8 send[32], recv[32];
    int gives, leads, here;             /* once it was there it stays, because its numbers must never begin again */
    Pipe speaker, microphone;           /* its devices, for our apps */
    Pipe player, recorder;              /* its sound on our loudspeakers, our microphone for it */
    Flow sound, voice;
    u64 got[KINDS], wishes, sent, wanted_at, sound_at;
    Peer *next;
};
static Peer *peers;
static void *loop, *core;
static int udp, wake[2], mine;            /* mine: what of ours the others may use */
static char **called;

static void post(Peer *p, int kind, u64 number, const u8 *data, size_t n) {
    u8 packet[PACKET];
    packet[0] = kind;
    for (int i = 0; i < 8; i++) packet[1 + i] = number >> (56 - 8 * i);
    /* each kind counts for itself, so the kind belongs to the nonce */
    cipher(1, p->send, (u64)kind << 56 | number, NULL, 0, data, n, packet + HEAD);
    sendto(udp, packet, HEAD + n + 16, MSG_DONTWAIT, (void *)&p->at, sizeof p->at);
}

/* ---- in the thread of the sound */
static void collect(void *data) {
    Pipe *s = data;
    Buffer *b = pw.take(s->stream);
    if (!b) return;
    const Data *d = b->buffer->datas;
    const u8 *from = (u8 *)d->data + d->chunk->offset;
    for (size_t left = d->data ? d->chunk->size / 4 * 4 : 0; left;) {
        const size_t part = left < (size_t)(FLOW_BYTES - s->filled) ? left : (size_t)(FLOW_BYTES - s->filled);
        memcpy(s->block[0] + s->filled, from, part);
        from += part; left -= part; s->filled += part;
        if (s->filled < FLOW_BYTES) break;
        post(s->peer, s->kind, s->number++, s->block[0], sizeof s->block);
        memcpy(s->block[1], s->block[0], FLOW_BYTES);
        s->filled = 0;
    }
    pw.give(s->stream, b);
}
static int64_t clock_ns(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1000000000ll + t.tv_nsec; }
static void play(void *data) {
    Pipe *s = data;
    Buffer *b = pw.take(s->stream);
    if (!b) return;
    const Data *d = b->buffer->datas;
    u64 n = d->max / 8;
    if (b->wanted && b->wanted < n) n = b->wanted;
    if (d->data) flow_read(s->kind == SOUND ? &s->peer->sound : &s->peer->voice, d->data, n, clock_ns());
    *d->chunk = (Chunk){.size = n * 8, .stride = 8};
    pw.give(s->stream, b);
}

/* ---- the devices */
static void state(void *data, int old, int now_, const char *why) {
    Pipe *s = data;
    if (now_ < 0) { fprintf(stderr, "sound: %s\n", why); exit(1); }
    if (now_ == STREAMING) s->number += FLOW_SKIP;      /* the other side then knows that it begins again */
    s->running = now_ == STREAMING;
    if (s->running != (old == STREAMING) && write(wake[1], "", 1) < 0 && errno != EAGAIN) die("wake");
}
static const Events COLLECT = {.version = 2, .state = state, .process = collect}, PLAY = {.version = 2, .state = state, .process = play};
static void open_pipe(Peer *p, Pipe *s, int kind, int direction, void *properties) {
    *s = (Pipe){.peer = p, .kind = kind, .number = s->number};
    s->stream = need(pw.stream_new(core, p->name, properties));
    pw.listen(s->stream, &s->hook, direction == IN ? &COLLECT : &PLAY, s);
    if (pw.stream_connect(s->stream, direction, ~0u, AUTOCONNECT | MAP_BUFFERS | RT_PROCESS, (const void *[]){form(direction == IN ? S16 : F32)}, 1) < 0) die("stream");
}
static void close_pipe(Pipe *s) { if (s->stream) pw.stream_destroy(s->stream); s->stream = NULL; s->running = 0; }
/* a device that apps can choose. Never the first choice by itself, unless its computer leads */
static void open_device(Peer *p, Pipe *s, int kind, const char *class, const char *what, const char *title) {
    char name[96], text[160];
    snprintf(name, sizeof name, "connect.%.16s.%s", p->id, what); snprintf(text, sizeof text, title, p->name);
    open_pipe(p, s, kind, kind == SOUND ? IN : OUT, pw.properties("media.class", class, "node.name", name, "node.description", text, "node.virtual", "true",
        "node.latency", "256/48000", "priority.session", "1", "priority.driver", "1", "device.icon-name", "computer", "pharos.leads", p->leads ? "true" : "false", NULL));
}
static void open_stream(Peer *p, Pipe *s, int kind, int direction) {
    open_pipe(p, s, kind, direction, pw.properties("media.type", "Audio", "media.category", direction == IN ? "Capture" : "Playback", "node.name", "pharos-connect-stream",
        "application.name", p->name, "node.latency", "256/48000", "pharos.connect", "true", NULL));
}
static void let_go(Peer *p) {
    pw.lock(loop);
    for (int i = 0; i < 4; i++) close_pipe((Pipe *[]){&p->speaker, &p->microphone, &p->player, &p->recorder}[i]);
    pw.unlock(loop);
    p->at.sin_port = 0; p->wanted_at = p->sound_at = p->sent = 0;
}

/* ---- what the service says: share <id> <address> <port> <key> <key> <gives> <leads> <name>, at the end a dot and what is given here */
static void heard(char *text) {
    char id[65], ip[16], keys[2][65];
    int port, gives, leads, at = 0;
    Peer *p;
    if (*text == '.') {
        mine = atoi(text + 1);
        for (p = peers; p; p = p->next) { if (!p->here) let_go(p); p->here = 0; }
        return;
    }
    if (sscanf(text, "share %64s %15s %d %64s %64s %d %d %n", id, ip, &port, keys[0], keys[1], &gives, &leads, &at) != 7 || !at) return;
    for (p = peers; p && strcmp(p->id, id); p = p->next) continue;
    if (!p) { p = need(calloc(1, sizeof *p)); strcpy(p->id, id); p->next = peers; peers = p; }
    u8 send[32], recv[32];
    unhex(send, keys[0], 32); unhex(recv, keys[1], 32);
    const int again = p->leads != leads || strcmp(p->name, text + at);
    pw.lock(loop);
    if (again || !(gives & SPEAKER)) close_pipe(&p->speaker);
    if (again || !(gives & MICROPHONE)) close_pipe(&p->microphone);
    if (memcmp(p->recv, recv, 32)) memset(p->got, 0, sizeof p->got);      /* it has begun anew */
    memcpy(p->send, send, 32); memcpy(p->recv, recv, 32);
    p->at = (struct sockaddr_in){.sin_family = AF_INET, .sin_port = htons(port)}; inet_aton(ip, &p->at.sin_addr);
    p->here = 1; p->gives = gives; p->leads = leads; snprintf(p->name, sizeof p->name, "%s", text + at);
    if (gives & SPEAKER && !p->speaker.stream) open_device(p, &p->speaker, SOUND, "Audio/Sink", "speaker", called[0]);
    if (gives & MICROPHONE && !p->microphone.stream) open_device(p, &p->microphone, VOICE, "Audio/Source", "microphone", called[1]);
    pw.unlock(loop);
}
static void arrived(void) {
    u8 packet[PACKET + 1], plain[PACKET];
    struct sockaddr_in from;
    ssize_t n;
    while ((n = recvfrom(udp, packet, sizeof packet, MSG_DONTWAIT, (void *)&from, &(socklen_t){sizeof from})) > 0) {
        const int kind = packet[0];
        u64 number = 0;
        Peer *p = peers;
        while (p && (p->at.sin_addr.s_addr != from.sin_addr.s_addr || p->at.sin_port != from.sin_port)) p = p->next;
        if (!p || n < HEAD + 17 || kind < SOUND || kind >= KINDS) continue;
        for (int i = 0; i < 8; i++) number = number << 8 | packet[1 + i];
        /* no packet counts twice; sound may overtake itself a little */
        if (number >> 56 || number + (kind == WISH ? 0 : FLOW_BLOCKS / 4) <= p->got[kind] || !cipher(0, p->recv, (u64)kind << 56 | number, NULL, 0, packet + HEAD, n - HEAD, plain)) continue;
        if (number > p->got[kind]) p->got[kind] = number;
        if (kind == WISH) { if (plain[0] & MICROPHONE) p->wanted_at = now(); else p->wanted_at = 0; continue; }
        if (n != PACKET) continue;
        flow_write(kind == SOUND ? &p->sound : &p->voice, number, plain, clock_ns());
        if (kind == SOUND) p->sound_at = now();
    }
}
/* what begins and ends by itself; returns how long there is nothing to do */
static int look(void) {
    const u64 t = now();
    int wait = -1;
    for (Peer *p = peers; p; p = p->next) {
        pw.lock(loop);
        const int plays = mine & SPEAKER && p->sound_at && t < p->sound_at + SILENT, records = mine & MICROPHONE && p->wanted_at && t < p->wanted_at + FORGOTTEN;
        if (plays && !p->player.stream) open_stream(p, &p->player, SOUND, OUT);
        if (!plays) close_pipe(&p->player);
        if (records && !p->recorder.stream) open_stream(p, &p->recorder, VOICE, IN);
        if (!records) close_pipe(&p->recorder);
        const int wants = p->microphone.running;
        pw.unlock(loop);
        static const u8 YES[] = {MICROPHONE}, NO[] = {0};
        if (wants && t >= p->sent + AGAIN) { post(p, WISH, ++p->wishes, YES, 1); p->sent = t; }
        if (!wants && p->sent) { post(p, WISH, ++p->wishes, NO, 1); p->sent = 0; }
        if (wants || plays || records) wait = AGAIN / 2;
    }
    return wait;
}

int share(char **names) {
    char text[1024];
    u8 salt[16];
    static char in[65536];
    size_t have = 0;
    called = names;
    load_ssl(); load_pipewire();
    udp = socket(AF_INET, SOCK_DGRAM | SOCK_CLOEXEC, 0);
    struct sockaddr_in me = {.sin_family = AF_INET};
    if (udp < 0 || bind(udp, (void *)&me, sizeof me) || getsockname(udp, (void *)&me, &(socklen_t){sizeof me}) || pipe2(wake, O_NONBLOCK | O_CLOEXEC)) die("socket");
    setsockopt(udp, IPPROTO_IP, IP_TOS, &(int){0xb8}, sizeof(int)); setsockopt(udp, SOL_SOCKET, SO_PRIORITY, &(int){6}, sizeof(int));     /* like the mouse */
    flow_prepare();
    pw.init(NULL, NULL);
    loop = need(pw.loop_new("share", NULL));
    if (!(core = pw.connect(need(pw.context_new(pw.loop_of(loop), NULL, 0)), NULL, 0)) || pw.loop_start(loop)) die("PipeWire");
    const int service = to_service();
    chance(salt, sizeof salt); hex(in, salt, sizeof salt);
    const int n = snprintf(text, sizeof text, "media %d %s\n", ntohs(me.sin_port), in);
    if (write(service, text, n) != n) die("service");
    for (;;) {
        struct pollfd p[] = {{service, POLLIN, 0}, {udp, POLLIN, 0}, {wake[0], POLLIN, 0}};
        if (poll(p, 3, look()) < 0 && errno != EINTR) die("poll");
        if (p[2].revents) while (read(wake[0], text, sizeof text) > 0) continue;
        if (p[1].revents) arrived();
        if (!p[0].revents) continue;
        const ssize_t k = read(service, in + have, sizeof in - 1 - have);
        if (k <= 0) return 0;           /* the service has ended, or wants us no more */
        have += k; in[have] = 0;
        char *line = in;
        for (char *end; (end = strchr(line, '\n')); line = end + 1) { *end = 0; heard(line); }
        have = strlen(line);
        memmove(in, line, have + 1);
    }
}
