/* The element "pharoseven" of GStreamer: lets no more pictures through than "fps" in a second, and none that is not
 * newer than the one before. Mutter sends about twice as many as it was asked for, and now and then two with the same
 * time; the second of them has no time any more behind h264parse, and the whole recording ends with "Buffer has no PTS".
 * It is GStreamer's "identity" with a guard at its entrance. */
#include <stdint.h>

typedef void *W;
typedef unsigned long GType;
typedef struct { GType type; const char *name; unsigned class_size, instance_size; } Query;
typedef struct { uint16_t class_size; void *base_init, *base_finalize, *class_init, *class_finalize; const void *class_data;
                 uint16_t instance_size, n_preallocs; void *instance_init; const void *value_table; } Info;
typedef struct { int type; unsigned long id; void *data; } Probe;       /* only its beginning */
typedef struct { uint64_t step, last, due; } Even;                      /* ns */

extern GType g_type_register_static(GType, const char *, const Info *, int), gst_element_factory_get_element_type(W);
extern void g_type_query(GType, Query *), gst_object_unref(W), g_object_class_install_property(void *, unsigned, void *);
extern void *g_param_spec_uint(const char *, const char *, const char *, unsigned, unsigned, unsigned, int);
extern unsigned g_value_get_uint(const void *);
extern W gst_element_factory_find(const char *), gst_plugin_feature_load(W), gst_element_get_static_pad(W, const char *);
extern unsigned long gst_pad_add_probe(W, int, void *, void *, void *);
extern int gst_element_register(W, const char *, unsigned, GType);

enum { DROP, PASS, BUFFERS = 1 << 4, WRITE_ONLY = 2, NONE = 0, SECOND = 1000000000 };
#define SET_PROPERTY(class) (((void **)(class))[3])
#define TIME(buffer) (*(uint64_t *)((char *)(buffer) + 72))             /* GST_BUFFER_PTS */
static unsigned size;           /* of identity; what is ours comes after it */
static Even *of(W element) { return (Even *)((char *)element + size); }

static int guard(W pad, Probe *probe, Even *e) {
    (void)pad;
    uint64_t now = TIME(probe->data);
    /* pictures of a screen never come at exactly the right moment */
    if (now <= e->last || now + e->step / 4 < e->due) return DROP;
    e->last = now;
    e->due = (e->due + e->step > now ? e->due : now) + e->step;
    return PASS;
}
static void set(W element, unsigned id, const void *value, void *spec) { (void)id; (void)spec; of(element)->step = SECOND / g_value_get_uint(value); }
static void class_init(void *class) {
    SET_PROPERTY(class) = (void *)set;
    g_object_class_install_property(class, 1, g_param_spec_uint("fps", "fps", "Most pictures in a second", 1, 1000, 60, WRITE_ONLY));
}
static void init(W element) {
    W pad = gst_element_get_static_pad(element, "sink");
    gst_pad_add_probe(pad, BUFFERS, (void *)guard, of(element), 0);
    gst_object_unref(pad);
}
static int start(W plugin) {
    W found = gst_element_factory_find("identity"), identity = found ? gst_plugin_feature_load(found) : 0;
    if (!identity) return 0;
    Query q;
    g_type_query(gst_element_factory_get_element_type(identity), &q);
    size = (q.instance_size + 7) & ~7u;
    Info info = { .class_size = q.class_size, .class_init = (void *)class_init, .instance_size = size + sizeof(Even), .instance_init = (void *)init };
    return gst_element_register(plugin, "pharoseven", NONE, g_type_register_static(q.type, "PharosEven", &info, 0));
}

static const struct {
    int major, minor; const char *name, *about; int (*init)(W); const char *version, *license, *source, *package, *origin, *date; void *reserved[4];
} description = { 1, 0, "pharoseven", "Pictures of a screen at an even pace", start, "1", "GPL", "pharos", "PharOS", "https://github.com/8ur4k/PharOS", 0, { 0 } };
const void *gst_plugin_pharoseven_get_desc(void) { return &description; }
