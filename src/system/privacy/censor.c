/* Screen Privacy: what is drawn for the eye and what is drawn for a recording are two different pictures.
 *
 * Loaded into the shell by login@pharos/privacy.js. Every recording, screen share and screenshot is a painting of the
 * stage without a view behind it; PharosCensor, an effect on windows and notifications, covers its actor in exactly
 * those. Mutter has one short cut that copies the finished picture of the monitor instead of painting; while anything
 * is to be covered, the functions below do not let it take that.
 *
 * Properties of one effect:
 *   mode                       0 plain, 1 blurred, 2 pixelated, 3 one color, 4 not there at all
 *   apart                      not among the apps of a replay that shows chosen apps only
 *   left top right bottom      the part of the actor that is covered, without the shadow around a window; else all of it
 *   radius, color              of its corners; of mode 3 and of what shows through, as 0xrrggbb
 * and, the same whichever effect is asked:
 *   trusted                    the shell takes a picture for its own screen, an animation for example
 *   replay, only, bypass       the PipeWire node of Replay Buffer; it shows chosen apps only; it is not censored
 *   guard                      setting it closes the short cut; false afterwards: this Mutter is not the one we know
 */
#include <stdint.h>
#include <string.h>

typedef void *W;
typedef unsigned long GType;
typedef struct { GType type; const char *name; unsigned class_size, instance_size; } Query;
typedef struct { uint16_t class_size; void *base_init, *base_finalize, *class_init, *class_finalize; const void *class_data;
                 uint16_t instance_size, n_preallocs; void *instance_init; const void *value_table; } Info;
typedef struct { int x, y, width, height; } Rect;
typedef struct { unsigned signal, detail, run; } Hint;

extern GType g_type_from_name(const char *), g_type_register_static(GType, const char *, const Info *, int);
extern void g_type_query(GType, Query *), g_free(void *); extern GType *g_type_children(GType, unsigned *); extern void *g_type_class_peek(GType), *g_type_class_ref(GType), *g_type_class_peek_parent(void *); extern int g_type_class_get_instance_private_offset(void *);
extern void g_object_get(W, const char *, ...), g_object_unref(W), g_object_class_install_property(void *, unsigned, void *);
extern void *g_object_get_data(W, const char *), g_object_set_data(W, const char *, void *);
extern void *g_param_spec_int(const char *, const char *, const char *, int, int, int, int), *g_param_spec_uint(const char *, const char *, const char *, unsigned, unsigned, unsigned, int);
extern void *g_param_spec_float(const char *, const char *, const char *, float, float, float, int), *g_param_spec_boolean(const char *, const char *, const char *, int, int);
extern int g_value_get_int(const void *), g_value_get_boolean(const void *); extern unsigned g_value_get_uint(const void *); extern float g_value_get_float(const void *);
extern void g_value_set_int(void *, int), g_value_set_boolean(void *, int), g_value_set_uint(void *, unsigned), g_value_set_float(void *, float);
extern void *g_value_get_object(const void *);
extern unsigned g_signal_lookup(const char *, GType); extern unsigned long g_signal_add_emission_hook(unsigned, unsigned, void *, void *, void *);

extern W clutter_actor_meta_get_actor(W), clutter_paint_context_get_stage_view(W), clutter_actor_node_new(W, int), clutter_clip_node_new(void);
extern void clutter_paint_node_add_child(W, W), clutter_paint_node_unref(W); extern int clutter_actor_is_mapped(W);
extern void clutter_actor_get_size(W, float *, float *); extern float clutter_actor_get_resource_scale(W), ceilf(float), truncf(float), nearbyintf(float), fminf(float, float);
extern const void *clutter_actor_get_paint_volume(W); extern void clutter_paint_volume_get_origin(const void *, float *); extern float clutter_paint_volume_get_width(const void *), clutter_paint_volume_get_height(const void *);
extern W clutter_offscreen_effect_get_pipeline(W); extern int clutter_offscreen_effect_get_target_size(W, float *, float *);
extern W cogl_texture_get_context(W), cogl_pipeline_new(W), cogl_snippet_new(int, const char *, const char *);
extern int cogl_framebuffer_get_width(W), cogl_framebuffer_get_height(W);
extern void cogl_pipeline_set_layer_texture(W, int, W), cogl_pipeline_set_layer_filters(W, int, int, int), cogl_pipeline_set_layer_wrap_mode(W, int, int);
extern void cogl_snippet_set_replace(W, const char *), cogl_pipeline_add_snippet(W, W);
extern int cogl_pipeline_get_uniform_location(W, const char *); extern void cogl_pipeline_set_uniform_float(W, int, int, int, const float *);
extern W mtk_region_create_rectangle(const Rect *); extern void mtk_region_union_rectangle(W, const Rect *), mtk_region_unref(W);

