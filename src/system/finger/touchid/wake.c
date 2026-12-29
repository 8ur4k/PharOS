/* Tells a T2 what the start-up program of a Mac tells it before macOS begins; without it the part of the chip that knows the
 * fingers sleeps. It goes through the SMC. Linux lets a program there only while no driver has taken anything of its place,
 * and apple-gmux does so early, so this runs in the initial system before the first driver is loaded (module-setup.sh). The
 * chip then needs some seconds; nobody waits for them here. What went wrong stands in the kernel's log. */
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <time.h>
#include <unistd.h>

enum { READ = 0x10, WRITE = 0x11, KEY = 0x78, INDEX = 0x7e, SIZE = 0x7d, ORDER = 0x7f, STATUS = 0x4005, READY = 0x20 };
static volatile uint8_t *smc;

static _Noreturn void end(const char *why, const char *what) {
    FILE *log = fopen("/dev/kmsg", "w");
    if (log)
        fprintf(log, "<4>pharos-wake: %s%s\n", why, what);
    exit(1);
}

static void give(int order, const char *key) {
    uint32_t name;
    memcpy(&name, key, 4);
    *(volatile uint32_t *)(smc + KEY) = name;
    smc[INDEX] = 0;
    smc[ORDER] = order;
    for (int i = 0; !(smc[STATUS] & READY); i++) {
        if (i == 1000)
            end("no answer to ", key);
        nanosleep(&(struct timespec){.tv_nsec = 1000000}, NULL);
    }
    if (smc[ORDER])
        end("refused: ", key);
}

static void clear(void) {
    if (smc[STATUS])
        smc[STATUS] = 0;
}

static void put(const char *key, const uint8_t *data, int size) {
    clear();
    for (int i = 0; i < size; i++)
        smc[i] = data[i];
    smc[SIZE] = size;
    give(WRITE, key);
}

int main(void) {
    char line[256];
    unsigned long start = 0, last = 0;
    uint32_t version[6];
    uint8_t told[32] = {1, 1};
    FILE *f = fopen("/proc/iomem", "r");
    while (f && fgets(line, sizeof line, f)) {
        if (strstr(line, " : APP0001:00\n") && sscanf(line, " %lx-%lx", &start, &last) == 2)
            break;
    }
    if (!start || last - start < STATUS)
        end("the SMC is not where it should be", "");
    f = fopen("/sys/class/dmi/id/bios_version", "r");
    const char *at = f && fgets(line, sizeof line, f) ? strstr(line, "(iBridge: ") : NULL;
    if (!at || sscanf(at, "(iBridge: %u.%u.%u.%u.%u,%u", version, version + 1, version + 2, version + 3, version + 4, version + 5) != 6)
        end("the version of the chip is unknown", "");
    int fd = open("/dev/mem", O_RDWR | O_SYNC);
    smc = mmap(NULL, last + 1 - start, PROT_READ | PROT_WRITE, MAP_SHARED, fd, start);
    if (smc == MAP_FAILED)
        end("the SMC is taken already", "");
    clear();
    give(READ, "EFMV");
    for (int i = 0; i < 32; i++) {
        if (smc[i] != (i ? 0 : 0xfe))
            return 0;       // somebody has told it already
    }
    memcpy(told + 4, version, sizeof version);
    put("EFMV", told, 32);
    put("EFMS", (uint8_t[]){0}, 1);
    put("EFBS", (uint8_t[]){0x11}, 1);
    return 0;
}
