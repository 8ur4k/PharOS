/* PharOS DPI Bypass: gets past filters of internet providers that read the name of a site, without a VPN.
 *
 * The same logic as the DPI Bypass of Lighthouse (github.com/8ur4k). nftables hands the web connections of all users
 * but root to the relay in here, which connects to the real destination itself and sends the first data (the TLS
 * ClientHello, the HTTP request) in a way the filter cannot read; everything after it is copied as it is. DNS
 * questions go out encrypted (DNS over HTTPS). Settings speaks to it through /run/pharos-dpi.sock, in lines:
 *   set <key> <value> | remove <list> <value> | defaults | verify | flush | test <site>
 * and gets the settings and the state back as "<key> <value>" lines with an empty line at the end, whenever they
 * change. When it is switched off and nobody asks, it ends; systemd starts it again when somebody does.
 */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <grp.h>
#include <net/if.h>
#include <ifaddrs.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <poll.h>
#include <signal.h>
#include <stdarg.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/epoll.h>
#include <sys/random.h>
#include <sys/signalfd.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
#include <linux/errqueue.h>
#include <linux/filter.h>
#include <linux/if_arp.h>
#include <linux/if_ether.h>
#include <linux/if_packet.h>
#include <linux/inet_diag.h>
#include <linux/netfilter/nf_conntrack_tuple_common.h>
#include <linux/netfilter/nfnetlink.h>
#include <linux/netfilter/nfnetlink_conntrack.h>
#include <linux/netlink.h>
#include <linux/rtnetlink.h>
#include <linux/sock_diag.h>

typedef uint8_t u8; typedef uint16_t u16; typedef uint32_t u32; typedef uint64_t u64;
#define FOLDER "/var/lib/pharos-dpi"
#define UNIT "pharos-dpi.service"
#define TABLE "inet pharos_dpi"
#define COUNT(a) (sizeof(a) / sizeof *(a))
#define OF(type, member, p) ((type *)((char *)(p) - offsetof(type, member)))

/* ---- the loop: files that wake us, and times */
typedef struct Source { int fd; u32 want; u64 born; void (*ready)(struct Source *, u32); } Source;
typedef struct Timer { u64 due; size_t at; void (*fire)(struct Timer *); } Timer;

static int ep;
static u64 turn;                /* one round of the loop; an event older than the file it speaks of is skipped */
static Timer **heap; static size_t timers, room;
static struct dead { struct dead *next; } *dead;

static void *need(void *p) { if (!p) abort(); return p; }
static u64 now(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1000ull + t.tv_nsec / 1000000; }
/* freed only after the round: events of the same round may still point there */
static void bury(void *p) { struct dead *d = p; d->next = dead; dead = d; }

static void watch(Source *s, u32 want) {
    struct epoll_event e = {.events = want, .data.ptr = s};
    if (s->fd < 0 || s->want == want) return;
    epoll_ctl(ep, !want ? EPOLL_CTL_DEL : s->want ? EPOLL_CTL_MOD : EPOLL_CTL_ADD, s->fd, &e);
    if (!s->want) s->born = turn;
    s->want = want;
}
static void shut(Source *s) { if (s->fd < 0) return; watch(s, 0); close(s->fd); s->fd = -1; }

static void place(size_t i, Timer *t) { heap[i] = t; t->at = i + 1; }
static void sift(size_t i, Timer *t) {
    for (; i && heap[(i - 1) / 2]->due > t->due; i = (i - 1) / 2) place(i, heap[(i - 1) / 2]);
    for (size_t c; (c = 2 * i + 1) < timers; i = c) {
        if (c + 1 < timers && heap[c + 1]->due < heap[c]->due) c++;
        if (heap[c]->due >= t->due) break;
        place(i, heap[c]);
    }
    place(i, t);
}
static void never(Timer *t) {
    const size_t i = t->at - 1;
    if (!t->at) return;
    t->at = 0;
    Timer *last = heap[--timers];
    if (last != t) sift(i, last);
}
static void at(Timer *t, u64 due) {
    never(t);
    t->due = due;
    if (timers == room) heap = need(realloc(heap, (room = room * 2 + 64) * sizeof *heap));
    sift(timers++, t);
}

typedef struct { u8 *p; size_t n, room; } Buf;
static void put(Buf *b, const void *data, size_t n) {
    if (!n) return;
    if (b->n + n > b->room) b->p = need(realloc(b->p, b->room = (b->n + n) * 2));
    memcpy(b->p + b->n, data, n); b->n += n;
}
static void take(Buf *b, size_t n) { b->n -= n; memmove(b->p, b->p + n, b->n); }
static void wipe(Buf *b) { free(b->p); *b = (Buf){0}; }

/* ---- addresses and sockets */
typedef union { struct sockaddr sa; struct sockaddr_in v4; struct sockaddr_in6 v6; struct sockaddr_storage any; } Addr;
static int is4(const Addr *a) { return a->sa.sa_family == AF_INET; }
static socklen_t size_of(const Addr *a) { return is4(a) ? sizeof a->v4 : sizeof a->v6; }
static u8 *ip(const Addr *a) { return is4(a) ? (u8 *)&a->v4.sin_addr : (u8 *)&a->v6.sin6_addr; }
static size_t ip_size(const Addr *a) { return is4(a) ? 4 : 16; }
static u16 port(const Addr *a) { return ntohs(is4(a) ? a->v4.sin_port : a->v6.sin6_port); }
static Addr with_port(Addr a, u16 p) { if (is4(&a)) a.v4.sin_port = htons(p); else a.v6.sin6_port = htons(p); return a; }
static Addr address(int family, const void *bytes, u16 p) {
    Addr a = {0};
    a.sa.sa_family = family;
    memcpy(ip(&a), bytes, ip_size(&a));
    return with_port(a, p);
}
static Addr four(u8 a, u8 b, u8 c, u8 d, u16 p) { return address(AF_INET, (u8[]){a, b, c, d}, p); }
static int loopback(const Addr *a) { return is4(a) ? ip(a)[0] == 127 : IN6_IS_ADDR_LOOPBACK(&a->v6.sin6_addr); }
static int public4(const u8 *i) {
    return !(i[0] == 0 || i[0] == 10 || i[0] == 127 || i[0] >= 224 || (i[0] == 169 && i[1] == 254) || (i[0] == 192 && i[1] == 168)
        || (i[0] == 172 && i[1] >= 16 && i[1] <= 31) || (i[0] == 100 && i[1] >= 64 && i[1] <= 127));
}
static int private(const Addr *a) { return is4(a) ? !public4(ip(a)) : (ip(a)[0] & 0xfe) == 0xfc || (ip(a)[0] == 0xfe && ip(a)[1] >= 0x80); }

static void opt(int fd, int level, int name, int value) { setsockopt(fd, level, name, &value, sizeof value); }
static void hops(int fd, int v4, int n) { opt(fd, v4 ? SOL_IP : SOL_IPV6, v4 ? IP_TTL : IPV6_UNICAST_HOPS, n); }
static void reset(Source *s) {
    if (s->fd >= 0) setsockopt(s->fd, SOL_SOCKET, SO_LINGER, &(struct linger){1, 0}, sizeof(struct linger));
    shut(s);
}
static void stream(int fd) { opt(fd, SOL_TCP, TCP_NODELAY, 1); opt(fd, SOL_SOCKET, SO_KEEPALIVE, 1); }
static int again(void) { return errno == EAGAIN || errno == EINTR; }

/* the addresses of this computer and the interfaces they belong to; read anew when the kernel reports a change */
static struct local { Addr a; char name[IFNAMSIZ]; int cable; } local[64]; static size_t locals;
static const struct local *interface(const Addr *a) {
    for (size_t i = 0; i < locals; i++)
        if (local[i].a.sa.sa_family == a->sa.sa_family && !memcmp(ip(&local[i].a), ip(a), ip_size(a))) return &local[i];
    return NULL;
}
static u32 network(void) {      /* the network we are on, as a number; 0: none */
    struct ifaddrs *all, *i, *l;
    u32 sum = 0;
    locals = 0;
    if (getifaddrs(&all)) return 0;
    for (i = all; i && locals < COUNT(local); i = i->ifa_next) {
        const Addr *a = (Addr *)i->ifa_addr;
        if (!a || (a->sa.sa_family != AF_INET && a->sa.sa_family != AF_INET6) || !(i->ifa_flags & IFF_UP) || (i->ifa_flags & IFF_LOOPBACK)) continue;
        struct local *to = &local[locals++];
        *to = (struct local){.a = address(a->sa.sa_family, ip(a), 0)};
        snprintf(to->name, sizeof to->name, "%s", i->ifa_name);
        for (l = all; l; l = l->ifa_next)       /* Wi-Fi and cables, not tunnels */
            if (l->ifa_addr && l->ifa_addr->sa_family == AF_PACKET && !strcmp(l->ifa_name, i->ifa_name))
                to->cable = ((struct sockaddr_ll *)l->ifa_addr)->sll_hatype == ARPHRD_ETHER;
        if (to->cable && is4(a)) sum = sum * 31 + (a->v4.sin_addr.s_addr ^ if_nametoindex(to->name));
    }
    freeifaddrs(all);
    return sum;
}

/* ---- settings */
enum { ENABLED, BOOT, SELECTED, SPLIT, RECORD, DISORDER, FAKE, AUTOTTL, TTL, BADSEQ, HTTP, HOSTCASE, FALLBACK, EVERY, STRONGALL, QUIC, DNS, PROVIDER, NUMBERS };
static const struct { const char *key; int normal, least, most; } KEYS[NUMBERS] = {
    {"enabled", 0, 0, 1}, {"boot", 1, 0, 1}, {"selected", 0, 0, 1}, {"split", 1, 0, 1}, {"record", 1, 0, 1}, {"disorder", 0, 0, 1},
    {"fake", 0, 0, 1}, {"autottl", 1, 0, 1}, {"ttl", 5, 1, 32}, {"badseq", 0, 0, 1}, {"http", 1, 0, 1}, {"hostcase", 0, 0, 1},
    {"fallback", 1, 0, 1}, {"every", 1, 0, 1}, {"strongall", 0, 0, 1}, {"quic", 1, 0, 1}, {"dns", 1, 0, 1}, {"provider", 0, 0, 4},
};
static const char *const DOH[5][2] = {  /* by address, so that nobody has to be asked where they are */
    {"https://1.1.1.1/dns-query", "https://1.0.0.1/dns-query"}, {"https://8.8.8.8/dns-query", "https://8.8.4.4/dns-query"},
    {"https://9.9.9.9/dns-query", "https://149.112.112.112/dns-query"}, {"https://94.140.14.14/dns-query", "https://94.140.15.15/dns-query"},
    {"https://77.88.8.8/dns-query", "https://77.88.8.1/dns-query"},
};
enum { EXCLUDED, INCLUDED, SITES, LISTS };
static const char *const LIST[LISTS] = {"excluded", "included", "site"};
static int set[NUMBERS];
static char fake_host[256];
static struct { char *name[500]; size_t n; } list[LISTS];

