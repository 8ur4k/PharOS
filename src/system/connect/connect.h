/* What pharos-connect.c lends to share.c. */
#ifndef CONNECT_H
#define CONNECT_H
#include <stddef.h>
#include <stdint.h>

typedef uint8_t u8;
typedef uint16_t u16;
typedef uint32_t u32;
typedef uint64_t u64;

enum { SPEAKER = 1, MICROPHONE = 2, CAMERA = 4 };       /* what a computer gives */

void die(const char *why);
void *need(void *p);
u64 now(void);                                          /* ms */
void hex(char *to, const u8 *from, size_t n);
int unhex(u8 *to, const char *from, size_t n);
void chance(void *to, size_t n);
void load_ssl(void);
int cipher(int seal, const u8 key[32], u64 count, const u8 *extra, size_t extra_n, const u8 *in, size_t n, u8 *out);
int to_service(void);

int share(char **names);                                /* what the devices of the others are called: speaker, microphone, camera */
#endif
