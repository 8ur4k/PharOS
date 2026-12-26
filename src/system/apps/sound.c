/* Settings > Sound: volume and devices of each app, and the order in which devices take over. The work is done by
 * system/sound/sound.lua inside WirePlumber; what it keeps stands in its metadata "pharos-sound" as JSON. pw-metadata
 * reads it out, and again whenever something has changed, as long as the page is open. */
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include "toolkit.h"

#define MOST 300
enum { APPS, SINKS, SOURCES, HERE, STREAMS, PARTS };
static const char *const PART[PARTS] = {"apps", "audio.sink", "audio.source", "here", "streams"};
static const char *const SIDE[2] = { "out", "in" };

typedef struct Page Page;
typedef struct One One;
typedef struct { One *one; const char *key; W mute, scale, percent, device; const char *name[64]; unsigned away; } Side;   /* away: chosen, not connected */
struct One { Page *p; char id[256], *name; W row; Side side[2]; };
struct Page {
    W writing, group[3], order[2][64], none;           /* group: apps, output, input */
    Ear *ear;
    W part[PARTS];                      /* JSON */
    int changed[PARTS], n, orders[2], loading;
    One *one[64];
    int closed;
};

static W json_array_of(Page *p, int part) { return p->part[part] ? json_node_get_array(p->part[part]) : NULL; }
static const char *word(W object, const char *key) { return json_object_has_member(object, key) ? json_object_get_string_member(object, key) : NULL; }

/* ---- writing: one after the other, so a slider that is being moved starts no more than the computer can follow */
static void write_next(Page *p);
static void written(W tool, W result, void *data) {
    Page *p = data;
    g_subprocess_wait_finish(tool, result, NULL);
    g_object_unref(tool);
    p->writing = NULL;
    if (p->closed) free(p); else write_next(p);
}
static void write_next(Page *p) {
    for (int i = 0; i < PARTS && !p->writing; i++) if (p->changed[i]) {
        char *text = json_to_string(p->part[i], 0);
        p->changed[i] = 0;
        p->writing = g_subprocess_new(1 << 3, NULL, "pw-metadata", "-n", "pharos-sound", "0", PART[i], text, "Spa:String:JSON", NULL);
        if (p->writing) g_subprocess_wait_async(p->writing, NULL, written, p);
        g_free(text);
    }
}
static void change(Page *p, int part) { p->changed[part] = 1; write_next(p); }

/* what was chosen for this app on this side; made if "make" */
static W wish(Page *p, const char *id, const char *name, const char *side, int make) {
    W all = p->part[APPS] ? json_node_get_object(p->part[APPS]) : NULL, app, one;
    if (!all) return NULL;
    if (!json_object_has_member(all, id)) {
        if (!make) return NULL;
        json_object_set_object_member(all, id, app = json_object_new());
        json_object_set_string_member(app, "name", name);
    }
    app = json_object_get_object_member(all, id);
    if (!json_object_has_member(app, side)) {
        if (!make) return NULL;
        json_object_set_object_member(app, side, one = json_object_new());
    }
    return json_object_get_object_member(app, side);
}

