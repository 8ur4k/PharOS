/* Two things the desktop needs for PharOS Connect and that Mutter does not offer to JavaScript. Loaded into the shell by
 * connect.js.
 *
 * PharosCopied  Something copied on the other computer that can be pasted in several forms: with its formatting, without
 *               it, as files. Its property "forms", a{say}, holds what there is: the kind (MIME) and the bytes of it.
 * PharosMouse   While "away" is set the mouse belongs to nobody here; its signals tell all it does as it comes, each with
 *               two numbers: "moved" x and y, also when the pointer stands at the edge of the screen; "pressed" the
 *               button and whether it is down; "rolled" x and y, in notches of a wheel.
 */
#include <stdint.h>

typedef void *W;
typedef unsigned long GType;
typedef struct { GType type; const char *name; unsigned class_size, instance_size; } Query;
typedef struct { uint16_t class_size; void *base_init, *base_finalize, *class_init, *class_finalize; const void *class_data;
                 uint16_t instance_size, n_preallocs; void *instance_init; const void *value_table; } Info;

extern GType g_type_from_name(const char *), g_type_register_static(GType, const char *, const Info *, int);
extern void g_type_query(GType, Query *);
extern void g_object_class_install_property(void *, unsigned, void *), g_object_set_data_full(W, const char *, void *, void *), g_object_unref(void *);
extern void *g_object_get_data(W, const char *), *g_value_dup_variant(const void *);
extern void *g_param_spec_variant(const char *, const char *, const char *, const void *, void *, int);
extern void *g_variant_lookup_value(void *, const char *, const void *), *g_variant_get_data_as_bytes(void *), *g_variant_get_child_value(void *, unsigned long);
extern unsigned long g_variant_n_children(void *); extern void g_variant_get(void *, const char *, ...), g_variant_unref(void *), g_bytes_unref(void *);
extern void *g_list_append(void *, void *), *g_memory_input_stream_new_from_bytes(void *);
extern W g_task_new(W, W, void *, void *); extern void g_task_return_pointer(W, void *, void *), g_task_return_new_error(W, unsigned, int, const char *, ...); extern void *g_task_propagate_pointer(W, void **);
extern unsigned g_io_error_quark(void);
extern void *g_param_spec_boolean(const char *, const char *, const char *, int, int); extern int g_value_get_boolean(const void *);
extern unsigned g_signal_new(const char *, GType, int, unsigned, void *, void *, void *, GType, unsigned, ...); extern void g_signal_emit(W, unsigned, unsigned, ...);
extern unsigned clutter_event_add_filter(W, void *, void *, void *);
extern int clutter_event_type(const void *), clutter_event_get_relative_motion(const void *, double *, double *, double *, double *, double *, double *);
extern unsigned clutter_event_get_button(const void *); extern int clutter_event_get_scroll_direction(const void *); extern void clutter_event_get_scroll_delta(const void *, double *, double *);

/* The class as Mutter 51 lays it out: GObjectClass, then its own five functions. */
enum { SET_PROPERTY = 24, GET_MIMETYPES = 152, READ_ASYNC = 160, READ_FINISH = 168, CLASS_SIZE = 176 };
enum { NOT_SUPPORTED = 15, WRITABLE = 2, FORMS = 1, AWAY = 1, MOTION = 3, PRESS = 6, RELEASE = 7, SCROLL = 8, SMOOTH = 4, RUN_LAST = 2, OBJECT = 80, NOTHING = 4, DOUBLE = 60 };
#define AT(class, offset) (*(void **)((char *)(class) + (offset)))
#define TYPE(text) ((const void *)(text))

