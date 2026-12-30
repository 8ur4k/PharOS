/* The desktop starts without the screen, behind the login screen, and takes it over when it is ready. Loaded by
 * login@pharos/opening.js once, this makes Mutter do that the way it should, without a stop anybody sees.
 *
 * At the start: Mutter learns that it has no screen only from a change. Without having been told, it takes itself for the
 * one in front, gives back at its first change what it never put aside, and then hears neither keyboard nor mouse.
 *
 * At the first change to the desktop: Mutter has every socket searched for a monitor (0.4 s on a MacBook Pro of 2018) and
 * then sets up all monitors anew. The login screen has just done that. As long as the kernel names the same monitors as at
 * the start, its answers are taken as they are and nothing is set up again. From then on all is as Mutter has it.
 */
#define _GNU_SOURCE
#include <dirent.h>
#include <dlfcn.h>
#include <elf.h>
#include <fcntl.h>
#include <link.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>
#include <unistd.h>

typedef void *W;
typedef unsigned long GType;
typedef struct { GType type; const char *name; unsigned class_size, instance_size; } Query;

extern void g_object_get(W, const char *, ...), g_object_unref(W), g_type_query(GType, Query *);
extern unsigned g_signal_lookup(const char *, GType), g_signal_handlers_block_matched(W, int, unsigned, unsigned, W, W, W), g_signal_handlers_unblock_matched(W, int, unsigned, unsigned, W, W, W);

/* MetaBackendClass as Mutter 51 lays it out: GObjectClass, then 24 functions, the last of them "resume" */
enum { RESUME = 136 + 23 * 8, CLASS_SIZE = RESUME + 8, BY_SIGNAL = 1 };

static W (*ask_kms)(W);
static W (*known)(int, uint32_t);
static void (*resume)(W);
static W *entry;                /* where Mutter looks up drmModeGetConnector */
static char monitors[2048];     /* what was connected at the start */

static void set(W *at, W to) {
    const uintptr_t page = (uintptr_t)at & -(uintptr_t)sysconf(_SC_PAGESIZE);
    if (!mprotect((W)page, (uintptr_t)(at + 1) - page, PROT_READ | PROT_WRITE)) *at = to;
}

static void connected(char *to, size_t room) {
    DIR *all = opendir("/sys/class/drm");
    *to = 0;
    for (struct dirent *e; all && (e = readdir(all));) {
        char path[300], status[16] = "";
        snprintf(path, sizeof path, "/sys/class/drm/%s/status", e->d_name);
        const int fd = open(path, O_RDONLY | O_CLOEXEC);
        if (fd < 0) continue;
        if (read(fd, status, sizeof status - 1) > 0 && *status == 'c') {
            const size_t used = strlen(to);
            snprintf(to + used, room - used, "%s ", e->d_name);
        }
        close(fd);
    }
    if (all) closedir(all);
}

static int find(struct dl_phdr_info *lib, size_t size, void *data) {
    (void)size; (void)data;
    if (!strstr(lib->dlpi_name, "/libmutter-") || strstr(lib->dlpi_name, "/mutter-")) return 0;
    const ElfW(Dyn) *d = NULL;
    for (int i = 0; i < lib->dlpi_phnum; i++)
        if (lib->dlpi_phdr[i].p_type == PT_DYNAMIC) d = (W)(lib->dlpi_addr + lib->dlpi_phdr[i].p_vaddr);
    const ElfW(Rela) *calls = NULL, *data_ = NULL; const ElfW(Sym) *names = NULL; const char *text = NULL; size_t n_calls = 0, n_data = 0;
    for (; d && d->d_tag != DT_NULL; d++) switch (d->d_tag) {
        case DT_JMPREL: calls = (W)d->d_un.d_ptr; break;
        case DT_PLTRELSZ: n_calls = d->d_un.d_val / sizeof *calls; break;
        case DT_RELA: data_ = (W)d->d_un.d_ptr; break;
        case DT_RELASZ: n_data = d->d_un.d_val / sizeof *data_; break;
        case DT_SYMTAB: names = (W)d->d_un.d_ptr; break;
        case DT_STRTAB: text = (W)d->d_un.d_ptr;
    }
    for (size_t i = 0; i < n_calls + n_data; i++) {
        const ElfW(Rela) *r = i < n_calls ? calls + i : data_ + (i - n_calls);
        if (!strcmp(text + names[ELF64_R_SYM(r->r_info)].st_name, "drmModeGetConnector")) entry = (W)(lib->dlpi_addr + r->r_offset);
    }
    return 1;
}

static void first(W backend) {
    char now[sizeof monitors];
    set(*(W **)backend + RESUME / 8, resume);
    connected(now, sizeof now);
    if (strcmp(now, monitors)) { resume(backend); return; }
    const W kms = ask_kms(backend), was = *entry;
    const unsigned changed = g_signal_lookup("resources-changed", **(GType **)kms);
    set(entry, (W)known);
    g_signal_handlers_block_matched(kms, BY_SIGNAL, changed, 0, 0, 0, 0);
    resume(backend);
    g_signal_handlers_unblock_matched(kms, BY_SIGNAL, changed, 0, 0, 0, 0);
    set(entry, was);
}

void g_io_module_unload(W module) { (void)module; }
void g_io_module_load(W module) {
    W (*const shell)(void) = (W (*)(void))dlsym(RTLD_DEFAULT, "shell_global_get"), backend = NULL;
    void (*const pause)(W) = (void (*)(W))dlsym(RTLD_DEFAULT, "meta_backend_pause");
    GType (*const type)(void) = (GType (*)(void))dlsym(RTLD_DEFAULT, "meta_backend_get_type");
    Query q = {0};
    (void)module;
    if (!shell || !pause) return;
    g_object_get(shell(), "backend", &backend, NULL);
    pause(backend);
    ask_kms = (W (*)(W))dlsym(RTLD_DEFAULT, "meta_backend_native_get_kms");
    known = (W (*)(int, uint32_t))dlsym(RTLD_DEFAULT, "drmModeGetConnectorCurrent");
    dl_iterate_phdr(find, NULL);
    if (type) g_type_query(type(), &q);
    if (entry && ask_kms && known && q.class_size == CLASS_SIZE) {
        W *const slot = *(W **)backend + RESUME / 8;
        connected(monitors, sizeof monitors);
        resume = (void (*)(W))*slot;
        set(slot, first);
    }
    g_object_unref(backend);
}