static void normal(void) {
    for (int i = 0; i < NUMBERS; i++) set[i] = KEYS[i].normal;
    strcpy(fake_host, "www.google.com");
    for (int l = 0; l < LISTS; l++) while (list[l].n) free(list[l].name[--list[l].n]);
}
/* "https://www.Site.com/x", "*.site.com", "site.com:443" as a plain name; 0 if it is none */
static int site_name(const char *typed, char out[256]) {
    const char *s = strstr(typed, "://");
    size_t n = 0;
    s = s ? s + 3 : typed;
    while (*s == ' ' || *s == '*' || *s == '.') s++;
    for (; *s && !strchr("/?#: ", *s); s++) {
        const char c = *s >= 'A' && *s <= 'Z' ? *s + 32 : *s;
        if (n > 199 || !((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-' || c == '.')) return 0;
        out[n++] = c;
    }
    while (n && out[n - 1] == '.') n--;
    out[n] = 0;
    return n > 3 && strchr(out, '.');
}
static int on_list(int l, const char *name) {
    for (size_t i = 0; i < list[l].n; i++) if (!strcmp(list[l].name[i], name)) return i + 1;
    return 0;
}
static int listed_site(const char *host) {      /* the site or one it belongs to */
    for (const char *p = host; p; p = strchr(p, '.')) if (on_list(SITES, p += *p == '.')) return 1;
    return 0;
}
static void change(const char *key, const char *value, int remove) {
    char host[256];
    for (int i = 0; i < NUMBERS; i++) if (!strcmp(key, KEYS[i].key)) {
        const int v = atoi(value);
        set[i] = v < KEYS[i].least ? KEYS[i].least : v > KEYS[i].most ? KEYS[i].most : v;
    }
    if (!strcmp(key, "fakehost") && site_name(value, host)) strcpy(fake_host, host);
    for (int l = 0; l < LISTS; l++) if (!strcmp(key, LIST[l])) {
        if (l == SITES) { if (!site_name(value, host)) return; value = host; }
        const int is = on_list(l, value);
        if (remove && is) { free(list[l].name[is - 1]); list[l].name[is - 1] = list[l].name[--list[l].n]; }
        else if (!remove && !is && *value && strlen(value) < 200 && list[l].n < COUNT(list[l].name)) list[l].name[list[l].n++] = need(strdup(value));
    }
}
static void say(Buf *b, const char *format, ...) __attribute__((format(printf, 2, 3)));
static void say(Buf *b, const char *format, ...) {
    char line[1024];
    va_list args;
    va_start(args, format);
    const int n = vsnprintf(line, sizeof line, format, args);
    va_end(args);
    put(b, line, n < (int)sizeof line ? n : (int)sizeof line - 1);
}
static void settings(Buf *b) {
    for (int i = 0; i < NUMBERS; i++) say(b, "%s %d\n", KEYS[i].key, set[i]);
    say(b, "fakehost %s\n", fake_host);
    for (int l = 0; l < LISTS; l++) for (size_t i = 0; i < list[l].n; i++) say(b, "%s %s\n", LIST[l], list[l].name[i]);
}
static void keep(const char *name, Buf *b) {    /* whole or not at all */
    char path[256], fresh[256];
    snprintf(path, sizeof path, FOLDER "/%s", name); snprintf(fresh, sizeof fresh, "%s.new", path);
    const int fd = open(fresh, O_CREAT | O_TRUNC | O_WRONLY | O_CLOEXEC, 0644);
    if (fd < 0 || write(fd, b->p, b->n) != (ssize_t)b->n || fsync(fd) || rename(fresh, path)) fprintf(stderr, "%s cannot be written: %m\n", path);
    if (fd >= 0) close(fd);
    wipe(b);
}

/* ---- other programs, and our own work that has to wait */
static int run(const char *const *args, const char *input) {
    int in[2], status = -1;
    if (pipe2(in, O_CLOEXEC)) return -1;
    const pid_t child = fork();
    if (!child) {
        dup2(in[0], 0);
        if (!input) dup2(open("/dev/null", O_WRONLY), 1), dup2(1, 2);
        execv(args[0], (char *const *)args);
        _exit(127);
    }
    if (input && write(in[1], input, strlen(input)) < 0) fprintf(stderr, "%s: %m\n", args[0]);
    close(in[0]); close(in[1]);
    if (child > 0) waitpid(child, &status, 0);
    return status;
}
typedef struct { Source out; pid_t pid; Buf said; void (*done)(const char *); } Job;
static int jobs;
static void job_ready(Source *s, u32 e) {
    Job *j = OF(Job, out, s);
    char part[512];
    const ssize_t n = read(s->fd, part, sizeof part);
    (void)e;
    if (n > 0) { put(&j->said, part, n); return; }
    if (n < 0 && again()) return;
    shut(s); waitpid(j->pid, NULL, 0); jobs--;
    put(&j->said, "", 1);
    j->done((char *)j->said.p);
    wipe(&j->said); bury(j);
}
static void job(void (*work)(const char *), const char *about, void (*done)(const char *)) {
    int out[2];
    if (pipe2(out, O_CLOEXEC)) return;
    Job *j = need(calloc(1, sizeof *j));
    j->pid = fork();
    if (!j->pid) {
        sigset_t none;
        sigemptyset(&none); sigprocmask(SIG_SETMASK, &none, NULL);
        dup2(out[1], 1); close_range(3, ~0u, 0);        /* no connection may live longer because of us */
        work(about);
        fflush(stdout); _exit(0);
    }
    close(out[1]);
    j->out = (Source){.fd = out[0], .ready = job_ready}; j->done = done; jobs++;
    watch(&j->out, EPOLLIN);
}
static void nothing(const char *said) { (void)said; }
static void caches(const char *about) { (void)about; execl("/usr/bin/resolvectl", "resolvectl", "flush-caches", NULL); }
static void starting(const char *how) { execl("/usr/bin/systemctl", "systemctl", "-q", how, UNIT, NULL); }

static void remember(void) {
    Buf b = {0};
    settings(&b);
    keep("settings", &b);
    if (set[BOOT] == !!access("/etc/systemd/system/multi-user.target.wants/" UNIT, F_OK)) job(starting, set[BOOT] ? "enable" : "disable", nothing);
}

/* ---- netlink: where a connection was going, and whose it is */
typedef struct { struct nlmsghdr h; u8 body[1024]; } Message;
static struct nlattr *attribute(Message *m, int type, const void *data, size_t n) {
    struct nlattr *a = (struct nlattr *)((u8 *)m + NLMSG_ALIGN(m->h.nlmsg_len));
    a->nla_type = type; a->nla_len = NLA_HDRLEN + n;
    if (n) memcpy((u8 *)a + NLA_HDRLEN, data, n);
    m->h.nlmsg_len = NLMSG_ALIGN(m->h.nlmsg_len) + NLA_ALIGN(a->nla_len);
    return a;
}
static void close_nest(Message *m, struct nlattr *a) { a->nla_len = (u8 *)m + m->h.nlmsg_len - (u8 *)a; }
static const struct nlattr *look(const void *from, size_t n, int type) {
    for (const struct nlattr *a = from; n >= NLA_HDRLEN && a->nla_len >= NLA_HDRLEN && a->nla_len <= n; ) {
        if ((a->nla_type & NLA_TYPE_MASK) == type) return a;
        const size_t step = NLA_ALIGN(a->nla_len);
        if (step >= n) break;
        n -= step; a = (const struct nlattr *)((const u8 *)a + step);
    }
    return NULL;
}
static const struct nlattr *inside(const struct nlattr *a, int type) { return a ? look((const u8 *)a + NLA_HDRLEN, a->nla_len - NLA_HDRLEN, type) : NULL; }
static const void *value(const struct nlattr *a) { return (const u8 *)a + NLA_HDRLEN; }
/* the kernel answers these before send() returns */
static int ask(int protocol, Message *m) {
    static int fds[32];
    int *fd = &fds[protocol];
    if (!*fd) *fd = socket(AF_NETLINK, SOCK_RAW | SOCK_CLOEXEC | SOCK_NONBLOCK, protocol);
    m->h.nlmsg_flags = NLM_F_REQUEST;
    if (send(*fd, m, m->h.nlmsg_len, 0) < 0) return 0;
    const ssize_t n = recv(*fd, m, sizeof *m, 0);
    return n >= (ssize_t)sizeof m->h && m->h.nlmsg_type != NLMSG_ERROR && m->h.nlmsg_len <= n;
}

/* UDP has no SO_ORIGINAL_DST: the table of connections is asked, by the way the answer will take */
static int sent_to(const Addr *client, const Addr *here, Addr *out) {
    const int v4 = is4(client), src = v4 ? CTA_IP_V4_SRC : CTA_IP_V6_SRC, dst = v4 ? CTA_IP_V4_DST : CTA_IP_V6_DST;
    const u8 udp = IPPROTO_UDP;
    const u16 from = htons(port(here)), to = htons(port(client));
    Message m = {.h = {.nlmsg_len = NLMSG_LENGTH(sizeof(struct nfgenmsg)), .nlmsg_type = NFNL_SUBSYS_CTNETLINK << 8 | IPCTNL_MSG_CT_GET}};
    *(struct nfgenmsg *)NLMSG_DATA(&m.h) = (struct nfgenmsg){.nfgen_family = client->sa.sa_family};
    struct nlattr *reply = attribute(&m, CTA_TUPLE_REPLY | NLA_F_NESTED, NULL, 0), *part = attribute(&m, CTA_TUPLE_IP | NLA_F_NESTED, NULL, 0);
    attribute(&m, src, ip(here), ip_size(here)); attribute(&m, dst, ip(client), ip_size(client)); close_nest(&m, part);
    part = attribute(&m, CTA_TUPLE_PROTO | NLA_F_NESTED, NULL, 0);
    attribute(&m, CTA_PROTO_NUM, &udp, 1); attribute(&m, CTA_PROTO_SRC_PORT, &from, 2); attribute(&m, CTA_PROTO_DST_PORT, &to, 2);
    close_nest(&m, part); close_nest(&m, reply);
    if (!ask(NETLINK_NETFILTER, &m)) return 0;
    const size_t head = NLMSG_SPACE(sizeof(struct nfgenmsg));
    const struct nlattr *orig = look((u8 *)&m + head, m.h.nlmsg_len - head, CTA_TUPLE_ORIG);
    const struct nlattr *there = inside(inside(orig, CTA_TUPLE_IP), dst), *p = inside(inside(orig, CTA_TUPLE_PROTO), CTA_PROTO_DST_PORT);
    if (!there || !p) return 0;
    *out = address(client->sa.sa_family, value(there), ntohs(*(u16 *)value(p)));
    if (!v4 && IN6_IS_ADDR_LINKLOCAL(&out->v6.sin6_addr)) {
        const struct local *i = interface(client);
        out->v6.sin6_scope_id = i ? if_nametoindex(i->name) : 0;
    }
    return !loopback(out);
}

/* The app behind a connection: the desktop starts every app in a control group with its id in the name, and all
   helper processes stay in it. "app-gnome-org.gnome.Epiphany-123.scope", "app-flatpak-com.discordapp.Discord-7.scope",
   "dbus-:1.2-org.gnome.Software@0.service"; anything else goes by the name of its service. */
static void app_of(const Addr *from, const Addr *to, char out[200]) {
    Message m = {.h = {.nlmsg_len = NLMSG_LENGTH(sizeof(struct inet_diag_req_v2)), .nlmsg_type = SOCK_DIAG_BY_FAMILY}};
    struct inet_diag_req_v2 *q = NLMSG_DATA(&m.h);
    struct { struct file_handle h; u64 id; } group = {.h = {.handle_bytes = 8, .handle_type = 0xfe}};
    char path[4096], link[64];
    static int groups;
    *q = (struct inet_diag_req_v2){.sdiag_family = from->sa.sa_family, .sdiag_protocol = IPPROTO_TCP, .idiag_states = ~0u,
        .id = {.idiag_sport = htons(port(from)), .idiag_dport = htons(port(to)), .idiag_cookie = {INET_DIAG_NOCOOKIE, INET_DIAG_NOCOOKIE}}};
    memcpy(q->id.idiag_src, ip(from), ip_size(from)); memcpy(q->id.idiag_dst, ip(to), ip_size(to));
    strcpy(out, "?");
    if (!ask(NETLINK_SOCK_DIAG, &m)) return;
    const size_t head = NLMSG_SPACE(sizeof(struct inet_diag_msg));
    const struct nlattr *id = m.h.nlmsg_len > head ? look((u8 *)&m + head, m.h.nlmsg_len - head, INET_DIAG_CGROUP_ID) : NULL;
    if (!id) return;
    memcpy(group.h.f_handle, value(id), 8);
    if (!groups) groups = open("/sys/fs/cgroup", O_RDONLY | O_DIRECTORY | O_CLOEXEC);
    const int fd = open_by_handle_at(groups, &group.h, O_PATH | O_CLOEXEC);
    if (fd < 0) return;
    snprintf(link, sizeof link, "/proc/self/fd/%d", fd);
    const ssize_t n = readlink(link, path, sizeof path - 1);
    close(fd);
    if (n <= 0) return;
    path[n] = 0;
    char *name = strrchr(path, '/') + 1, *app = NULL, *end;
    for (char *p = path; (p = strchr(p, '/')); ) if (!strncmp(++p, "app-", 4) || !strncmp(p, "dbus-", 5)) app = p;
    if (app && !strncmp(app, "app-", 4) && strstr(app, ".slice")) app = NULL;   /* only a folder of apps */
    if (app) { name = app; if ((end = strchr(name, '/'))) *end = 0; }
    if ((end = strrchr(name, '.'))) {
        const int scope = !strcmp(end, ".scope");
        *end = 0;
        if (scope && app && (end = strrchr(name, '-'))) *end = 0;
    }
    if ((end = strchr(name, '@'))) *end = 0;
    if (app && (end = strrchr(name, '-'))) name = end + 1;
    size_t to_ = 0;
    for (; *name && to_ < 199; name++) {
        unsigned c = (u8)*name;
        if (c == '\\' && name[1] == 'x' && sscanf(name + 2, "%2x", &c) == 1) name += 3;
        out[to_++] = c > 32 && c != 127 ? c : '_';
    }
    out[to_] = 0;
}

/* ---- how far the filter and the servers are, for the fake ClientHello: it must pass the filter and die before the
   server. The filter sits right behind the line: the first router with a public address, one further is enough. The
   answer of a server tells how far it is at most; that only ever lowers the number. */
enum { HOPS = 12 };
static Source answers4 = {.fd = -1}, answers6 = {.fd = -1};
static struct { u64 who; int ttl; } seen[4096];
static struct { Source s; int silent; u8 router[4]; } probe[HOPS + 1];
static int edge, steps;         /* what reaches just past the first public router; 0: not known */
static u32 here;
static Timer measuring;
static const u8 TARGET[2][4] = {{1, 1, 1, 1}, {8, 8, 8, 8}};

static u64 who(const u8 *address_, size_t n, u16 there, u16 ours) {
    u64 h = 14695981039346656037ull ^ ((u64)there << 16 | ours);
    for (size_t i = 0; i < n; i++) h = (h ^ address_[i]) * 1099511628211ull;
    return h | 1;
}
static void answer_ready(Source *s, u32 e) {
    u8 p[128];
    struct sockaddr_ll from;
    ssize_t n;
    (void)e;
    while (n = recvfrom(s->fd, p, sizeof p, 0, (struct sockaddr *)&from, &(socklen_t){sizeof from}), n > 0) {
        const int v4 = s == &answers4;
        const u8 *t = p + (v4 ? (p[0] & 15) * 4 : 40);
        if (from.sll_pkttype != PACKET_HOST || from.sll_hatype != ARPHRD_ETHER || t + 4 > p + n) continue;
        const u64 w = v4 ? who(p + 12, 4, t[0] << 8 | t[1], t[2] << 8 | t[3]) : who(p + 8, 16, t[0] << 8 | t[1], t[2] << 8 | t[3]);
        seen[w % COUNT(seen)].who = w; seen[w % COUNT(seen)].ttl = p[v4 ? 8 : 7];
    }
}
static void listen_answers(Source *s, int protocol, struct sock_filter *code, size_t n) {
    s->ready = answer_ready;
    s->fd = socket(AF_PACKET, SOCK_DGRAM | SOCK_CLOEXEC | SOCK_NONBLOCK, 0);
    setsockopt(s->fd, SOL_SOCKET, SO_ATTACH_FILTER, &(struct sock_fprog){n, code}, sizeof(struct sock_fprog));
    bind(s->fd, (struct sockaddr *)&(struct sockaddr_ll){.sll_family = AF_PACKET, .sll_protocol = htons(protocol)}, sizeof(struct sockaddr_ll));
    watch(s, EPOLLIN);
}
static void answers(int on) {   /* only the SYN-ACKs that come in; the kernel sorts them out */
    struct sock_filter v4[] = {
        BPF_STMT(BPF_LD | BPF_B | BPF_ABS, 9), BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, IPPROTO_TCP, 0, 5),
        BPF_STMT(BPF_LDX | BPF_B | BPF_MSH, 0), BPF_STMT(BPF_LD | BPF_B | BPF_IND, 13), BPF_STMT(BPF_ALU | BPF_AND | BPF_K, 0x12),
        BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, 0x12, 0, 1), BPF_STMT(BPF_RET | BPF_K, 128), BPF_STMT(BPF_RET | BPF_K, 0),
    }, v6[] = {
        BPF_STMT(BPF_LD | BPF_B | BPF_ABS, 6), BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, IPPROTO_TCP, 0, 4),
        BPF_STMT(BPF_LD | BPF_B | BPF_ABS, 53), BPF_STMT(BPF_ALU | BPF_AND | BPF_K, 0x12),
        BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, 0x12, 0, 1), BPF_STMT(BPF_RET | BPF_K, 128), BPF_STMT(BPF_RET | BPF_K, 0),
    };
    if (!on) { shut(&answers4); shut(&answers6); return; }
    if (answers4.fd >= 0) return;
    listen_answers(&answers4, ETH_P_IP, v4, COUNT(v4)); listen_answers(&answers6, ETH_P_IPV6, v6, COUNT(v6));
}
/* the way to this server allows at most this TTL; -1: not known, 0: it is too near */
static int below(const Addr *ours, const Addr *server) {
    const u64 w = who(ip(server), ip_size(server), port(server), port(ours));
    answer_ready(is4(server) ? &answers4 : &answers6, 0);
    const int ttl = seen[w % COUNT(seen)].ttl;
    if (seen[w % COUNT(seen)].who != w || !ttl) return -1;
    const int routers = (ttl <= 64 ? 64 : ttl <= 128 ? 128 : 255) - ttl;
    const int margin = routers / 4 < 1 ? 1 : routers / 4 > 4 ? 4 : routers / 4;
    return routers - margin >= 2 ? routers - margin : 0;
}
static void router_ready(Source *s, u32 e) {
    u8 control[512], byte;
    struct iovec v = {&byte, 1};
    struct msghdr m = {.msg_iov = &v, .msg_iovlen = 1, .msg_control = control, .msg_controllen = sizeof control};
    (void)e;
    if (recvmsg(s->fd, &m, MSG_ERRQUEUE | MSG_DONTWAIT) < 0) { recv(s->fd, &byte, 1, MSG_DONTWAIT); return; }
    for (struct cmsghdr *c = CMSG_FIRSTHDR(&m); c; c = CMSG_NXTHDR(&m, c)) {
        struct sock_extended_err *err = (struct sock_extended_err *)CMSG_DATA(c);
        if (c->cmsg_level != SOL_IP || c->cmsg_type != IP_RECVERR || err->ee_origin != SO_EE_ORIGIN_ICMP) continue;
        const int h = OF(typeof(*probe), s, s) - probe;
        memcpy(probe[h].router, &((struct sockaddr_in *)SO_EE_OFFENDER(err))->sin_addr, 4);
        probe[h].silent = 0;
    }
}
static void measure(Timer *t) { /* a traceroute with all distances at once; who is silent is asked twice */
    const int step = steps++;
    if (step && step % 2 == 0) for (int h = 1; h <= HOPS; h++) {
        if (!edge && !probe[h].silent && public4(probe[h].router)) edge = h + 1;
        shut(&probe[h].s);
    }
    if (edge || step == 4) return;
    if (step % 2 == 0) for (int h = 1; h <= HOPS; h++) {
        const Addr a = address(AF_INET, TARGET[step / 2], 33434 + h);
        probe[h].s = (Source){.fd = socket(AF_INET, SOCK_DGRAM | SOCK_CLOEXEC | SOCK_NONBLOCK, 0), .ready = router_ready};
        probe[h].silent = 1;
        hops(probe[h].s.fd, 1, h); opt(probe[h].s.fd, SOL_IP, IP_RECVERR, 1);
        connect(probe[h].s.fd, &a.sa, size_of(&a));
        watch(&probe[h].s, EPOLLERR);
    }
    for (int h = 1; h <= HOPS; h++) if (probe[h].silent) send(probe[h].s.fd, "", 1, 0);
    at(t, now() + 1000);
}