/* The classes as Mutter 51 lays them out: GObjectClass, then the functions of each one. "guard" compares the sizes. */
#define FIRST 136
enum { SET_PROPERTY = 24, GET_PROPERTY = 32, FINALIZE = 48, PAINT = FIRST + 2 * 8 + 3 * 8, CREATE_PIPELINE = FIRST + 9 * 8, PAINT_TARGET = FIRST + 10 * 8,
       TO_BUFFER = FIRST + 3 * 8, TO_FRAMEBUFFER = FIRST + 4 * 8, EFFECT_SIZE = FIRST + 11 * 8, SOURCE_SIZE = FIRST + 14 * 8 };
#define AT(class, offset) (*(void **)((char *)(class) + (offset)))
typedef void (*Paint)(W, W, W, int);
typedef int (*ToBuffer)(W, int, int, int, int, int, uint8_t *, W, void **);
typedef int (*ToFramebuffer)(W, int, W, W, void **);

enum { PLAIN, BLUR, PIXELS, COLOR, GONE };
enum { DETACHED = 0, ACTOR_DIRTY = 1 };
typedef struct Own { struct Own *next, **from; W effect; int mode, apart, drawn; float box[4], radius; unsigned color; } Own;

static Own *all;                /* every effect there is */
static size_t own_at;           /* where ours begins in an instance */
static void *parent;
static int trusted, only, bypass, guarded, replaying;
static unsigned replay;

static Own *own(W effect) { return (Own *)((char *)effect + own_at); }

/* ---- how a covered actor looks */
/* Of every 32 pixels, or more on a dense screen, one color is left (the fifth smaller picture of the texture).
 * Old shaders (OpenGL ES 2, as in virtual machines) cannot name that picture: soft() gets it because its places lie as
 * close as the pixels do, mean() adds up 16 spots. */
static const char DECLARE[] =
    "uniform vec4 ph_edge; uniform vec2 ph_size; uniform vec3 ph_color; uniform vec3 ph_how;\n"
    "#if __VERSION__ >= 130\n"
    "vec4 ph_mean(vec2 uv) { return textureLod(cogl_sampler0, uv, log2(ph_how.z)); }\n"
    "#define ph_soft ph_mean\n"
    "#else\n"
    "vec4 ph_soft(vec2 uv) { return texture2D(cogl_sampler0, uv, log2(ph_how.z)); }\n"
    "vec4 ph_four(vec2 uv, vec2 o) { return texture2D(cogl_sampler0, uv - o * 1.5, -16.0) + texture2D(cogl_sampler0, uv - o * 0.5, -16.0) + texture2D(cogl_sampler0, uv + o * 0.5, -16.0) + texture2D(cogl_sampler0, uv + o * 1.5, -16.0); }\n"
    "vec4 ph_mean(vec2 uv) {\n"
    "  vec2 x = vec2(ph_how.z * 0.25 / ph_size.x, 0.0), y = vec2(0.0, ph_how.z * 0.25 / ph_size.y);\n"
    "  return (ph_four(uv - y * 1.5, x) + ph_four(uv - y * 0.5, x) + ph_four(uv + y * 0.5, x) + ph_four(uv + y * 1.5, x)) / 16.0;\n"
    "}\n"
    "#endif\n"
    "vec4 ph_at(vec2 at, vec2 n) {\n"      /* folded back at the edges; held there, soft() would lose its measure */
    "  vec2 e = 0.5 / n;\n"
    "  return ph_soft(ph_edge.xy + (1.0 - e - abs(1.0 - e * 2.0 - abs(at - e))) * (ph_edge.zw - ph_edge.xy));\n"
    "}\n"
    "vec4 ph_row(vec2 at, vec2 n) {\n"
    "  vec2 o = vec2(0.7 / n.x, 0.0);\n"
    "  return ph_at(at, n) + (ph_at(at - o, n) + ph_at(at + o, n)) * 0.7047 + (ph_at(at - o * 2.0, n) + ph_at(at + o * 2.0, n)) * 0.2466;\n"
    "}\n";