static void set_property(W source, unsigned id, const void *value, void *spec) {
    (void)id; (void)spec;
    g_object_set_data_full(source, "pharos-forms", g_value_dup_variant(value), g_variant_unref);
}
static void *get_mimetypes(W source) {
    void *forms = g_object_get_data(source, "pharos-forms"), *list = 0;
    for (unsigned long i = 0; i < g_variant_n_children(forms); i++) {
        void *one = g_variant_get_child_value(forms, i);
        char *kind;
        g_variant_get(one, "{s@ay}", &kind, 0);
        list = g_list_append(list, kind);
        g_variant_unref(one);
    }
    return list;
}
static void read_async(W source, const char *kind, W cancellable, void *done, void *data) {
    const W task = g_task_new(source, cancellable, done, data);
    void *form = g_variant_lookup_value(g_object_get_data(source, "pharos-forms"), kind, TYPE("ay"));
    if (form) {
        void *bytes = g_variant_get_data_as_bytes(form);
        g_task_return_pointer(task, g_memory_input_stream_new_from_bytes(bytes), g_object_unref);
        g_bytes_unref(bytes); g_variant_unref(form);
    } else g_task_return_new_error(task, g_io_error_quark(), NOT_SUPPORTED, "%s", kind);
    g_object_unref(task);
}
static void *read_finish(W source, W result, void **error) { (void)source; return g_task_propagate_pointer(result, error); }

static unsigned moved, pressed, rolled;
static W mouse;                 /* the one that is away */
static int look(const void *event, W actor, void *data) {
    double x, y, way[4];
    (void)actor; (void)data;
    if (!mouse) return 0;
    const int what = clutter_event_type(event);
    if (what == MOTION) {
        if (clutter_event_get_relative_motion(event, &x, &y, way, way + 1, way + 2, way + 3)) g_signal_emit(mouse, moved, 0, x, y);
    } else if (what == PRESS || what == RELEASE) g_signal_emit(mouse, pressed, 0, (double)clutter_event_get_button(event), (double)(what == PRESS));
    else if (what == SCROLL) {      /* a wheel also tells whole notches, in other events */
        if (clutter_event_get_scroll_direction(event) != SMOOTH) return 1;
        clutter_event_get_scroll_delta(event, &x, &y);
        g_signal_emit(mouse, rolled, 0, x, y);
    } else return 0;
    return 1;
}
/* the filter stays once it is there: it may be running just now */
static void set_away(W one, unsigned id, const void *value, void *spec) {
    static unsigned filter;
    (void)id; (void)spec;
    if (!filter) filter = clutter_event_add_filter(0, look, 0, 0);
    mouse = g_value_get_boolean(value) ? one : 0;
}

static void mouse_init(void *class) {
    AT(class, SET_PROPERTY) = set_away;
    g_object_class_install_property(class, AWAY, g_param_spec_boolean("away", 0, 0, 0, WRITABLE));
    const GType type = *(GType *)class;
    moved = g_signal_new("moved", type, RUN_LAST, 0, 0, 0, 0, NOTHING, 2, (GType)DOUBLE, (GType)DOUBLE);
    pressed = g_signal_new("pressed", type, RUN_LAST, 0, 0, 0, 0, NOTHING, 2, (GType)DOUBLE, (GType)DOUBLE);
    rolled = g_signal_new("rolled", type, RUN_LAST, 0, 0, 0, 0, NOTHING, 2, (GType)DOUBLE, (GType)DOUBLE);
}
static void copied_init(void *class) {
    AT(class, SET_PROPERTY) = set_property;
    AT(class, GET_MIMETYPES) = get_mimetypes;
    AT(class, READ_ASYNC) = read_async;
    AT(class, READ_FINISH) = read_finish;
    g_object_class_install_property(class, FORMS, g_param_spec_variant("forms", 0, 0, TYPE("a{say}"), 0, WRITABLE));
}
/* The shell loads it as a module of Gio. The types are there if this Mutter is the one we know, else they are missing. */
void g_io_module_unload(W module) { (void)module; }
void g_io_module_load(W module) {
    const GType source = g_type_from_name("MetaSelectionSource");
    Query q = {0};
    (void)module;
    if (!source || g_type_from_name("PharosCopied")) return;
    g_type_query(source, &q);
    if (q.class_size != CLASS_SIZE) return;
    const Info copied = {.class_size = (uint16_t)q.class_size, .class_init = (void *)copied_init, .instance_size = (uint16_t)q.instance_size};
    g_type_register_static(source, "PharosCopied", &copied, 0);
    g_type_query(OBJECT, &q);
    const Info mouse = {.class_size = (uint16_t)q.class_size, .class_init = (void *)mouse_init, .instance_size = (uint16_t)q.instance_size};
    g_type_register_static(OBJECT, "PharosMouse", &mouse, 0);
}