/* ---- the first data of a connection */
enum { M_SPLIT = 1, M_RECORD = 2, M_DISORDER = 4, M_FAKE = 8, M_MEASURED = 16, M_HTTP = 32, M_HOST = 64 };
enum { PLAIN_ = 0, TLS_ = 31, HTTP_ = 96 };        /* what a connection speaks, and the methods that matter for it */

static size_t record_size(const u8 *b, size_t n) { return n >= 5 && b[0] == 0x16 ? 5 + (b[3] << 8 | b[4]) : 0; }
static int is_hello(const u8 *b, size_t n) { const size_t r = record_size(b, n); return r >= 9 && n >= r && b[1] == 3 && b[5] == 1; }
/* where the name of the site stands in a ClientHello */
static size_t server_name(const u8 *b, size_t n, size_t *size) {
    const size_t end = n < record_size(b, n) ? n : record_size(b, n);
    size_t p = 9 + 2 + 32;
#define TWO(i) ((i) + 1 < end ? (size_t)(b[i] << 8 | b[(i) + 1]) : end)
    if (p >= end) return 0;
    p += 1 + b[p];              /* session */
    p += 2 + TWO(p);            /* ciphers */
    if (p >= end) return 0;
    p += 1 + b[p];              /* compression */
    size_t last = p + 2 + TWO(p);
    if (last > end) last = end;
    for (p += 2; p + 4 <= last; p += 4 + TWO(p + 2)) {
        if (TWO(p)) continue;
        const size_t name = p + 9;
        if (name > last || b[p + 6] || !(*size = TWO(p + 7)) || name + *size > last) return 0;
        return name;
    }
#undef TWO
    return 0;
}
static int is_http(const u8 *b, size_t n) {
    static const char *const M[] = {"GET ", "POST ", "HEAD ", "PUT ", "OPTIONS ", "DELETE ", "PATCH ", "CONNECT "};
    for (size_t i = 0; i < COUNT(M); i++) if (n >= strlen(M[i]) && !memcmp(b, M[i], strlen(M[i]))) return 1;
    return 0;
}
/* the value of the Host line; *line is where the line begins */
static size_t host_line(const u8 *b, size_t n, size_t *line, size_t *size) {
    if (!is_http(b, n)) return 0;
    if (n > 16384) n = 16384;
    for (size_t i = 0; i + 7 < n; i++) if (b[i] == 13 && b[i + 1] == 10) {
        if (b[i + 2] == 13) return 0;
        if (strncasecmp((char *)b + i + 2, "host:", 5)) continue;
        size_t v = i + 7, e;
        while (v < n && (b[v] == ' ' || b[v] == 9)) v++;
        for (e = v; e < n && b[e] != 13; ) e++;
        *line = i + 2; *size = e - v;
        return e > v ? v : 0;
    }
    return 0;
}
static void host_of(const Buf *b, int kind, char out[256]) {
    size_t size = 0, line, at_ = kind == TLS_ ? is_hello(b->p, b->n) ? server_name(b->p, b->n, &size) : 0 : kind == HTTP_ ? host_line(b->p, b->n, &line, &size) : 0, n = 0;
    for (; at_ && n < size && n < 255; n++) {
        const u8 c = b->p[at_ + n];
        if (kind == HTTP_ && c == ':') break;
        out[n] = c >= 'A' && c <= 'Z' ? c + 32 : c > 32 && c < 127 ? c : '?';
    }
    out[n] = 0;
}

/* Cuts the first data. Returns the places of the cuts in order, and what was done. */
static int plan(Buf *b, int kind, int methods, size_t cuts[3], char done[64]) {
    int n = 0;
    size_t size, line;
    if (kind == TLS_ && is_hello(b->p, b->n)) {
        const size_t whole = record_size(b->p, b->n), name = server_name(b->p, b->n, &size);
        const size_t middle = name ? name + (size > 1 ? size / 2 : 1) : (whole - 1 < 45 ? whole - 1 : 45);
        if (methods & M_SPLIT) cuts[n++] = 1;   /* a single first byte cannot even be recognised as TLS */
        if (methods & (M_RECORD | M_SPLIT)) cuts[n++] = middle;
        if (methods & M_RECORD) {               /* two records; the first ends inside the name */
            const size_t first = middle - 5, rest = whole - middle;
            const u8 head[5] = {0x16, b->p[1], b->p[2], rest >> 8, rest};
            put(b, head, 5);
            memmove(b->p + middle + 5, b->p + middle, b->n - 5 - middle);
            memcpy(b->p + middle, head, 5);
            b->p[3] = first >> 8; b->p[4] = first;
            strcat(done, "+record");
        }
        if (methods & M_SPLIT) strcat(done, "+split");
        if (methods & M_DISORDER && n) strcat(done, "+disorder");
    }
    size_t v = kind == HTTP_ ? host_line(b->p, b->n, &line, &size) : 0;
    if (v) {
        if (methods & M_HOST) {                 /* "hoSt:" without the space */
            memcpy(b->p + line, "hoSt", 4);
            if (b->p[line + 5] == ' ') { memmove(b->p + line + 5, b->p + line + 6, b->n - line - 6); b->n--; v--; }
            strcat(done, "+host");
        }
        if (methods & M_HTTP) { cuts[n++] = 2; cuts[n++] = v + (size > 1 ? size / 2 : 1); strcat(done, "+split"); }
    }
    return n;
}