/* ---- the apps */
static void tell(One *o) {
    int percent[2];
    char text[200], number[2][32];
    o->p->loading = 1;
    for (int i = 0; i < 2; i++) {
        Side *s = &o->side[i];
        W w = wish(o->p, o->id, o->name, s->key, 0);
        const int muted = w && json_object_has_member(w, "muted") && json_object_get_boolean_member(w, "muted");
        const char *device = w ? word(w, "device") : NULL;
        unsigned at = 0;
        percent[i] = w && json_object_has_member(w, "volume") ? (int)lround(json_object_get_double_member(w, "volume") * 100) : 100;
        if (muted) snprintf(number[i], sizeof *number, "%s", T("Muted")); else snprintf(number[i], sizeof *number, T("%d%%"), percent[i]);
        gtk_adjustment_set_value(gtk_range_get_adjustment(s->scale), muted ? 0 : percent[i]);
        gtk_label_set_text(s->percent, number[i]);
        gtk_button_set_icon_name(s->mute, i ? muted || !percent[i] ? "microphone-sensitivity-muted-symbolic" : "microphone-sensitivity-high-symbolic"
            : muted || !percent[i] ? "audio-volume-muted-symbolic" : percent[i] > 100 ? "audio-volume-overamplified-symbolic" : "audio-volume-high-symbolic");
        for (unsigned n = 1; device && n < 64 && s->name[n]; n++) if (!strcmp(s->name[n], device)) at = n;
        g_object_set(s->device, "selected", at, "subtitle", at && at == s->away ? T("Not Connected") : "", NULL);
    }
    if (!strcmp(o->id, "event")) snprintf(text, sizeof text, "%s", number[0]);
    else snprintf(text, sizeof text, "%s %s · %s %s", T("Output"), number[0], T("Input"), number[1]);
    g_object_set(o->row, "subtitle", text, NULL);
    o->p->loading = 0;
}
static int moved(W scale, int how, double value, Side *s) {
    W w = wish(s->one->p, s->one->id, s->one->name, s->key, 1);
    (void)scale; (void)how;
    if (!w) return 1;
    value = value < 0 ? 0 : value > MOST ? MOST : fabs(value - 100) < 5 ? 100 : round(value);   /* 100% is easy to hit */
    json_object_set_double_member(w, "volume", value / 100); json_object_set_boolean_member(w, "muted", 0);
    tell(s->one); change(s->one->p, APPS);
    return 1;
}
static void muted(W b, Side *s) {
    W w = wish(s->one->p, s->one->id, s->one->name, s->key, 1);
    (void)b;
    if (!w) return;
    json_object_set_boolean_member(w, "muted", !(json_object_has_member(w, "muted") && json_object_get_boolean_member(w, "muted")));
    tell(s->one); change(s->one->p, APPS);
}
static void device_picked(W row, void *spec, Side *s) {
    unsigned at = 0;
    W w;
    (void)spec;
    if (s->one->p->loading) return;
    g_object_get(row, "selected", &at, NULL);
    if (at >= 64 || !(w = wish(s->one->p, s->one->id, s->one->name, s->key, 1))) return;
    if (at) json_object_set_string_member(w, "device", s->name[at]);
    else if (json_object_has_member(w, "device")) json_object_remove_member(w, "device");
    tell(s->one); change(s->one->p, APPS);
}
static int again(void *data);
static void reset(W b, One *o) {
    Page *p = o->p;
    W all = json_node_get_object(p->part[APPS]);
    (void)b;
    if (json_object_has_member(all, o->id)) json_object_remove_member(all, o->id);
    change(p, APPS);
    g_idle_add_full(200, again, p, NULL);       /* the button that was pressed may go with its app */
}

static int connected(Page *p, const char *name) {
    W here = json_array_of(p, HERE);
    for (unsigned i = 0; here && i < json_array_get_length(here); i++) if (!strcmp(json_array_get_string_element(here, i), name)) return 1;
    return 0;
}
static void side_rows(One *o, int i) {
    Side *s = &o->side[i];
    W row = g_object_new(adw_action_row_get_type(), "title", i ? T("Input") : T("Output"), NULL), list = json_array_of(o->p, i ? SOURCES : SINKS), names, w = wish(o->p, o->id, o->name, SIDE[i], 0);
    const char *chosen = w ? word(w, "device") : NULL, *text[65] = {T("Automatic")};
    int n = 1;
    s->one = o; s->key = SIDE[i];
    s->mute = icon_button("audio-volume-high-symbolic", T("Mute"), muted, s);
    s->scale = gtk_scale_new_with_range(0, 0, MOST, 1); calm(s->scale);
    gtk_scale_add_mark(s->scale, 100, 3, NULL);
    gtk_widget_set_size_request(s->scale, 220, -1); gtk_widget_set_valign(s->scale, 3);
    ON(s->scale, "change-value", moved, s);
    s->percent = gtk_label_new(""); gtk_widget_add_css_class(s->percent, "dim-label"); gtk_widget_add_css_class(s->percent, "numeric");
    g_object_set(s->percent, "width-chars", 6, "xalign", 1.0, NULL);
    adw_action_row_add_suffix(row, s->mute); adw_action_row_add_suffix(row, s->scale); adw_action_row_add_suffix(row, s->percent);
    adw_expander_row_add_row(o->row, row);

    for (unsigned k = 0; list && k < json_array_get_length(list) && n < 63; k++) {
        W d = json_array_get_object_element(list, k);
        const char *name = word(d, "name");
        const int there = connected(o->p, name);
        if (!there && (!chosen || strcmp(chosen, name))) continue;
        s->name[n] = name; text[n] = word(d, "text") ?: name;
        if (!there) s->away = n;
        n++;
    }
    names = gtk_string_list_new(text);
    s->device = g_object_new(adw_combo_row_get_type(), "title", i ? T("Input Device") : T("Output Device"), "model", names, NULL);
    g_object_unref(names);
    ON(s->device, "notify::selected", device_picked, s);
    adw_expander_row_add_row(o->row, s->device);
}