static const char REPLACE[] =
    "vec2 span = ph_edge.zw - ph_edge.xy, box = span * ph_size, at = (cogl_tex_coord0_in.xy - ph_edge.xy) / span;\n"
    "vec2 q = abs(at - 0.5) * box - box * 0.5 + ph_how.y;\n"
    "float d = min(max(q.x, q.y), 0.0) + length(max(q, vec2(0.0))) - ph_how.y;\n"
    "vec2 n = max(floor(box / ph_how.z), vec2(1.0)), o = vec2(0.0, 0.7 / n.y);\n"
    "vec4 c = vec4(0.0);\n"
    "if (ph_how.x < 1.5) c = (ph_row(at, n) + (ph_row(at - o, n) + ph_row(at + o, n)) * 0.7047 + (ph_row(at - o * 2.0, n) + ph_row(at + o * 2.0, n)) * 0.2466) / 8.425;\n"
    "else if (ph_how.x < 2.5) c = ph_mean(ph_edge.xy + (clamp(floor(at * n), vec2(0.0), n - 1.0) + 0.5) / n * span);\n"
    "cogl_color_out = vec4(c.rgb + ph_color * (1.0 - c.a), 1.0) * clamp(0.5 - d, 0.0, 1.0) * cogl_color_in.a;\n";

static W create_pipeline(W effect, W texture) {
    W pipeline = cogl_pipeline_new(cogl_texture_get_context(texture)), snippet = cogl_snippet_new(2048 /* the fragment */, DECLARE, NULL);
    (void)effect;
    cogl_pipeline_set_layer_texture(pipeline, 0, texture);
    cogl_pipeline_set_layer_wrap_mode(pipeline, 0, 0x812F /* to the edge */);
    cogl_snippet_set_replace(snippet, REPLACE);
    cogl_pipeline_add_snippet(pipeline, snippet);
    g_object_unref(snippet);
    return pipeline;
}
static void uniform(W pipeline, const char *name, int n, const float *value) {
    cogl_pipeline_set_uniform_float(pipeline, cogl_pipeline_get_uniform_location(pipeline, name), n, 1, value);
}
/* where the texture begins beside the actor: clutter's _clutter_actor_box_enlarge_for_effects */
static float begins(float start, float length) { return truncf(ceilf(start + length + 0.75f) - nearbyintf(length) - 3); }

/* a monitor that exists only to be sent somewhere has a view, too */
static int is_recording(W context) {
    W view = clutter_paint_context_get_stage_view(context), crtc = NULL;
    static GType virtual;
    if (trusted) return 0;
    if (!view) return 1;
    if (!virtual && !(virtual = g_type_from_name("MetaCrtcVirtual"))) return 0;
    g_object_get(view, "crtc", &crtc, NULL);
    if (!crtc) return 0;
    const int is = **(GType **)crtc == virtual;
    g_object_unref(crtc);
    return is;
}
static int mode_now(const Own *o) {
    if (replaying) {
        if (only && o->apart) return GONE;
        if (bypass) return PLAIN;
    }
    return o->mode;
}
static void paint(W effect, W node, W context, int flags) {
    (void)flags;
    Own *o = own(effect);
    const int mode = is_recording(context) ? mode_now(o) : PLAIN;
    if (mode == GONE) return;
    if (mode == PLAIN) {
        W actor = clutter_actor_node_new(clutter_actor_meta_get_actor(effect), -1);
        clutter_paint_node_add_child(node, actor);
        clutter_paint_node_unref(actor);
        return;
    }
    /* without a picture to cover it, clutter would paint the plain actor: then nothing is painted at all */
    W all_of_it = clutter_clip_node_new();
    o->drawn = 0;
    ((Paint)AT(parent, PAINT))(effect, all_of_it, context, ACTOR_DIRTY);
    if (o->drawn) clutter_paint_node_add_child(node, all_of_it);
    clutter_paint_node_unref(all_of_it);
}
static void paint_target(W effect, W node, W context) {
    Own *o = own(effect);
    W pipeline = clutter_offscreen_effect_get_pipeline(effect), actor = clutter_actor_meta_get_actor(effect);
    const void *volume = clutter_actor_get_paint_volume(actor);
    const float scale = ceilf(clutter_actor_get_resource_scale(actor));
    float end[2], start[3] = {0}, size[2];
    clutter_actor_get_size(actor, end, end + 1);
    float width = end[0], height = end[1];
    if (volume) {
        clutter_paint_volume_get_origin(volume, start);
        width = clutter_paint_volume_get_width(volume); height = clutter_paint_volume_get_height(volume);
    }
    if (o->box[2] > 0) { end[0] = o->box[2]; end[1] = o->box[3]; }
    clutter_offscreen_effect_get_target_size(effect, size, size + 1);
    const float x = begins(start[0], width), y = begins(start[1], height);
    const float edge[4] = {(o->box[0] - x) * scale / size[0], (o->box[1] - y) * scale / size[1], (end[0] - x) * scale / size[0], (end[1] - y) * scale / size[1]};
    const float color[3] = {(float)(o->color >> 16 & 255) / 255, (float)(o->color >> 8 & 255) / 255, (float)(o->color & 255) / 255};
    const float small = fminf(end[0] - o->box[0], end[1] - o->box[1]) / 3;      /* a notification is low */
    const float how[3] = {(float)mode_now(o), o->radius * scale, fminf(32, small) * scale};
    uniform(pipeline, "ph_edge", 4, edge); uniform(pipeline, "ph_size", 2, size); uniform(pipeline, "ph_color", 3, color); uniform(pipeline, "ph_how", 3, how);
    /* the parent sets plain filters each time; only these make clutter prepare the smaller pictures */
    cogl_pipeline_set_layer_filters(pipeline, 0, 0x2701 /* linear within the nearest smaller picture */, 0x2601);
    o->drawn = 1;
    ((void (*)(W, W, W))AT(parent, PAINT_TARGET))(effect, node, context);
}