/* a ClientHello as browsers send it, for another site */
static void hello(Buf *b, const char *host) {
    const size_t n = strlen(host);
    u8 chance[96];
    getrandom(chance, sizeof chance, 0);
#define ADD(...) put(b, (const u8[]){__VA_ARGS__}, sizeof((const u8[]){__VA_ARGS__}))
#define SIZE(at_, bytes) do { const size_t s_ = b->n - (at_) - (bytes); for (int i_ = 0; i_ < (bytes); i_++) b->p[(at_) + i_] = s_ >> 8 * ((bytes) - 1 - i_); } while (0)
    ADD(0x16, 3, 1, 0, 0, 1, 0, 0, 0, 3, 3); put(b, chance, 32); ADD(32); put(b, chance + 32, 32);
    ADD(0, 30, 0x13, 1, 0x13, 2, 0x13, 3, 0xc0, 0x2b, 0xc0, 0x2f, 0xc0, 0x2c, 0xc0, 0x30, 0xcc, 0xa9, 0xcc, 0xa8, 0xc0, 0x13, 0xc0, 0x14, 0, 0x9c, 0, 0x9d, 0, 0x2f, 0, 0x35);
    ADD(1, 0);
    const size_t extensions = b->n;
    ADD(0, 0, 0, 0, (n + 5) >> 8, n + 5, (n + 3) >> 8, n + 3, 0, n >> 8, n); put(b, host, n);
    ADD(0, 0x17, 0, 0, 0xff, 1, 0, 1, 0);
    ADD(0, 0x0a, 0, 10, 0, 8, 0, 0x1d, 0, 0x17, 0, 0x18, 0, 0x19, 0, 0x0b, 0, 2, 1, 0, 0, 0x23, 0, 0);
    ADD(0, 0x10, 0, 14, 0, 12, 2, 'h', '2', 8, 'h', 't', 't', 'p', '/', '1', '.', '1', 0, 5, 0, 5, 1, 0, 0, 0, 0);
    ADD(0, 0x0d, 0, 18, 0, 16, 4, 3, 8, 4, 4, 1, 5, 3, 8, 5, 5, 1, 8, 6, 6, 1);
    ADD(0, 0x33, 0, 38, 0, 36, 0, 0x1d, 0, 32); put(b, chance + 64, 32);
    ADD(0, 0x2d, 0, 2, 1, 1, 0, 0x2b, 0, 5, 4, 3, 4, 3, 3);
    SIZE(extensions, 2); SIZE(6, 3); SIZE(3, 2);
#undef SIZE
#undef ADD
}

/* Sends data that the server expects next, but which never arrives there: written by hand into the connection. */
static int inject(int fd, const struct local *through, const Buf *data, int ttl) {
    Addr from, to;
    u32 sequence[2] = {0}, sum = 0;
    const int queues[2] = {TCP_SEND_QUEUE, TCP_RECV_QUEUE};
    int fail = getsockname(fd, &from.sa, &(socklen_t){sizeof from}) || getpeername(fd, &to.sa, &(socklen_t){sizeof to});
    opt(fd, SOL_TCP, TCP_REPAIR, 1);
    for (int i = 0; i < 2; i++) {
        opt(fd, SOL_TCP, TCP_REPAIR_QUEUE, queues[i]);
        fail |= getsockopt(fd, SOL_TCP, TCP_QUEUE_SEQ, &sequence[i], &(socklen_t){4});
    }
    opt(fd, SOL_TCP, TCP_REPAIR, -1);           /* back to normal without telling the server */
    if (fail) return 0;
    if (set[BADSEQ]) sequence[0] -= 10000;

    const size_t n = sizeof(struct tcphdr) + data->n;
    u8 packet[n + 1];
    struct tcphdr *t = memset(packet, 0, sizeof packet);
    t->source = htons(port(&from)); t->dest = htons(port(&to));
    t->seq = htonl(sequence[0]); t->ack_seq = htonl(sequence[1]);
    t->doff = 5; t->psh = t->ack = 1; t->window = htons(2052);
    memcpy(packet + sizeof *t, data->p, data->n);
    sum = IPPROTO_TCP + n;
    for (size_t i = 0; i < ip_size(&from); i += 2) sum += (ip(&from)[i] << 8 | ip(&from)[i + 1]) + (ip(&to)[i] << 8 | ip(&to)[i + 1]);
    for (size_t i = 0; i < n; i += 2) sum += packet[i] << 8 | packet[i + 1];
    while (sum >> 16) sum = (sum & 0xffff) + (sum >> 16);
    t->check = htons(~sum);

    const int raw = socket(from.sa.sa_family, SOCK_RAW | SOCK_CLOEXEC, IPPROTO_TCP);
    if (raw < 0) return 0;
    hops(raw, is4(&from), ttl);
    if (is4(&from)) opt(raw, SOL_IP, IP_MTU_DISCOVER, IP_PMTUDISC_DO);
    if (through) setsockopt(raw, SOL_SOCKET, SO_BINDTODEVICE, through->name, strlen(through->name));
    from = with_port(from, 0); to = with_port(to, 0);
    bind(raw, &from.sa, size_of(&from));
    const int sent = sendto(raw, packet, n, 0, &to.sa, size_of(&to)) == (ssize_t)n;
    close(raw);
    return sent;
}

/* ---- the relay */
enum { CLIENT, SERVER };
typedef struct Conn {
    struct Conn *next, **self;
    Source side[2]; Timer timer; Addr peer, dst; const struct local *through;
    Buf first, flight, after, out[2];           /* waiting to be sent; first data and what followed, for another try; out[to] */
    int kind, methods, tries[8], n_tries, attempt, apply;
    int connecting, connected, unbound, sent, chosen, retryable, waited, eof[2], ended[2], recorded, dead;
    u64 began, first_at, sent_at, down;
    char app[200], host[256], done[64];
} Conn;
enum { MAX_CONNS = 12000, KEEP = 64 * 1024, ANSWER = 4000 };

static Conn *conns; static int n_conns;
static struct { u64 total, treated, untouched, up, down, retries, wins; int fake_sent, fake_failed; } sum;
static u8 outcome[65536];       /* by the port of the app: 1 seen, 2 without destination, 4 the server was reached */
static u8 scratch[256 * 1024];

/* What worked for a site after the usual way had failed (for an hour), and sites where nothing did (ten minutes). */
static struct { char host[256]; int methods; u64 until; } learned[1024];
static typeof(*learned) *lesson(const char *host) {
    const size_t h = who((const u8 *)host, strlen(host), 0, 0) % COUNT(learned);
    return &learned[h];
}
static void learn(const char *host, int methods, u64 for_) {
    typeof(*learned) *l = lesson(host);
    strcpy(l->host, host); l->methods = methods; l->until = now() + for_;
}

static struct { u64 time; char app[200], host[256], done[64]; } recent[14]; static size_t n_recent;
static struct { char app[200]; u64 n, treated, last; } apps[64];
static void record(Conn *c) {
    size_t to = 0;
    if (c->recorded || !c->sent) return;
    c->recorded = 1;
    for (size_t i = 0; i < COUNT(apps); i++) {  /* its own line, a free one, or the one unused for longest */
        if (!strcmp(apps[i].app, c->app)) { to = i; break; }
        if (apps[i].last < apps[to].last) to = i;
    }
    if (strcmp(apps[to].app, c->app)) { memset(&apps[to], 0, sizeof *apps); strcpy(apps[to].app, c->app); }
    apps[to].n++; apps[to].treated += !!*c->done; apps[to].last = now() + 1;
    if (!*c->host) return;
    memmove(recent + 1, recent, sizeof recent - sizeof *recent);
    if (n_recent < COUNT(recent)) n_recent++;
    recent->time = time(NULL);
    strcpy(recent->app, c->app); strcpy(recent->host, c->host); strcpy(recent->done, *c->done ? c->done + 1 : "-");
}

static void end(Conn *c, int hard) {
    if (c->dead) return;
    c->dead = 1;
    record(c);
    never(&c->timer);
    for (int i = 0; i < 2; i++) { if (hard) reset(&c->side[i]); else shut(&c->side[i]); wipe(&c->out[i]); }
    wipe(&c->first); wipe(&c->flight); wipe(&c->after);
    if ((*c->self = c->next)) c->next->self = c->self;
    n_conns--;
    bury(c);
}

/* The ways to send the first data, in the order they are tried when the server side dies before it answers. A listed
   site starts with the chosen methods, any other with the light one that no server notices, with a measured fake
   before it; the others follow. */
static void ways(Conn *c, int strong) {
    const int mask = c->kind, base = set[SPLIT] * M_SPLIT | set[RECORD] * M_RECORD | set[DISORDER] * M_DISORDER | set[FAKE] * M_FAKE
        | set[HTTP] * M_HTTP | set[HOSTCASE] * M_HOST, light = base & (M_SPLIT | M_HTTP);
    int all[12], n = 0;
    if (!strong) {
        if (mask == TLS_ && set[EVERY] && edge) { all[n++] = light | M_FAKE | M_MEASURED; all[n++] = light; all[n++] = 0; }
        else all[n++] = light;
    }
    all[n++] = base;
    if (mask == TLS_) { all[n++] = M_SPLIT | M_RECORD; all[n++] = M_SPLIT | M_RECORD | M_DISORDER; all[n++] = M_SPLIT | M_RECORD | M_FAKE; }
    else all[n++] = M_HTTP | M_HOST;
    all[n++] = light; all[n++] = 0;
    c->n_tries = 0;
    for (int i = 0, k; i < n; i++) {
        for (k = 0; k < c->n_tries && c->tries[k] != (all[i] & mask); k++);
        if (k == c->n_tries && k < (int)COUNT(c->tries)) c->tries[c->n_tries++] = all[i] & mask;
    }
}
static void choose(Conn *c) {
    host_of(&c->first, c->kind, c->host);
    c->chosen = 1;
    if (!c->apply || c->kind == PLAIN_) return;
    ways(c, set[STRONGALL] || (*c->host && listed_site(c->host)));
    c->methods = c->tries[0];
    if (!set[FALLBACK] || !*c->host) return;
    const typeof(*learned) *l = lesson(c->host);
    if (!strcmp(l->host, c->host) && l->until > now()) {
        if (l->methods < 0) return;             /* nothing helped lately: only the first way */
        int k = 0;
        while (k < c->n_tries - 1 && c->tries[k] != l->methods) k++;
        memmove(c->tries + 1, c->tries, k * sizeof *c->tries);
        c->tries[0] = c->methods = l->methods;
    }
    c->retryable = c->n_tries > 1;
}
static int more(const Conn *c) { return c->retryable && !c->dead && c->sent && !c->down && !c->eof[CLIENT] && c->attempt + 1 < c->n_tries; }

static void soon(Conn *c) {     /* when to look at it again without being asked */
    u64 due = ~0ull;
    if (c->dead) return;
    if (c->connecting) due = c->began + 15000;
    if (!c->sent && c->first_at && !c->waited && c->first_at + 400 < due) due = c->first_at + 400;
    if (c->kind == TLS_ && c->sent_at && more(c) && c->sent_at + ANSWER < due) due = c->sent_at + ANSWER;
    if (due == ~0ull) never(&c->timer); else at(&c->timer, due);
}
static void reach(Conn *);
/* The next way on a new connection; the app keeps waiting and never hears of it. */
static int retry(Conn *c) {
    if (!more(c)) {
        if (c->retryable && !c->down && !c->eof[CLIENT] && *c->host) learn(c->host, -1, 600000);
        return 0;
    }
    c->methods = c->tries[++c->attempt];
    sum.retries++;
    wipe(&c->first); c->first = c->flight; c->flight = (Buf){0};
    wipe(&c->out[SERVER]); put(&c->out[SERVER], c->after.p, c->after.n);
    c->sent = c->connected = c->connecting = c->eof[SERVER] = c->ended[SERVER] = 0; c->sent_at = 0; c->waited = 1;
    reset(&c->side[SERVER]);
    watch(&c->side[CLIENT], 0);
    reach(c); soon(c);
    return 1;
}
static void settle(Conn *c, int answered) {     /* from here on it is only copied */
    if (!c->retryable) return;
    c->retryable = 0;
    if (answered && c->attempt) { sum.wins++; learn(c->host, c->methods, 3600000); }
    wipe(&c->flight); wipe(&c->after);
    record(c);
}

