/* The pictures of a camera on their way to another computer: H.264 in pieces that fit into a packet (RTP), made and undone
 * by GStreamer, which is loaded only when a camera is used for the first time. */
#include <dlfcn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "camera.h"

static struct {
    void (*init)(int *, char ***); void *(*parse)(const char *, void **), *(*find)(const char *);
    void *(*by_name)(void *, const char *); int (*set_state)(void *, int), (*send_event)(void *, void *); void (*unref)(void *);
    void *(*buffer)(const void *, size_t); size_t (*size)(void *), (*extract)(void *, size_t, void *, size_t); void *(*sample_buffer)(void *); void (*unref_mini)(void *);
} gst;
static struct { int (*push)(void *, void *); void *(*pull)(void *); } app;
static void *(*key_unit)(u64, int, unsigned);
static unsigned long (*on_signal)(void *, const char *, void (*)(void), void *, void *, int);

struct Reel { void *line, *in, *out; void (*piece)(void *, const u8 *, size_t); void *with; };

static void load(void *to, size_t n, const char *lib, const char *const *names) {
    void *l = dlopen(lib, RTLD_NOW), **at = to;
    for (size_t i = 0; i < n; i++) if (!l || !(at[i] = dlsym(l, names[i]))) { fprintf(stderr, "%s lacks %s\n", lib, names[i]); exit(1); }
}
static void load_gstreamer(void) {
    if (gst.init) return;
    load(&gst, sizeof gst / sizeof(void *), "libgstreamer-1.0.so.0", (const char *const[]){"gst_init", "gst_parse_launch", "gst_element_factory_find", "gst_bin_get_by_name",
        "gst_element_set_state", "gst_element_send_event", "gst_object_unref", "gst_buffer_new_memdup", "gst_buffer_get_size", "gst_buffer_extract", "gst_sample_get_buffer",
        "gst_mini_object_unref"});
    load(&app, 2, "libgstapp-1.0.so.0", (const char *const[]){"gst_app_src_push_buffer", "gst_app_sink_pull_sample"});
    load(&key_unit, 1, "libgstvideo-1.0.so.0", (const char *const[]){"gst_video_event_new_upstream_force_key_unit"});
    load(&on_signal, 1, "libgobject-2.0.so.0", (const char *const[]){"g_signal_connect_data"});
    gst.init(NULL, NULL);
}
static int has(const char *element) {
    void *e = gst.find(element);
    if (e) gst.unref(e);
    return !!e;
}
/* in a thread of GStreamer */
static int ready(void *sink, Reel *r) {
    static _Thread_local u8 *all;
    static _Thread_local size_t room;
    void *sample = app.pull(sink);
    if (!sample) return 0;
    void *b = gst.sample_buffer(sample);
    const size_t n = gst.size(b);
    if (n > room) all = need(realloc(all, room = n));
    gst.extract(b, 0, all, n);
    gst.unref_mini(sample);
    r->piece(r->with, all, n);
    return 0;
}
static Reel *begin(const char *text, void (*piece)(void *, const u8 *, size_t), void *with) {
    Reel *r = need(calloc(1, sizeof *r));
    r->piece = piece; r->with = with;
    if (!(r->line = gst.parse(text, NULL))) { fprintf(stderr, "camera: %s\n", text); exit(1); }
    r->in = gst.by_name(r->line, "in"); r->out = gst.by_name(r->line, "out");
    on_signal(r->out, "new-sample", (void (*)(void))ready, r, NULL, 0);
    gst.set_state(r->line, 4 /* PLAYING */);
    return r;
}

#define SIZE "width=1280,height=720"
Reel *camera_film(const char *name, void (*piece)(void *, const u8 *, size_t), void *with) {
    char text[1400], plain[64];
    size_t n = 0;
    load_gstreamer();
    for (; *name && n < sizeof plain - 1; name++) plain[n++] = strchr("\"\\", *name) ? ' ' : *name;
    plain[n] = 0;
    const char *card = has("vah264enc") ? "vah264enc" : has("vah264lpenc") ? "vah264lpenc" : NULL;
    n = snprintf(text, sizeof text, "pipewiresrc do-timestamp=true stream-properties=\"props,pharos.connect=(string)true,application.name=(string)\\\"%s\\\"\" ! "
        "capsfilter caps=\"video/x-raw," SIZE ",framerate=30/1;image/jpeg," SIZE ";image/jpeg;video/x-raw\" ! decodebin ! queue max-size-buffers=2 leaky=downstream ! videoconvertscale ! "
        "videorate skip-to-first=true ! video/x-raw," SIZE ",framerate=30/1,pixel-aspect-ratio=1/1,format=%s ! ", plain, card ? "NV12" : "I420");
    if (card) n += snprintf(text + n, sizeof text - n, "%s rate-control=cbr bitrate=5000 key-int-max=90 b-frames=0 ref-frames=1", card);
    else n += snprintf(text + n, sizeof text - n, "openh264enc usage-type=camera complexity=low rate-control=bitrate bitrate=4000000 gop-size=90 multi-thread=4 slice-mode=n-slices num-slices=4");
    snprintf(text + n, sizeof text - n, " ! h264parse ! rtph264pay mtu=%d config-interval=-1 aggregate-mode=zero-latency ! appsink name=out emit-signals=true sync=false max-buffers=600", CAMERA_PIECE);
    return begin(text, piece, with);
}
Reel *camera_show(void (*picture)(void *, const u8 *, size_t), void *with) {
    char text[600];
    load_gstreamer();
    snprintf(text, sizeof text, "appsrc name=in is-live=true do-timestamp=true format=time caps=\"application/x-rtp,media=video,encoding-name=H264,clock-rate=90000,payload=96\" ! "
        "rtpjitterbuffer latency=30 ! rtph264depay wait-for-keyframe=true ! h264parse ! %s ! videoconvertscale ! video/x-raw," SIZE ",format=YUY2,pixel-aspect-ratio=1/1 ! appsink name=out emit-signals=true sync=false max-buffers=1 drop=true",
        has("vah264dec") ? "vah264dec" : has("avdec_h264") ? "avdec_h264" : "openh264dec");
    return begin(text, picture, with);
}
void camera_feed(Reel *r, const u8 *piece, size_t n) { app.push(r->in, gst.buffer(piece, n)); }
void camera_whole(Reel *r) { gst.send_event(r->out, key_unit(~0ull, 1, 0)); }
void camera_end(Reel *r) {
    gst.set_state(r->line, 1 /* NULL */);
    if (r->in) gst.unref(r->in);
    gst.unref(r->out); gst.unref(r->line); free(r);
}