static int covers(void) {
    for (const Own *o = all; o; o = o->next) {
        W actor = clutter_actor_meta_get_actor(o->effect);
        if (actor && clutter_actor_is_mapped(actor) && mode_now(o) != PLAIN) return 1;
    }
    return 0;
}

/* ---- effects that keep their last picture, like the glass of a menu: what they drew for the eye must not end up in a
 * recording, nor the other way round */
static Paint offscreen, blur;
static void anew(W effect, W node, W context, int flags, Paint plain) {
    static const char MARK[] = "pharos-recorded";
    if (is_recording(context) && covers()) {
        flags |= ACTOR_DIRTY;
        g_object_set_data(effect, MARK, effect);
    } else if (g_object_get_data(effect, MARK)) {
        flags |= ACTOR_DIRTY;
        g_object_set_data(effect, MARK, NULL);
    }
    plain(effect, node, context, flags);
}
static void paint_offscreen(W effect, W node, W context, int flags) { anew(effect, node, context, flags, offscreen); }
static void paint_blur(W effect, W node, W context, int flags) { anew(effect, node, context, flags, blur); }
/* in a class and in all those made from it that paint the same way */
static void take_over(GType type, Paint from, Paint to) {
    void *class = g_type_class_peek(type);
    unsigned n;
    if (!class || AT(class, PAINT) != (void *)from) return;
    AT(class, PAINT) = (void *)to;
    GType *made = g_type_children(type, &n);
    for (unsigned i = 0; i < n; i++) take_over(made[i], from, to);
    g_free(made);
}