/* the side `from` has said everything: pass that on, and close when both have */
static void finish(Conn *c, int from) {
    const int to = !from;
    if (!c->ended[to] && !c->out[to].n && (to == CLIENT || c->connected)) { shutdown(c->side[to].fd, SHUT_WR); c->ended[to] = 1; }
    if (c->ended[CLIENT] && c->ended[SERVER]) end(c, 0);
}
static void interest(Conn *c) {
    for (int i = 0; i < 2 && !c->dead; i++) {
        const int reads = !c->eof[i] && !c->out[!i].n && (i == SERVER ? c->connected : c->sent || (!c->attempt && c->first.n < sizeof scratch));
        watch(&c->side[i], (reads ? EPOLLIN : 0) | (c->out[i].n || (i == SERVER && c->connecting) ? EPOLLOUT : 0));
    }
}
static void copy(Conn *c, int from) {
    const int to = !from;
    for (int i = 0; i < 8; i++) {
        const ssize_t n = read(c->side[from].fd, scratch, sizeof scratch);
        if (n < 0) {
            if (again()) return;
            if (from == SERVER && !c->down && retry(c)) return;
            end(c, 1);
            return;
        }
        if (!n) {
            if (from == SERVER && !c->down && retry(c)) return;
            c->eof[from] = 1;
            finish(c, from);
            return;
        }
        if (from == SERVER && !c->down && c->retryable) {
            /* an alert right after the ClientHello: forged, or the server refuses a strong method */
            if (c->kind == TLS_ && scratch[0] == 0x15 && c->methods & (M_RECORD | M_DISORDER | M_FAKE) && retry(c)) return;
            settle(c, 1);
        }
        if (from == CLIENT && c->retryable) { if (c->after.n + n > KEEP) settle(c, 0); else put(&c->after, scratch, n); }
        if (from == CLIENT) sum.up += n; else { sum.down += n; c->down += n; }
        ssize_t off = 0;
        while (off < n) {
            const ssize_t w = write(c->side[to].fd, scratch + off, n - off);
            if (w < 0 && !again()) { if (!(to == SERVER && !c->down && retry(c))) end(c, 1); return; }
            if (w < 0) break;
            off += w;
        }
        put(&c->out[to], scratch + off, n - off);
        if (off < n || n < (ssize_t)sizeof scratch) return;
    }
}
static void drain(Conn *c, int to) {
    const ssize_t n = write(c->side[to].fd, c->out[to].p, c->out[to].n);
    if (n < 0) { if (!again() && !(to == SERVER && !c->down && retry(c))) end(c, 1); return; }
    take(&c->out[to], n);
    if (!c->out[to].n && c->eof[!to]) finish(c, !to);
}

static void fake(Conn *c, char done[64]) {
    Buf b = {0};
    Addr ours, server;
    int ttl = set[TTL];
    if (getsockname(c->side[SERVER].fd, &ours.sa, &(socklen_t){sizeof ours}) || getpeername(c->side[SERVER].fd, &server.sa, &(socklen_t){sizeof server})) return;
    if (c->methods & M_MEASURED) {              /* never with a guess, in a tunnel or over IPv6, which has other distances */
        const struct local *l = interface(&ours);
        if (!edge || !is4(&ours) || !l || !l->cable) return;
    }
    if (set[AUTOTTL] || c->methods & M_MEASURED) {
        const int most = below(&ours, &server);
        if (edge) ttl = edge;
        if (most >= 0 && most < ttl) ttl = most;
        if (!ttl) return;       /* whatever passes the filter would reach the server too */
    }
    hello(&b, fake_host);
    if (inject(c->side[SERVER].fd, c->through, &b, ttl) && inject(c->side[SERVER].fd, c->through, &b, ttl)) { sum.fake_sent++; strcat(done, "+fake"); }
    else sum.fake_failed++;
    wipe(&b);
}
static int ready(const Conn *c) {       /* the first data is complete */
    const Buf *b = &c->first;
    if (c->kind == TLS_) return b->p[0] != 0x16 || (record_size(b->p, b->n) && b->n >= record_size(b->p, b->n));
    if (c->kind == HTTP_) return (b->n >= 8 && !is_http(b->p, b->n)) || b->n >= 16384 || memmem(b->p, b->n, "\r\n\r\n", 4);
    return 1;
}
static void send_first(Conn *c) {
    size_t cuts[3], from = 0;
    char done[64] = "";
    const int fd = c->side[SERVER].fd, v4 = is4(&c->dst);
    if (c->dead || c->sent || !c->connected) return;
    if (!c->first.n) { if (c->eof[CLIENT]) { c->sent = 1; finish(c, CLIENT); } return; }
    if (!ready(c) && !c->waited && !c->eof[CLIENT]) return;
    if (!c->chosen) { choose(c); sum.up += c->first.n; }
    c->sent = 1; c->sent_at = now();
    if (c->retryable) { wipe(&c->flight); put(&c->flight, c->first.p, c->first.n); }
    if (c->apply && c->methods & M_FAKE && is_hello(c->first.p, c->first.n)) fake(c, done);
    int n = c->apply ? plan(&c->first, c->kind, c->methods, cuts, done) : 0;
    snprintf(c->done, sizeof c->done, "%s%s", *done || !c->attempt ? done : "+none", c->attempt ? "+auto" : "");
    if (!c->attempt) { if (*done) sum.treated++; else sum.untouched++; }
    for (int i = 0; i <= n; i++) {
        const size_t to = i < n ? cuts[i] : c->first.n;
        if (to <= from || to > c->first.n) continue;
        /* out of order: the first piece dies at the first router and TCP sends it again after the others */
        const int lost = !from && c->kind == TLS_ && c->methods & M_DISORDER && to < c->first.n;
        int normal_ = 64;
        if (lost) { getsockopt(fd, v4 ? SOL_IP : SOL_IPV6, v4 ? IP_TTL : IPV6_UNICAST_HOPS, &normal_, &(socklen_t){sizeof normal_}); hops(fd, v4, 1); }
        const ssize_t w = write(fd, c->first.p + from, to - from);
        if (lost) hops(fd, v4, normal_);
        if (w < 0 && !again()) { if (!retry(c)) end(c, 1); return; }
        from += w > 0 ? w : 0;
        if (from < to) break;
    }
    if (from < c->first.n) {    /* goes before what the app has sent since */
        Buf rest = {0};
        put(&rest, c->first.p + from, c->first.n - from); put(&rest, c->out[SERVER].p, c->out[SERVER].n);
        wipe(&c->out[SERVER]); c->out[SERVER] = rest;
    }
    wipe(&c->first);
    if (!c->retryable) record(c);
    if (!c->out[SERVER].n && c->eof[CLIENT]) finish(c, CLIENT);
}

static void failed(Conn *c) {
    if (!c->through || c->unbound) { end(c, 1); return; }
    c->unbound = 1; c->through = NULL;          /* the interface may be gone: once more the usual way out */
    shut(&c->side[SERVER]);
    reach(c);
}
static void reached(Conn *c) { c->connecting = 0; c->connected = 1; outcome[port(&c->peer)] |= 4; send_first(c); }
static void reach(Conn *c) {
    const int fd = c->side[SERVER].fd = socket(c->dst.sa.sa_family, SOCK_STREAM | SOCK_NONBLOCK | SOCK_CLOEXEC, 0);
    if (fd < 0) { end(c, 1); return; }
    stream(fd);
    if (!c->unbound && (c->through = interface(&c->peer))) {    /* out the way the app had taken, VPN or not */
        const Addr from = with_port(c->peer, 0);
        setsockopt(fd, SOL_SOCKET, SO_BINDTODEVICE, c->through->name, strlen(c->through->name));
        bind(fd, &from.sa, size_of(&from));
    }
    c->began = now(); c->connecting = 1;
    if (!connect(fd, &c->dst.sa, size_of(&c->dst))) reached(c);
    else if (errno != EINPROGRESS) failed(c);
}
static void side_ready(Conn *c, int i, u32 e) {
    if (i == SERVER && c->connecting) {
        int error = 0;
        getsockopt(c->side[SERVER].fd, SOL_SOCKET, SO_ERROR, &error, &(socklen_t){sizeof error});
        if (error) failed(c); else if (e & EPOLLOUT) reached(c);
    } else {
        if (e & ~EPOLLIN && c->out[i].n) drain(c, i);
        else if (i == CLIENT && !c->sent) {
            const ssize_t n = read(c->side[CLIENT].fd, scratch, KEEP);
            if (n < 0 && !again()) { end(c, 1); return; }
            if (n > 0) { put(&c->first, scratch, n); if (!c->first_at) c->first_at = now(); }
            if (!n) c->eof[CLIENT] = 1;
            send_first(c);
        } else copy(c, i);
    }
    interest(c); soon(c);
}
static void client_ready(Source *s, u32 e) { side_ready(OF(Conn, side[CLIENT], s), CLIENT, e); }
static void server_ready(Source *s, u32 e) { side_ready(OF(Conn, side[SERVER], s), SERVER, e); }
static void conn_time(Timer *t) {
    Conn *c = OF(Conn, timer, t);
    if (c->connecting && now() >= c->began + 15000) { end(c, 1); return; }
    /* a TLS server answers at once; such a long silence is a filter that swallows the connection */
    if (c->kind == TLS_ && c->sent_at && now() >= c->sent_at + ANSWER && more(c)) retry(c);
    if (!c->sent && c->first_at && now() >= c->first_at + 400) c->waited = 1;
    send_first(c);
    interest(c); soon(c);
}
static void accept_ready(Source *s, u32 e) {
    Addr peer, dst;
    int fd;
    (void)e;
    while ((fd = accept4(s->fd, &peer.sa, &(socklen_t){sizeof peer}, SOCK_NONBLOCK | SOCK_CLOEXEC)) >= 0) {
        const int v4 = is4(&peer);
        const int known = !getsockopt(fd, v4 ? SOL_IP : SOL_IPV6, 80 /* SO_ORIGINAL_DST */, &dst, &(socklen_t){sizeof dst}) && !loopback(&dst);
        outcome[port(&peer)] = known ? 1 : 2;
        if (!known || n_conns >= MAX_CONNS) { Source gone = {.fd = fd}; reset(&gone); continue; }
        stream(fd);
        Conn *c = need(calloc(1, sizeof *c));
        c->peer = peer; c->dst = dst; c->timer.fire = conn_time;
        c->side[CLIENT] = (Source){.fd = fd, .ready = client_ready}; c->side[SERVER] = (Source){.fd = -1, .ready = server_ready};
        c->kind = port(&dst) == 443 ? TLS_ : port(&dst) == 80 ? HTTP_ : PLAIN_;
        if ((c->next = conns)) conns->self = &c->next;
        c->self = &conns; conns = c; n_conns++; sum.total++;
        app_of(&peer, &dst, c->app);
        /* the test of a site comes from here and is always treated like an app that counts */
        c->apply = !strcmp(c->app, "pharos-dpi") || (set[SELECTED] ? on_list(INCLUDED, c->app) : !on_list(EXCLUDED, c->app));
        reach(c); interest(c); soon(c);
    }
}

/* ---- DNS */
static struct {
    void *(*init)(void), *(*multi)(void), (*cleanup)(void *); int (*set)(void *, int, ...), (*info)(void *, int, ...), (*perform)(void *);
    int (*add)(void *, void *), (*remove)(void *, void *), (*option)(void *, int, ...), (*action)(void *, int, int, int *), (*assign)(void *, int, void *), (*end)(void *);
    struct done { int msg; void *easy; union { void *p; int result; }; } *(*read)(void *, int *);
    void *(*append)(void *, const char *);
} curl;
enum { WRITEDATA = 10001, URL = 10002, NO_PROXY = 10004, POSTFIELDS = 10015, USERAGENT = 10018, HEADER = 10023, PRIVATE = 10103, WRITEFUNCTION = 20011,
    FOLLOW = 52, POSTSIZE = 60, NOSIGNAL = 99, TIMEOUT = 155, PIPEWAIT = 237, CODE = 0x200002, OF_WHOM = 0x100015, SYSTEM_ERROR = 0x200019 };