/* An app is known by the name of its desktop file or by its program; else by the name it gives itself. */
static W app_info(const char *id, const char *name) {
    char file[260];
    W hit;
    snprintf(file, sizeof file, "%s.desktop", id);
    if ((hit = g_desktop_app_info_new(file))) return hit;
    struct list *all = g_app_info_get_all();
    for (struct list *a = all; a && !hit; a = a->next) {
        const char *program = g_app_info_get_executable(a->data), *end = program ? strrchr(program, '/') : NULL;
        if (g_app_info_should_show(a->data) && ((program && !strcasecmp(end ? end + 1 : program, id)) || !strcasecmp(g_app_info_get_display_name(a->data), name))) hit = g_object_ref(a->data);
    }
    g_list_free_full(all, g_object_unref);
    return hit;
}
static void add_app(Page *p, const char *id, const char *name) {
    if (p->n >= 64) return;
    for (int i = 0; i < p->n; i++) if (!strcmp(p->one[i]->id, id)) return;
    One *o = calloc(1, sizeof *o);
    if (!o) return;
    W app = strcmp(id, "event") ? app_info(id, name) : NULL, icon = app ? g_app_info_get_icon(app) : NULL;
    W image = icon ? gtk_image_new_from_gicon(icon) : gtk_image_new_from_icon_name("audio-x-generic-symbolic"), row;
    snprintf(o->id, sizeof o->id, "%s", id);
    o->p = p; o->name = strdup(!strcmp(id, "event") ? T("System Sounds") : app ? g_app_info_get_display_name(app) : name);
    o->row = g_object_new(adw_expander_row_get_type(), "title", o->name, "use-markup", 0, NULL);
    gtk_image_set_pixel_size(image, 24); adw_expander_row_add_prefix(o->row, image);
    p->loading = 1;
    side_rows(o, 0);
    if (strcmp(id, "event")) side_rows(o, 1);
    else o->side[1] = o->side[0];           /* a sound of the system listens to nobody */
    p->loading = 0;
    row = g_object_new(adw_action_row_get_type(), "title", "", NULL);
    W b = gtk_button_new_with_label(T("Reset"));
    gtk_widget_set_valign(b, 3); ON(b, "clicked", reset, o); adw_action_row_add_suffix(row, b);
    adw_expander_row_add_row(o->row, row);
    adw_preferences_group_add(p->group[0], o->row);
    p->one[p->n++] = o;
    if (app) g_object_unref(app);
}
static void drop_apps(Page *p) {
    p->loading = 1;
    while (p->n) {
        One *o = p->one[--p->n];
        adw_preferences_group_remove(p->group[0], o->row);
        free(o->name); free(o);
    }
    p->loading = 0;
}
static void show_apps(Page *p) {
    W streams = json_array_of(p, STREAMS), all = p->part[APPS] ? json_node_get_object(p->part[APPS]) : NULL;
    char open[256] = "";
    if (!streams || !all) return;
    for (int i = 0, e = 0; i < p->n; i++) { g_object_get(p->one[i]->row, "expanded", &e, NULL); if (e) snprintf(open, sizeof open, "%s", p->one[i]->id); }
    drop_apps(p);
    for (unsigned i = 0; i < json_array_get_length(streams); i++) { W s = json_array_get_object_element(streams, i); add_app(p, word(s, "id"), word(s, "name")); }
    struct list *ids = json_object_get_members(all);
    for (struct list *l = ids; l; l = l->next) add_app(p, l->data, word(json_object_get_object_member(all, l->data), "name") ?: l->data);
    g_list_free(ids);
    for (int i = 0; i < p->n; i++) { tell(p->one[i]); if (!strcmp(p->one[i]->id, open)) g_object_set(p->one[i]->row, "expanded", 1, NULL); }
    gtk_widget_set_visible(p->none, !p->n);
}

