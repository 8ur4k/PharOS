/* What camera.c does for share.c. */
#ifndef CAMERA_H
#define CAMERA_H
#include "connect.h"

enum { CAMERA_PIECE = 1200, CAMERA_WIDTH = 1280, CAMERA_HEIGHT = 720, CAMERA_BYTES = CAMERA_WIDTH * CAMERA_HEIGHT * 2 };

typedef struct Reel Reel;
/* our camera for the computer of this name: pieces of at most CAMERA_PIECE bytes, given from another thread */
Reel *camera_film(const char *name, void (*piece)(void *, const u8 *, size_t), void *with);
void camera_whole(Reel *r);             /* the next picture has to stand for itself, because a piece was lost */
/* pieces back into pictures (YUY2, CAMERA_BYTES), also given from another thread */
Reel *camera_show(void (*picture)(void *, const u8 *, size_t), void *with);
void camera_feed(Reel *r, const u8 *piece, size_t n);
void camera_end(Reel *r);
#endif