typedef struct Query Query;
typedef struct { Source s; Timer t; Buf in; Query *asks; Addr peer, server; int known; } Talk;          /* a client that asks over TCP */
struct Query {
    Addr client, server; int known, lfd, tcp, attempt, slot; const struct local *through; Talk *talk;
    Buf ask, doh, in; Source up; Timer t; void *easy; u64 began;
};
static struct { u64 asked, encrypted, fallback; double ms; int state /* 0 not known, 1 works, 2 does not */; } dns;
static int dns_failures, dns_error, server_now, slots, talks, open_easy, stale;
static u64 weak_until, last_try;
static void *multi, *headers;
static Timer curl_timer = {0};

static size_t skip_name(const Buf *b, size_t p) {
    for (int i = 0; p < b->n && i < 128; i++) {
        if (!b->p[p]) return p + 1;
        if (b->p[p] >= 0xc0) return p + 2;
        p += 1 + b->p[p];
    }
    return b->n + 1;
}
static unsigned two(const Buf *b, size_t p) { return p + 1 < b->n ? b->p[p] << 8 | b->p[p + 1] : 0; }
static size_t question(const Buf *b, char name[256]) {  /* returns where it ends, 0 if there is none */
    size_t n = 0, p = 12;
    if (b->n < 12 || !two(b, 4)) return 0;
    while (p < b->n && b->p[p]) {
        const size_t l = b->p[p++];
        if (l > 63 || p + l > b->n || n + l > 253) return 0;
        for (size_t i = 0; i < l; i++, p++) name[n++] = b->p[p] >= 'A' && b->p[p] <= 'Z' ? b->p[p] + 32 : b->p[p];
        name[n++] = '.';
    }
    name[n ? n - 1 : 0] = 0;
    return p + 5 <= b->n ? p + 5 : 0;
}
static int ends(const char *s, const char *with) {      /* the domain or one inside it */
    const size_t a = strlen(s), b = strlen(with);
    return a >= b && !strcmp(s + a - b, with) && (a == b || s[a - b - 1] == '.');
}
/* names only the network here can know */
static int is_local(const char *n) {
    static const char *const ENDS[] = {"local", "lan", "home", "home.arpa", "internal", "localdomain", "localhost", "intranet", "corp", "private", "resolver.arpa", "fritz.box"};
    if (!*n) return 0;
    if (!strchr(n, '.')) return 1;
    for (size_t i = 0; i < COUNT(ENDS); i++) if (ends(n, ENDS[i])) return 1;
    if (ends(n, "in-addr.arpa")) {              /* the last two numbers of the reversed address are its first */
        u8 a[4] = {0, 0, 1, 1};
        const char *p = n + strlen(n) - 13;
        for (int i = 0; i < 2 && p > n; i++) { while (p > n && p[-1] != '.') p--; a[i] = atoi(p); if (p > n) p--; }
        return !public4(a) && a[0] < 224;
    }
    if (ends(n, "ip6.arpa") && strlen(n) > 13) {
        const char *p = n + strlen(n) - 10;     /* the first digit of the address */
        if (*p == 'f' && (p[-2] == 'c' || p[-2] == 'd')) return 1;
        if (*p == 'f' && p[-2] == 'e' && strchr("89ab", p[-4])) return 1;
        return !strncmp(n, "1.0.0.0.0.", 10) && strspn(n + 1, "0.") == 63;
    }
    return 0;
}
static unsigned udp_limit(const Buf *b) {       /* what the client can take */
    size_t p = 12;
    for (unsigned i = two(b, 4); i; i--) p = skip_name(b, p) + 4;
    for (unsigned i = two(b, 6) + two(b, 8) + two(b, 10); i && p < b->n; i--) {
        p = skip_name(b, p);
        if (two(b, p) == 41) return two(b, p + 2) > 512 ? two(b, p + 2) : 512;
        p += 10 + two(b, p + 8);
    }
    return 512;
}
static void talk_ready(Source *, u32);
static void reply(Query *q, const Buf *answer) {        /* without an answer: "server failed", so that nobody waits */
    Buf out = {0};
    char name[256];
    const size_t end_ = question(&q->ask, name);
    if (answer && answer->n >= 12 && (q->talk || answer->n <= udp_limit(&q->ask))) put(&out, answer->p, answer->n);
    else {
        put(&out, q->ask.p, end_ ? end_ : 12);
        out.p[2] = 0x80 | (q->ask.p[2] & 0x79); out.p[3] = 0x82;
        if (answer && answer->n >= 12) { out.p[2] = answer->p[2] | 2; out.p[3] = answer->p[3]; }        /* too long: ask again over TCP */
        out.p[4] = 0; out.p[5] = !!end_; memset(out.p + 6, 0, 6);
    }
    if (q->talk) {
        const u8 size[2] = {out.n >> 8, out.n};
        send(q->talk->s.fd, size, 2, MSG_MORE); send(q->talk->s.fd, out.p, out.n, 0);
        q->talk->asks = NULL;
        at(&q->talk->t, now() + 10000);
        watch(&q->talk->s, EPOLLIN);
        if (q->talk->in.n) talk_ready(&q->talk->s, 0);
    } else if (q->lfd >= 0) sendto(q->lfd, out.p, out.n, 0, &q->client.sa, size_of(&q->client));
    never(&q->t); shut(&q->up);
    slots -= q->slot;
    wipe(&out); wipe(&q->ask); wipe(&q->doh); wipe(&q->in); bury(q);
}

/* to the server it was meant for */
static void plain(Query *q);
static void plain_done(Query *q) {
    if (q->doh.n) reply(q, q->in.n >= 12 && !(q->in.p[3] & 15) ? &q->in : &q->doh);
    else reply(q, q->in.n ? &q->in : NULL);
}
static void plain_failed(Query *q) {
    q->in.n = 0;
    if (!q->through) { plain_done(q); return; }
    q->through = NULL;
    plain(q);
}
static void plain_time(Timer *t) { plain_failed(OF(Query, t, t)); }
static void plain_ready(Source *s, u32 e) {
    Query *q = OF(Query, up, s);
    if (!q->tcp) {
        const ssize_t n = recv(s->fd, scratch, 65535, 0);
        if (n < 0) { if (!again()) plain_failed(q); return; }
        if (n < 12 || memcmp(scratch, q->ask.p, 2)) return;
        put(&q->in, scratch, n);
        plain_done(q);
        return;
    }
    if (s->want & EPOLLOUT) {
        const u8 size[2] = {q->ask.n >> 8, q->ask.n};
        if (e & (EPOLLERR | EPOLLHUP) || send(s->fd, size, 2, MSG_MORE) != 2 || send(s->fd, q->ask.p, q->ask.n, 0) < 0) plain_failed(q);
        else watch(s, EPOLLIN);
        return;
    }
    const ssize_t n = recv(s->fd, scratch, 65535, 0);
    if (n <= 0) { if (!n || !again()) plain_failed(q); return; }
    put(&q->in, scratch, n);
    if (q->in.n < 2 || q->in.n < 2 + two(&q->in, 0)) return;
    q->in.n = 2 + two(&q->in, 0); take(&q->in, 2);
    plain_done(q);
}
static void plain(Query *q) {
    if (!q->slot && (!q->known || slots >= 48)) { plain_done(q); return; }
    slots += !q->slot; q->slot = 1;
    shut(&q->up);
    q->up = (Source){.fd = socket(q->server.sa.sa_family, (q->tcp ? SOCK_STREAM : SOCK_DGRAM) | SOCK_NONBLOCK | SOCK_CLOEXEC, 0), .ready = plain_ready};
    if (q->through) setsockopt(q->up.fd, SOL_SOCKET, SO_BINDTODEVICE, q->through->name, strlen(q->through->name));
    at(&q->t, now() + (q->tcp ? 4000 : 2500));
    const int r = connect(q->up.fd, &q->server.sa, size_of(&q->server));
    if (q->tcp ? r && errno != EINPROGRESS : r || send(q->up.fd, q->ask.p, q->ask.n, 0) < 0) { at(&q->t, now()); return; }
    watch(&q->up, q->tcp ? EPOLLOUT : EPOLLIN);
}

/* encrypted */
static size_t received(const char *data, size_t one, size_t n, void *q) { (void)one; put(&((Query *)q)->in, data, n); return ((Query *)q)->in.n > 65535 ? 0 : n; }
static void encrypted(Query *);
static void collect(void) {
    int left;
    for (struct done *d; (d = curl.read(multi, &left)); ) {
        Query *q = NULL;
        long code = 0;
        void *easy = d->easy;
        const int result = d->result;
        if (d->msg != 1) continue;
        curl.info(easy, OF_WHOM, &q); curl.info(easy, CODE, &code);
        curl.remove(multi, easy); curl.cleanup(easy); open_easy--;
        if (!result && code == 200 && q->in.n >= 12 && q->in.p[2] & 0x80) {
            const u64 ms = now() - q->began;
            memcpy(q->in.p, q->ask.p, 2);
            dns.ms = dns.ms ? dns.ms * 0.9 + ms * 0.1 : ms; dns.encrypted++; dns.state = 1;
            dns_failures = 0; weak_until = 0; server_now = (server_now + q->attempt) % 2;
            /* a name that does not exist outside may be one of the network here */
            if ((q->in.p[3] & 15) == 3 && q->known && private(&q->server)) { q->doh = q->in; q->in = (Buf){0}; plain(q); }
            else reply(q, &q->in);
            continue;
        }
        q->in.n = 0; stale = 1;
        if (!q->attempt++) { encrypted(q); continue; }
        dns_error = result ? result : 1000 + code;
        if (++dns_failures >= 3) { weak_until = now() + 30000; dns.state = 2; }
        dns.fallback++;
        plain(q);
    }
}
static void curl_time(Timer *t) { int running; (void)t; curl.action(multi, -1, 0, &running); collect(); }
static void curl_ready(Source *s, u32 e) {
    int running;
    curl.action(multi, s->fd, (e & EPOLLIN ? 1 : 0) | (e & EPOLLOUT ? 2 : 0) | (e & (EPOLLERR | EPOLLHUP) ? 4 : 0), &running);
    collect();
}
static int curl_socket(void *easy, int fd, int what, void *data, void *known) {
    Source *s = known;
    (void)easy; (void)data;
    if (what == 4) { if (s) { watch(s, 0); bury(s); curl.assign(multi, fd, NULL); } return 0; }
    if (!s) { s = need(calloc(1, sizeof *s)); s->fd = fd; s->ready = curl_ready; curl.assign(multi, fd, s); }
    watch(s, (what & 1 ? EPOLLIN : 0) | (what & 2 ? EPOLLOUT : 0));
    return 0;
}
static int curl_timeout(void *m, long ms, void *data) { (void)m; (void)data; if (ms < 0) never(&curl_timer); else at(&curl_timer, now() + ms); return 0; }
static void encrypted(Query *q) {
    if (stale && !open_easy) { curl.end(multi); multi = NULL; }         /* the network changed: the old connections are dead */
    if (!multi) {
        multi = need(curl.multi()); stale = 0;
        curl.option(multi, 20001, curl_socket); curl.option(multi, 20004, curl_timeout); curl.option(multi, 7, 4L);
    }
    void *easy = need(curl.init());
    put(&q->in, q->ask.p, q->ask.n); memset(q->in.p, 0, 2);      /* number 0, as RFC 8484 wants it */
    curl.set(easy, POSTSIZE, (long)q->in.n); curl.set(easy, 10165 /* COPYPOSTFIELDS */, q->in.p); q->in.n = 0;
    curl.set(easy, URL, DOH[set[PROVIDER]][(server_now + q->attempt) % 2]); curl.set(easy, NO_PROXY, ""); curl.set(easy, HEADER, headers);
    curl.set(easy, WRITEFUNCTION, received); curl.set(easy, WRITEDATA, q); curl.set(easy, PRIVATE, q);
    curl.set(easy, TIMEOUT, 2500L); curl.set(easy, NOSIGNAL, 1L); curl.set(easy, PIPEWAIT, 1L);
    q->began = now(); open_easy++;
    curl.add(multi, easy);
}
static Query *asked(const void *ask_, size_t n, const Addr *client) {
    char name[256];
    Query *q = need(calloc(1, sizeof *q));
    q->client = *client; q->up.fd = q->lfd = -1; q->t.fire = plain_time; q->through = interface(client);
    put(&q->ask, ask_, n);
    dns.asked++;
    /* no usual question, a local name, or a question into a VPN: not ours */
    if (!question(&q->ask, name) || q->ask.p[2] & 0x78 || is_local(name) || (q->through && !q->through->cable)) q->attempt = 2;
    return q;
}
static void route(Query *q) {
    if (q->attempt == 2) plain(q);
    else if (now() < weak_until && now() < last_try + 10000) { dns.fallback++; plain(q); }
    else { if (now() < weak_until) last_try = now(); encrypted(q); }
}
static void udp_ready(Source *s, u32 e) {
    Addr client, us;
    ssize_t n;
    (void)e;
    getsockname(s->fd, &us.sa, &(socklen_t){sizeof us});
    while ((n = recvfrom(s->fd, scratch, 65535, 0, &client.sa, &(socklen_t){sizeof client})) >= 0) {
        if (n < 12) continue;
        Query *q = asked(scratch, n, &client);
        q->lfd = s->fd; q->known = sent_to(&client, &us, &q->server);
        route(q);
    }
}
static void talk_end(Talk *k) {
    if (k->asks) { k->asks->talk = NULL; k->asks = NULL; }
    never(&k->t); shut(&k->s); wipe(&k->in); talks--; bury(k);
}
static void talk_time(Timer *t) { talk_end(OF(Talk, t, t)); }
static void talk_ready(Source *s, u32 e) {
    Talk *k = OF(Talk, s, s);
    if (e) {
        const ssize_t n = recv(s->fd, scratch, sizeof scratch, 0);
        if (!n || (n < 0 && !again())) { talk_end(k); return; }
        if (n > 0) put(&k->in, scratch, n);
    }
    const unsigned n = two(&k->in, 0);
    if (k->asks || k->in.n < 2 || k->in.n < 2 + n) return;
    if (n < 12) { talk_end(k); return; }
    Query *q = k->asks = asked(k->in.p + 2, n, &k->peer);
    q->tcp = 1; q->talk = k; q->server = k->server; q->known = k->known;
    take(&k->in, 2 + n);
    watch(s, 0);
    at(&k->t, now() + 20000);
    route(q);
}
static void talk_accept(Source *s, u32 e) {
    Addr peer;
    int fd;
    (void)e;
    while ((fd = accept4(s->fd, &peer.sa, &(socklen_t){sizeof peer}, SOCK_NONBLOCK | SOCK_CLOEXEC)) >= 0) {
        if (talks >= 64) { close(fd); continue; }
        Talk *k = need(calloc(1, sizeof *k));
        k->s = (Source){.fd = fd, .ready = talk_ready}; k->t.fire = talk_time; k->peer = peer; talks++;
        k->known = !getsockopt(fd, is4(&peer) ? SOL_IP : SOL_IPV6, 80, &k->server, &(socklen_t){sizeof k->server}) && !loopback(&k->server);
        at(&k->t, now() + 10000);
        watch(&k->s, EPOLLIN);
    }
}
static int load_curl(void) {
    void *lib = dlopen("libcurl.so.4", RTLD_NOW);
    if (!lib) return 0;
    *(void **)&curl.init = dlsym(lib, "curl_easy_init"); *(void **)&curl.multi = dlsym(lib, "curl_multi_init");
    *(void **)&curl.cleanup = dlsym(lib, "curl_easy_cleanup"); *(void **)&curl.set = dlsym(lib, "curl_easy_setopt");
    *(void **)&curl.info = dlsym(lib, "curl_easy_getinfo"); *(void **)&curl.perform = dlsym(lib, "curl_easy_perform");
    *(void **)&curl.add = dlsym(lib, "curl_multi_add_handle"); *(void **)&curl.remove = dlsym(lib, "curl_multi_remove_handle");
    *(void **)&curl.option = dlsym(lib, "curl_multi_setopt"); *(void **)&curl.action = dlsym(lib, "curl_multi_socket_action");
    *(void **)&curl.assign = dlsym(lib, "curl_multi_assign"); *(void **)&curl.end = dlsym(lib, "curl_multi_cleanup");
    *(void **)&curl.read = dlsym(lib, "curl_multi_info_read"); *(void **)&curl.append = dlsym(lib, "curl_slist_append");
    headers = curl.append(curl.append(NULL, "Content-Type: application/dns-message"), "Accept: application/dns-message");
    return 1;
}