/* ---- the short cut */
/* the node of a source; it lies in what mutter keeps to itself, so the shell compares it with what the recorder says */
static unsigned node_of(W source) {
    enum { NODE = 152 };
    return *(unsigned *)((char *)source + g_type_class_get_instance_private_offset(g_type_class_peek(g_type_from_name("MetaStreamSource"))) + NODE);
}
static unsigned ready[8];       /* the last streams that have begun */
static int has_begun(Hint *hint, unsigned n, const void *values, void *data) {
    static unsigned at;
    (void)hint; (void)n; (void)data;
    ready[at++ % 8] = node_of(g_value_get_object(values));
    return 1;
}
static int is_replay(W source) { return replay && node_of(source) == replay; }
static ToFramebuffer monitor_to_framebuffer;
static ToBuffer monitor_to_buffer, window_to_buffer;
static int to_framebuffer(W source, int phase, W framebuffer, W damage, void **error) {
    replaying = is_replay(source);
    const int cover = covers();
    if (cover && damage) {      /* what is blurred changes further around than what has changed below it */
        const Rect rect = {0, 0, cogl_framebuffer_get_width(framebuffer), cogl_framebuffer_get_height(framebuffer)};
        mtk_region_union_rectangle(damage, &rect);
    }
    const int done = monitor_to_framebuffer(source, cover ? DETACHED : phase, framebuffer, damage, error);
    replaying = 0;
    return done;
}
static int to_buffer(W source, int flags, int phase, int width, int height, int stride, uint8_t *data, W damage, void **error) {
    replaying = is_replay(source);
    const int cover = covers();
    W whole = NULL;
    if (cover) {
        const Rect rect = {0, 0, width, height};
        if (damage) mtk_region_union_rectangle(damage, &rect);
        else damage = whole = mtk_region_create_rectangle(&rect);
    }
    const int done = monitor_to_buffer(source, cover ? 0 : flags, cover ? DETACHED : phase, width, height, stride, data, damage, error);
    if (whole) mtk_region_unref(whole);
    replaying = 0;
    return done;
}
/* A single window that goes out through plain memory is read from its texture, past every effect: it stays black. */
static int from_window(W source, int flags, int phase, int width, int height, int stride, uint8_t *data, W damage, void **error) {
    W stream = NULL, window = NULL, actor;
    extern W meta_window_get_compositor_private(W);
    g_object_get(source, "stream", &stream, NULL);
    if (stream) { g_object_get(stream, "window", &window, NULL); g_object_unref(stream); }
    actor = window ? meta_window_get_compositor_private(window) : NULL;
    if (window) g_object_unref(window);
    for (const Own *o = all; o; o = o->next) {
        if (o->mode == PLAIN || clutter_actor_meta_get_actor(o->effect) != actor) continue;
        for (int i = 0; i < height; i++) memset(data + (size_t)i * (size_t)stride, 0, (size_t)width * 4);
        return 1;
    }
    return window_to_buffer(source, flags, phase, width, height, stride, data, damage, error);
}
static int sized(GType type, unsigned size) {
    Query q = {0};
    g_type_query(type, &q);
    return q.class_size == size;
}
/* Mutter knows these classes only from the first recording on, so this is asked at the start of each one. */
static int guard(void) {
    const GType monitor = g_type_from_name("MetaStreamSourceMonitor"), window = g_type_from_name("MetaStreamSourceWindow"), source = g_type_from_name("MetaStreamSource");
    void *class;
    static int hooked;
    if (monitor && !monitor_to_buffer) {
        if (!sized(monitor, SOURCE_SIZE)) return 0;
        class = g_type_class_ref(monitor);
        monitor_to_buffer = (ToBuffer)AT(class, TO_BUFFER); monitor_to_framebuffer = (ToFramebuffer)AT(class, TO_FRAMEBUFFER);
        AT(class, TO_BUFFER) = (void *)to_buffer; AT(class, TO_FRAMEBUFFER) = (void *)to_framebuffer;
    }
    if (window && !window_to_buffer) {
        if (!sized(window, SOURCE_SIZE)) return 0;
        class = g_type_class_ref(window);
        window_to_buffer = (ToBuffer)AT(class, TO_BUFFER);
        AT(class, TO_BUFFER) = (void *)from_window;
    }
    if (source && !hooked) hooked = g_signal_add_emission_hook(g_signal_lookup("ready", source), 0, (void *)has_begun, NULL, NULL) != 0;
    return 1;
}