/* ---- the order of the devices */
static void reorder(W b, Page *p) {
    const int side = (int)(long)g_object_get_data(b, "pharos-side"), at = (int)(long)g_object_get_data(b, "pharos-at"), by = (int)(long)g_object_get_data(b, "pharos-by");
    W list = json_array_of(p, SINKS + side), other = json_array_new(), node = json_node_new(1);
    const int n = json_array_get_length(list), skip = by ? -1 : at, first = by < 0 ? at - 1 : at;
    if (by && (first < 0 || first + 1 >= n)) return;
    for (int i = 0; i < n; i++) {
        const int from = by && i == first ? first + 1 : by && i == first + 1 ? first : i;
        if (from != skip) json_array_add_object_element(other, json_object_ref(json_array_get_object_element(list, from)));
    }
    json_node_take_array(node, other);
    json_node_unref(p->part[SINKS + side]);
    p->part[SINKS + side] = node;
    change(p, SINKS + side);
    g_idle_add_full(200, again, p, NULL);
}
static W order_button(Page *p, W row, const char *icon, const char *name, int side, int at, int by) {
    W b = icon_button(icon, name, reorder, p);
    g_object_set_data(b, "pharos-side", (void *)(long)side); g_object_set_data(b, "pharos-at", (void *)(long)at); g_object_set_data(b, "pharos-by", (void *)(long)by);
    adw_action_row_add_suffix(row, b);
    return b;
}
static void show_order(Page *p, int side) {
    W list = json_array_of(p, SINKS + side);
    if (!list) return;
    while (p->orders[side]) adw_preferences_group_remove(p->group[1 + side], p->order[side][--p->orders[side]]);
    const int n = json_array_get_length(list);
    for (int i = 0; i < n && i < 64; i++) {
        W d = json_array_get_object_element(list, i);
        const int there = connected(p, word(d, "name"));
        W row = g_object_new(adw_action_row_get_type(), "title", word(d, "text") ?: word(d, "name"), "subtitle", there ? T("Connected") : T("Not Connected"), "use-markup", 0, NULL);
        if (!there) order_button(p, row, "list-remove-symbolic", T("Remove"), side, i, 0);
        g_object_set(order_button(p, row, "go-up-symbolic", T("Move Up"), side, i, -1), "sensitive", i > 0, NULL);
        g_object_set(order_button(p, row, "go-down-symbolic", T("Move Down"), side, i, 1), "sensitive", i < n - 1, NULL);
        adw_preferences_group_add(p->group[1 + side], row);
        p->order[side][p->orders[side]++] = row;
    }
    gtk_widget_set_visible(p->group[1 + side], n > 0);
}

static void show_all(Page *p) { show_apps(p); show_order(p, 0); show_order(p, 1); }
static int again(void *data) { show_all(data); return 0; }