/* ---- the rules */
static int web_port, dns_port, v6;      /* 0: that part does not run */
static int active, checking, checked_twice, came;
static const char *safe = "", *error = "", *verdict = "";       /* words Settings has sentences for */
static u64 verdict_at;
static Timer verifying;

static int listener(Source *s, int family, int type, u16 p, void (*f)(Source *, u32)) {
    const Addr a = family == AF_INET ? four(127, 0, 0, 1, p) : address(AF_INET6, &in6addr_loopback, p);
    *s = (Source){.fd = socket(family, type | SOCK_NONBLOCK | SOCK_CLOEXEC, 0), .ready = f};
    if (s->fd < 0) return 0;
    if (type == SOCK_STREAM) opt(s->fd, SOL_SOCKET, SO_REUSEADDR, 1);
    if (family == AF_INET6) opt(s->fd, SOL_IPV6, IPV6_V6ONLY, 1);
    if (bind(s->fd, &a.sa, size_of(&a)) || (type == SOCK_STREAM && listen(s->fd, 1024))) { shut(s); return 0; }
    watch(s, EPOLLIN);
    return 1;
}
static void open_ports(void) {
    static Source web[2], ask_[4];
    v6 = listener(&web[1], AF_INET6, SOCK_STREAM, 0, NULL);     /* a computer may have none */
    shut(&web[1]);
    for (int p = 18443; p < 18483 && !web_port; p++)
        if (listener(&web[0], AF_INET, SOCK_STREAM, p, accept_ready)) { if (!v6 || listener(&web[1], AF_INET6, SOCK_STREAM, p, accept_ready)) web_port = p; else shut(&web[0]); }
    if (!web_port) error = "port";
    if (!load_curl()) return;
    for (int p = 18053; p < 18093 && !dns_port; p++) {
        int ok = 1;
        for (int i = 0; i < 4; i++) ask_[i].fd = -1;
        for (int i = 0; i < (v6 ? 4 : 2) && ok; i++) ok = listener(&ask_[i], i < 2 ? AF_INET : AF_INET6, i % 2 ? SOCK_STREAM : SOCK_DGRAM, p, i % 2 ? talk_accept : udp_ready);
        if (ok) dns_port = p; else for (int i = 0; i < 4; i++) shut(&ask_[i]);
    }
}

/* Only the sockets of ordinary users: this service is root, so its own connections leave as they are. */
#define PRIVATE4 "{ 0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10, 127.0.0.0/8, 169.254.0.0/16, 172.16.0.0/12, 192.168.0.0/16, 224.0.0.0/4, 240.0.0.0/4 }"
#define PRIVATE6 "{ ::/127, fe80::/10, fc00::/7, ff00::/8 }"
#define USERS "oifname != \"lo\" meta skuid != 0 "
static int load(void) {
    Buf b = {0};
    say(&b, "destroy table " TABLE "\ntable " TABLE " {\nchain nat { type nat hook output priority -100;\n"
        USERS "tcp dport { 80, 443 } ip daddr != " PRIVATE4 " redirect to :%d\n", web_port);
    if (v6) say(&b, USERS "tcp dport { 80, 443 } ip6 daddr != " PRIVATE6 " redirect to :%d\n", web_port);
    if (set[DNS] && dns_port) {         /* also to the router: it would pass the question on to the provider */
        say(&b, USERS "meta l4proto { tcp, udp } th dport 53 ip daddr != 127.0.0.0/8 redirect to :%d\n", dns_port);
        if (v6) say(&b, USERS "meta l4proto { tcp, udp } th dport 53 ip6 daddr != ::1 redirect to :%d\n", dns_port);
    }
    say(&b, "}\n");
    if (set[QUIC] && !set[SELECTED])    /* browsers then take TCP, the only place where the methods work */
        say(&b, "chain filter { type filter hook output priority 0;\n" USERS "udp dport 443 ip daddr != " PRIVATE4 " reject\n"
            USERS "udp dport 443 ip6 daddr != " PRIVATE6 " reject\n}\n");
    say(&b, "}\n"); put(&b, "", 1);
    const int ok = !run((const char *const[]){"/usr/sbin/nft", "-f", "-", NULL}, (char *)b.p);
    wipe(&b);
    return ok;
}
static void unload(void) { run((const char *const[]){"/usr/sbin/nft", "destroy", "table", "inet", "pharos_dpi", NULL}, NULL); }

static void announce(void);
static void apply(int fresh) {  /* fresh: what a check found out no longer counts */
    if (set[ENABLED] && !*safe && web_port) {
        const int ok = load(), was = active;
        error = ok ? "" : "rules";
        if (!ok && was) unload();
        active = ok;
        answers(ok);
        if (ok && !was) { checked_twice = 0; job(caches, NULL, nothing); }
        if (ok && (!was || fresh)) at(&verifying, now() + (was ? 1000 : 2000));
    } else if (active) { unload(); active = 0; answers(0); }
    announce();
}
/* another program may have cleared all rules */
static void rules_ready(Source *s, u32 e) {
    int gone = 0;
    ssize_t n;
    (void)e;
    while ((n = recv(s->fd, scratch, sizeof scratch, 0)) > 0)
        for (struct nlmsghdr *h = (struct nlmsghdr *)scratch; NLMSG_OK(h, n); h = NLMSG_NEXT(h, n)) gone |= h->nlmsg_type == (NFNL_SUBSYS_NFTABLES << 8 | 2 /* NFT_MSG_DELTABLE */);
    if (gone && active && run((const char *const[]){"/usr/sbin/nft", "list", "table", "inet", "pharos_dpi", NULL}, NULL)) apply(0);
}
static void network_ready(Source *s, u32 e) {
    (void)e;
    while (recv(s->fd, scratch, sizeof scratch, 0) > 0);
    for (Conn *c = conns; c; c = c->next) c->through = NULL;    /* the list is written anew */
    const u32 is = network();
    if (is == here) return;
    here = is; stale = 1;
    if (steps) for (int h = 1; h <= HOPS; h++) shut(&probe[h].s);
    steps = edge = 0;
    never(&measuring);
    if (here && set[ENABLED]) at(&measuring, now());
}

/* ---- does it work? An ordinary user opens a connection; the relay then knows what became of it. */
static const struct { u8 ip[4]; const char *host; } CHECK[] = {{{1, 1, 1, 1}, "one.one.one.one"}, {{8, 8, 8, 8}, "dns.google"}, {{9, 9, 9, 9}, "dns.quad9.net"}};
static int dial(int i) {
    const Addr a = address(AF_INET, CHECK[i].ip, 443);
    const int fd = socket(AF_INET, SOCK_STREAM, 0);
    setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &(struct timeval){4, 0}, sizeof(struct timeval));
    setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &(struct timeval){5, 0}, sizeof(struct timeval));
    if (!connect(fd, &a.sa, size_of(&a))) return fd;
    close(fd);
    return -1;
}
static void ordinary(void) { if (setgroups(0, NULL) || setgid(65534) || setuid(65534)) _exit(4); }
static void check(const char *about) {  /* prints the port, then 1 if a server answered */
    (void)about;
    ordinary();
    for (size_t i = 0; i < COUNT(CHECK); i++) {
        const int fd = dial(i);
        Addr a;
        u8 first = 0;
        Buf b = {0};
        if (fd < 0) continue;
        getsockname(fd, &a.sa, &(socklen_t){sizeof a});
        hello(&b, CHECK[i].host);
        const int answered = send(fd, b.p, b.n, 0) == (ssize_t)b.n && recv(fd, &first, 1, 0) == 1 && (first == 0x16 || first == 0x15);
        printf("%d %d", port(&a), answered);
        return;
    }
}
static void straight(const char *about) { (void)about; for (size_t i = 0; i < COUNT(CHECK); i++) if (dial(i) >= 0) { printf("1"); return; } }

static void judge(const char *said) { verdict = said; verdict_at = time(NULL); checking = 0; announce(); }
static void stand_down(const char *why) { safe = why; fprintf(stderr, "switched itself off: %s\n", why); apply(0); judge("safe"); }
static void compared(const char *direct) {      /* no server was reached through the relay */
    if (*direct != '1') { judge("offline"); return; }
    if (checked_twice) { checked_twice = 0; stand_down(came ? "server" : "relay"); return; }
    checked_twice = 1;
    judge("again");
    apply(0);
    at(&verifying, now() + 3000);
}
static void checked(const char *said) {
    int p = 0, answered = 0;
    sscanf(said, "%d %d", &p, &answered);
    const int o = p ? outcome[p] : 0;
    checking = 0;
    if (!active) judge("off");
    else if (o == 2) stand_down("destination");
    else if (answered && o) { checked_twice = 0; judge("good"); }
    else if (answered) { apply(0); judge("around"); }
    else if (o & 4) judge("silent");
    else { checking = 1; came = o; job(straight, NULL, compared); }
}
static void verify(Timer *t) {
    (void)t;
    if (checking) return;
    if (!active) { judge("off"); return; }
    checking = 1;
    job(check, NULL, checked);
    announce();
}