/* ---- the class */
enum { MODE = 1, APART, LEFT, TOP, RIGHT, BOTTOM, RADIUS, COLOR_, TRUSTED, REPLAY, ONLY, BYPASS, GUARD };
static void set_property(W effect, unsigned id, const void *value, void *spec) {
    Own *o = own(effect);
    (void)spec;
    switch (id) {
    case MODE: o->mode = g_value_get_int(value); return;
    case APART: o->apart = g_value_get_boolean(value); return;
    case LEFT: case TOP: case RIGHT: case BOTTOM: o->box[id - LEFT] = g_value_get_float(value); return;
    case RADIUS: o->radius = g_value_get_float(value); return;
    case COLOR_: o->color = g_value_get_uint(value); return;
    case TRUSTED: trusted = g_value_get_boolean(value); return;
    case REPLAY:
        replay = 0;
        for (int i = 0; i < 8; i++) if (ready[i] == g_value_get_uint(value)) replay = ready[i];
        return;
    case ONLY: only = g_value_get_boolean(value); return;
    case BYPASS: bypass = g_value_get_boolean(value); return;
    case GUARD: guarded = guard(); return;
    }
}
static void get_property(W effect, unsigned id, void *value, void *spec) {
    const Own *o = own(effect);
    (void)spec;
    switch (id) {
    case MODE: g_value_set_int(value, o->mode); break;
    case APART: g_value_set_boolean(value, o->apart); break;
    case LEFT: case TOP: case RIGHT: case BOTTOM: g_value_set_float(value, o->box[id - LEFT]); break;
    case RADIUS: g_value_set_float(value, o->radius); break;
    case COLOR_: g_value_set_uint(value, o->color); break;
    case TRUSTED: g_value_set_boolean(value, trusted); break;
    case REPLAY: g_value_set_uint(value, replay); break;
    case ONLY: g_value_set_boolean(value, only); break;
    case BYPASS: g_value_set_boolean(value, bypass); break;
    case GUARD: g_value_set_boolean(value, guarded); break;
    }
}
static void finalize(W effect) {
    Own *o = own(effect);
    if ((*o->from = o->next)) o->next->from = o->from;
    ((void (*)(W))AT(parent, FINALIZE))(effect);
}
static void instance_init(W effect, void *class) {
    Own *o = own(effect);
    (void)class;
    *o = (Own){.next = all, .from = &all, .effect = effect};
    if (all) all->from = &o->next;
    all = o;
}
static void class_init(void *class, void *data) {
    enum { BOTH = 3 };          /* can be read and written */
    (void)data;
    parent = g_type_class_peek_parent(class);
    AT(class, SET_PROPERTY) = (void *)set_property; AT(class, GET_PROPERTY) = (void *)get_property; AT(class, FINALIZE) = (void *)finalize;
    AT(class, PAINT) = (void *)paint; AT(class, CREATE_PIPELINE) = (void *)create_pipeline;
    AT(class, PAINT_TARGET) = (void *)paint_target;
    g_object_class_install_property(class, MODE, g_param_spec_int("mode", NULL, NULL, PLAIN, GONE, PLAIN, BOTH));
    g_object_class_install_property(class, APART, g_param_spec_boolean("apart", NULL, NULL, 0, BOTH));
    static const char *const EDGE[] = {"left", "top", "right", "bottom"};
    for (unsigned i = 0; i < 4; i++) g_object_class_install_property(class, LEFT + i, g_param_spec_float(EDGE[i], NULL, NULL, 0, 65536, 0, BOTH));
    g_object_class_install_property(class, RADIUS, g_param_spec_float("radius", NULL, NULL, 0, 4096, 0, BOTH));
    g_object_class_install_property(class, COLOR_, g_param_spec_uint("color", NULL, NULL, 0, 0xffffff, 0, BOTH));
    g_object_class_install_property(class, TRUSTED, g_param_spec_boolean("trusted", NULL, NULL, 0, BOTH));
    g_object_class_install_property(class, REPLAY, g_param_spec_uint("replay", NULL, NULL, 0, 0xffffffffu, 0, BOTH));
    g_object_class_install_property(class, ONLY, g_param_spec_boolean("only", NULL, NULL, 0, BOTH));
    g_object_class_install_property(class, BYPASS, g_param_spec_boolean("bypass", NULL, NULL, 0, BOTH));
    g_object_class_install_property(class, GUARD, g_param_spec_boolean("guard", NULL, NULL, 0, BOTH));
}
/* The shell loads it as a module of Gio. The type is there if this Mutter is the one we know, else it is missing. */
void g_io_module_unload(W module) { (void)module; }
void g_io_module_load(W module) {
    const GType effect = g_type_from_name("ClutterOffscreenEffect");
    Query q = {0};
    (void)module;
    if (!effect || g_type_from_name("PharosCensor")) return;
    g_type_query(effect, &q);
    if (q.class_size != EFFECT_SIZE) return;
    own_at = (q.instance_size + 15u) & ~15u;
    offscreen = (Paint)AT(g_type_class_ref(effect), PAINT);
    take_over(effect, offscreen, paint_offscreen);
    const GType soft = g_type_from_name("ShellBlurEffect");
    if (soft) {
        blur = (Paint)AT(g_type_class_ref(soft), PAINT);
        take_over(soft, blur, paint_blur);
    }
    const Info info = {.class_size = (uint16_t)q.class_size, .class_init = (void *)class_init,
                       .instance_size = (uint16_t)(own_at + sizeof(Own)), .instance_init = (void *)instance_init};
    g_type_register_static(effect, "PharosCensor", &info, 0);
}