/* ---- reading */
static void heard(void *data, const char *key, const char *value) {
    Page *p = data;
    for (int i = 0; i < PARTS; i++) if (!strcmp(key, PART[i])) {
        /* what comes back of our own writing is older than what is being chosen now */
        if (p->changed[i] || (i == APPS && p->writing)) return;
        W node = json_from_string(value, NULL);
        if (!node) return;
        if (p->part[i] && json_node_equal(p->part[i], node)) { json_node_unref(node); return; }
        W old = p->part[i];
        p->part[i] = node;
        if (i == APPS && old) {
            int known = 1;
            struct list *ids = json_object_get_members(json_node_get_object(node));
            for (struct list *l = ids; l && known; l = l->next) { known = 0; for (int k = 0; k < p->n; k++) known |= !strcmp(p->one[k]->id, l->data); }
            g_list_free(ids);
            if (known) for (int k = 0; k < p->n; k++) tell(p->one[k]); else show_apps(p);
        } else if (i == APPS || i == STREAMS) show_apps(p);
        else show_all(p);
        if (old) json_node_unref(old);          /* the rows had names out of it */
        return;
    }
}

/* lines  update: id:0 key:'here' value:'[…]' type:'Spa:String:JSON' */
struct Ear { W tool; unsigned hearing; char *in; size_t length; void (*said)(void *, const char *, const char *); void *data; };
static void take(Ear *e, char *text) {
    char *key = strstr(text, "key:'"), *value = key ? strstr(key, "' value:'") : NULL, *end = value ? strstr(value, "' type:'") : NULL, *next;
    if (!end) return;
    while ((next = strstr(end + 1, "' type:'"))) end = next;
    *value = *end = 0;
    e->said(e->data, key + 5, value + 9);
}
static int hear(int fd, int what, void *data) {
    Ear *e = data;
    char part[16384], *end;
    const ssize_t n = read(fd, part, sizeof part);
    (void)what;
    if (n <= 0) { e->hearing = 0; return 0; }
    char *in = realloc(e->in, e->length + n + 1);
    if (!in) return 1;
    e->in = in; memcpy(in + e->length, part, n); e->length += n; in[e->length] = 0;
    while ((end = strchr(in, '\n'))) {
        *end = 0;
        take(e, in);
        e->length -= end + 1 - in; memmove(in, end + 1, e->length + 1);
    }
    return 1;
}
Ear *ear_open(void (*said)(void *, const char *, const char *), void *data) {
    Ear *e = calloc(1, sizeof *e);
    if (!e) return NULL;
    e->said = said; e->data = data;
    if ((e->tool = g_subprocess_new(1 << 2, NULL, "pw-metadata", "-m", "-n", "pharos-sound", NULL)))
        e->hearing = g_unix_fd_add(g_unix_input_stream_get_fd(g_subprocess_get_stdout_pipe(e->tool)), 1 | 16, hear, e);
    return e;
}
void ear_close(Ear *e) {
    if (!e) return;
    if (e->hearing) g_source_remove(e->hearing);
    if (e->tool) { g_subprocess_force_exit(e->tool); g_object_unref(e->tool); }
    free(e->in); free(e);
}
static void gone(void *data) {
    Page *p = data;
    while (g_source_remove_by_user_data(p)) {}
    ear_close(p->ear);
    for (int i = 0; i < p->n; i++) { free(p->one[i]->name); free(p->one[i]); }
    for (int i = 0; i < PARTS; i++) if (p->part[i]) json_node_unref(p->part[i]);
    if (p->writing) p->closed = 1; else free(p);
}

void sound_page(W panel, W page) {
    Page *p = calloc(1, sizeof *p);
    if (!p) return;
    const char *title[] = {T("Apps"), T("Output Priority"), T("Input Priority")};
    const char *about[] = {T("Volume and devices of each app. Above 100% an app is louder than it can be on its own."),
        T("A device that is connected takes over from those below it. New headphones start at the top."), T("A microphone that is connected takes over from those below it.")};
    for (int i = 0; i < 3; i++) {
        p->group[i] = adw_preferences_group_new();
        g_object_set(p->group[i], "title", title[i], "description", about[i], "visible", !i, NULL);
        adw_preferences_page_insert(page, p->group[i], 3 + i);       /* behind output and input, one of them hidden */
    }
    p->none = g_object_new(adw_action_row_get_type(), "title", T("No apps are using sound"), "sensitive", 0, NULL);
    adw_preferences_group_add(p->group[0], p->none);
    g_object_set_data_full(panel, "pharos-sound", p, gone);
    p->ear = ear_open(heard, p);
}