/* one site, the way an app would open it */
static char test_said[320];
static size_t ignore(const char *data, size_t one, size_t n, void *to) { (void)data; (void)one; (void)to; return n; }
static void open_site(const char *host) {
    char url[280];
    long code = 0, system_ = 0;
    ordinary();
    void *easy = need(curl.init());
    const u64 from = now();
    snprintf(url, sizeof url, "https://%s/", host);
    curl.set(easy, URL, url); curl.set(easy, FOLLOW, 1L); curl.set(easy, NOSIGNAL, 1L); curl.set(easy, TIMEOUT, 30000L); curl.set(easy, WRITEFUNCTION, ignore);
    curl.set(easy, USERAGENT, "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0");
    int r = curl.perform(easy);
    curl.info(easy, CODE, &code); curl.info(easy, SYSTEM_ERROR, &system_);
    if (r == 35 && system_ == ECONNRESET) r = 56;
    printf("%s %s %ld %d", host, code ? "good" : "bad", code ? code : (long)r, (int)(now() - from));
}
static void opened(const char *said) { snprintf(test_said, sizeof test_said, "%s", said); announce(); }

/* ---- Settings on the other side of the socket */
typedef struct { Source s; Buf in; } Guest;
static Guest *guests[8];
static Buf told;                /* what they know */
static Timer telling;
static int n_guests(void) { int n = 0; for (size_t i = 0; i < COUNT(guests); i++) n += !!guests[i]; return n; }

static void leave(Guest *g) {
    for (size_t i = 0; i < COUNT(guests); i++) if (guests[i] == g) guests[i] = NULL;
    shut(&g->s); wipe(&g->in); bury(g);
    if (!n_guests()) { never(&telling); wipe(&told); }
}
static void tell(Timer *t) {
    static struct { size_t to; } order[COUNT(apps)];
    size_t n = 0;
    Buf b = {0};
    settings(&b);
    say(&b, "used %d\nactive %d\nsafe %s\nerror %s\nchecking %d\nverdict %s\nverdict-at %llu\n", !access(FOLDER "/settings", F_OK), active, safe, error, checking, verdict, *verdict ? (unsigned long long)verdict_at : 0);
    say(&b, "open %d\ntotal %llu\ntreated %llu\nuntouched %llu\nup %llu\ndown %llu\nretries %llu\nwins %llu\n", n_conns, (unsigned long long)sum.total, (unsigned long long)sum.treated,
        (unsigned long long)sum.untouched, (unsigned long long)sum.up, (unsigned long long)sum.down, (unsigned long long)sum.retries, (unsigned long long)sum.wins);
    say(&b, "nofake %d\nnodns %d\ndns-asked %llu\ndns-encrypted %llu\ndns-fallback %llu\ndns-ms %d\ndns-state %d\ndns-error %d\ntested %s\n", sum.fake_failed && !sum.fake_sent, !dns_port,
        (unsigned long long)dns.asked, (unsigned long long)dns.encrypted, (unsigned long long)dns.fallback, (int)(dns.ms + 0.5), dns.state, dns_error, test_said);
    for (size_t i = 0; i < n_recent; i++) say(&b, "recent %llu %s %s %s\n", (unsigned long long)recent[i].time, recent[i].app, recent[i].host, recent[i].done);
    for (size_t i = 0; i < COUNT(apps); i++) if (apps[i].n) {   /* the busiest first */
        size_t k = n++;
        for (; k && apps[order[k - 1].to].n < apps[i].n; k--) order[k] = order[k - 1];
        order[k].to = i;
    }
    for (size_t i = 0; i < n && i < 20; i++) say(&b, "app %s %llu %llu\n", apps[order[i].to].app, (unsigned long long)apps[order[i].to].n, (unsigned long long)apps[order[i].to].treated);
    say(&b, "\n");
    if (b.n != told.n || memcmp(b.p, told.p, b.n)) {
        for (size_t i = 0; i < COUNT(guests); i++) if (guests[i] && send(guests[i]->s.fd, b.p, b.n, MSG_DONTWAIT) != (ssize_t)b.n) leave(guests[i]);
        wipe(&told); told = b;
    } else wipe(&b);
    if (n_guests()) at(t, now() + 1000);
}
static void announce(void) { if (n_guests()) at(&telling, now()); }

static void obey(char *line) {
    char *rest = strchr(line, ' ');
    const int was = set[ENABLED], methods[] = {set[SPLIT], set[RECORD], set[DISORDER], set[FAKE], set[TTL], set[BADSEQ], set[SELECTED], set[PROVIDER], set[DNS]};
    if (rest) *rest++ = 0; else rest = "";
    if (!strcmp(line, "verify")) { at(&verifying, now()); return; }
    if (!strcmp(line, "flush")) { job(caches, NULL, nothing); return; }
    if (!strcmp(line, "test")) {
        char host[256];
        if (!curl.init || !site_name(rest, host)) { snprintf(test_said, sizeof test_said, "%.255s bad 3 0", *rest && !strchr(rest, ' ') ? rest : "?"); announce(); return; }
        *test_said = 0;
        job(open_site, host, opened);
        return;
    }
    if (!strcmp(line, "defaults")) { normal(); set[ENABLED] = was; }
    else {
        char *v = strchr(rest, ' ');
        if (!v || (strcmp(line, "set") && strcmp(line, "remove"))) return;
        *v++ = 0;
        change(rest, v, *line == 'r');
        if (!strcmp(rest, "enabled") && set[ENABLED]) { safe = ""; verdict = ""; if (here && !edge && !measuring.at) { steps = 0; at(&measuring, now()); } }
    }
    remember();
    memset(learned, 0, sizeof learned);
    if (methods[7] != set[PROVIDER]) { server_now = dns_failures = dns.state = 0; weak_until = 0; dns.ms = 0; }
    if (methods[7] != set[PROVIDER] || methods[8] != set[DNS]) job(caches, NULL, nothing);      /* forged answers must not outlive the change */
    apply(memcmp(methods, (int[]){set[SPLIT], set[RECORD], set[DISORDER], set[FAKE], set[TTL], set[BADSEQ], set[SELECTED]}, 7 * sizeof(int)));
}
static void guest_ready(Source *s, u32 e) {
    Guest *g = OF(Guest, s, s);
    char part[1024], *end_;
    const ssize_t n = recv(s->fd, part, sizeof part, 0);
    (void)e;
    if (n <= 0 || g->in.n > 4096) { if (n >= 0 || !again()) leave(g); return; }
    put(&g->in, part, n);
    while ((end_ = memchr(g->in.p, '\n', g->in.n))) {
        *end_ = 0;
        obey((char *)g->in.p);
        take(&g->in, end_ + 1 - (char *)g->in.p);
    }
}
static void guest_accept(Source *s, u32 e) {
    const int fd = accept4(s->fd, NULL, NULL, SOCK_CLOEXEC | SOCK_NONBLOCK);
    size_t i = 0;
    (void)e;
    if (fd < 0) return;
    while (i < COUNT(guests) && guests[i]) i++;
    if (i == COUNT(guests)) { close(fd); return; }
    guests[i] = need(calloc(1, sizeof(Guest)));
    guests[i]->s = (Source){.fd = fd, .ready = guest_ready};
    watch(&guests[i]->s, EPOLLIN);
    wipe(&told);                /* everything, for the new one */
    at(&telling, now());
}

/* ---- start and end. "state" says which start of the computer it was, whether the last end was a good one, and when
   the starts after bad ones were: the fifth within two minutes leaves the internet alone. */
static char boot[64];
static time_t starts[5];
static void state(int good) {
    Buf b = {0};
    say(&b, "%s %d", boot, good);
    for (int i = 0; i < 5; i++) say(&b, " %lld", (long long)(good ? 0 : starts[i]));
    keep("state", &b);
}
static void read_state(void) {
    char before[64] = "", line[1024], *v;
    int good = 1, used = 0;
    long long t[5] = {0};
    FILE *f = fopen("/proc/sys/kernel/random/boot_id", "re");
    if (f) { if (fscanf(f, "%63s", boot) != 1) *boot = 0; fclose(f); }
    normal();
    if ((f = fopen(FOLDER "/settings", "re"))) {
        while (fgets(line, sizeof line, f)) if ((v = strchr(line, ' '))) { *v++ = 0; v[strcspn(v, "\n")] = 0; change(line, v, 0); }
        fclose(f); used = 1;
    }
    if ((f = fopen(FOLDER "/state", "re"))) {
        if (fscanf(f, "%63s %d %lld %lld %lld %lld %lld", before, &good, t, t + 1, t + 2, t + 3, t + 4) != 7) good = 1;
        fclose(f);
        if (strcmp(before, boot)) {     /* the computer was started: on or off, as "Start automatically" says */
            good = 1;
            if (used && set[ENABLED] != set[BOOT]) { set[ENABLED] = set[BOOT]; remember(); }
        }
    }
    for (int i = 0; i < 4; i++) starts[i + 1] = good ? 0 : t[i];
    starts[0] = time(NULL);
    if (starts[4] > starts[0] - 120) { safe = "crashes"; fprintf(stderr, "ended too often: starts switched off\n"); }
    state(0);
}
static int group_socket(int protocol, u32 groups, void (*f)(Source *, u32), Source *s) {
    *s = (Source){.fd = socket(AF_NETLINK, SOCK_RAW | SOCK_CLOEXEC | SOCK_NONBLOCK, protocol), .ready = f};
    const int r = bind(s->fd, (struct sockaddr *)&(struct sockaddr_nl){.nl_family = AF_NETLINK, .nl_groups = groups}, sizeof(struct sockaddr_nl));
    watch(s, EPOLLIN);
    return r;
}
static void leaving(Source *s, u32 e) { (void)s; (void)e; if (active) unload(); state(1); exit(0); }

int main(void) {
    static Source door = {.fd = 3, .ready = guest_accept}, ends_, nets, rules;
    struct epoll_event events[256];
    sigset_t term;
    signal(SIGPIPE, SIG_IGN);
    sigemptyset(&term); sigaddset(&term, SIGTERM); sigprocmask(SIG_BLOCK, &term, NULL);
    ep = epoll_create1(EPOLL_CLOEXEC); turn = 1;
    ends_ = (Source){.fd = signalfd(-1, &term, SFD_CLOEXEC | SFD_NONBLOCK), .ready = leaving};
    fcntl(3, F_SETFD, FD_CLOEXEC);
    watch(&ends_, EPOLLIN); watch(&door, EPOLLIN);
    measuring.fire = measure; verifying.fire = verify; telling.fire = tell; curl_timer.fire = curl_time;
    group_socket(NETLINK_ROUTE, RTMGRP_IPV4_IFADDR | RTMGRP_IPV6_IFADDR, network_ready, &nets);
    group_socket(NETLINK_NETFILTER, 1 << (NFNLGRP_NFTABLES - 1), rules_ready, &rules);
    read_state();
    here = network();
    open_ports();
    if (here && set[ENABLED]) at(&measuring, now());
    apply(0);
    for (turn++;; turn++) {
        const u64 t = now();
        const int wait_ = !timers ? -1 : heap[0]->due <= t ? 0 : (int)(heap[0]->due - t > 60000 ? 60000 : heap[0]->due - t);
        const int n = epoll_wait(ep, events, COUNT(events), wait_);
        for (int i = 0; i < n; i++) {
            Source *s = events[i].data.ptr;
            if (s->fd >= 0 && s->want && s->born != turn) s->ready(s, events[i].events);
        }
        for (const u64 until = now(); timers && heap[0]->due <= until; ) { Timer *due = heap[0]; never(due); due->fire(due); }
        while (dead) { struct dead *d = dead; dead = d->next; free(d); }
        /* off, and nobody here: systemd keeps the door and starts us again */
        if (!set[ENABLED] && !n_guests() && !jobs && !conns && !timers) { state(1); return 0; }
    }
}
