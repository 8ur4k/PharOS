/* What the pages of PharOS in Settings are put together from. */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "toolkit.h"

W group(W page, const char *title, const char *about) {
    W g = adw_preferences_group_new();
    g_object_set(g, "title", title, "description", about, NULL);
    adw_preferences_page_add(page, g);
    return g;
}
W line(W g, const char *title, const char *about) {
    W row = g_object_new(adw_action_row_get_type(), "title", title, "subtitle", about, "use-markup", 0, NULL);
    adw_preferences_group_add(g, row);
    return row;
}
W dim(W row) {
    W label = gtk_label_new("");
    gtk_widget_add_css_class(label, "dim-label"); gtk_widget_add_css_class(label, "numeric");
    adw_action_row_add_suffix(row, label);
    return label;
}
W icon_button(const char *icon, const char *name, void *f, void *data) {
    W b = gtk_button_new_from_icon_name(icon);
    g_object_set(b, "tooltip-text", name, NULL);
    gtk_widget_set_valign(b, 3); gtk_widget_add_css_class(b, "flat");
    ON(b, "clicked", (void (*)(void))f, data);
    return b;
}
W choice(W g, const char *title, const char *const *names, void *f, void *data) {
    W names_ = gtk_string_list_new(names), row = g_object_new(adw_combo_row_get_type(), "title", title, "model", names_, NULL);
    g_object_unref(names_);
    if (f) ON(row, "notify::selected", (void (*)(void))f, data);
    adw_preferences_group_add(g, row);
    return row;
}
W framed(W page, const char *title) {
    W view = adw_toolbar_view_new();
    adw_toolbar_view_add_top_bar(view, adw_header_bar_new()); adw_toolbar_view_set_content(view, page);
    return adw_navigation_page_new(view, title);
}
void push_page(W from, W page, const char *title) { adw_navigation_view_push(above(from, "AdwNavigationView"), framed(page, title)); }

/* ---- apps: known by the name of their desktop file */
W app_of(const char *id) {
    char file[260];
    snprintf(file, sizeof file, "%s.desktop", id);
    return g_desktop_app_info_new(file);
}
void app_picture(W row, W app) {
    W icon = app ? g_app_info_get_icon(app) : NULL, image = icon ? gtk_image_new_from_gicon(icon) : gtk_image_new_from_icon_name("application-x-executable-symbolic");
    gtk_image_set_pixel_size(image, 24); adw_action_row_add_prefix(row, image);
}

/* "Add App…" */
typedef struct { int (*listed)(void *, const char *); void (*picked)(void *, const char *); void *data; } Asked;
static void picked(W row, Asked *a) {
    a->picked(a->data, g_object_get_data(row, "pharos-value"));
    adw_navigation_view_pop(above(row, "AdwNavigationView"));
}
static int offer(Asked *a, W g, W app) {
    const char *file = g_app_info_get_id(app), *end = file ? strstr(file, ".desktop") : NULL;
    char id[256];
    W row;
    if (!end) return 0;
    snprintf(id, sizeof id, "%.*s", (int)(end - file), file);
    if (a->listed(a->data, id)) return 0;
    row = line(g, g_app_info_get_display_name(app), "");
    app_picture(row, app);
    g_object_set(row, "activatable", 1, NULL);
    g_object_set_data_full(row, "pharos-value", strdup(id), free);
    ON(row, "activated", picked, a);
    return 1;
}
static int by_name(W a, W b) { return g_utf8_collate(g_app_info_get_display_name(a), g_app_info_get_display_name(b)); }
/* recent: lines that begin with the name of an app */
void choose_app(W from, const char *recent, int (*listed)(void *, const char *), void (*chosen)(void *, const char *), void *data) {
    W page = adw_preferences_page_new(), seen = group(page, T("Seen Recently"), NULL), all = group(page, T("Applications"), NULL);
    Asked *a = calloc(1, sizeof *a);
    char id[256];
    int any = 0;
    if (!a) return;
    a->listed = listed; a->picked = chosen; a->data = data;
    g_object_set_data_full(page, "pharos-asked", a, free);
    for (const char *at = recent; *at; at += strcspn(at, "\n"), at += *at == '\n') {
        W app;
        snprintf(id, sizeof id, "%.*s", (int)strcspn(at, " \n"), at);
        if (!*id || !(app = app_of(id))) continue;
        any |= offer(a, seen, app);
        g_object_unref(app);
    }
    gtk_widget_set_visible(seen, any);
    struct list *apps = g_list_sort(g_app_info_get_all(), by_name);
    for (struct list *l = apps; l; l = l->next) if (g_app_info_should_show(l->data)) offer(a, all, l->data);
    g_list_free_full(apps, g_object_unref);
    push_page(from, page, T("Add App"));
}

/* ---- pages over a schema of ours */
W settings_of(const char *name) {
    char id[128];
    snprintf(id, sizeof id, "org.gnome.shell.extensions.pharos%s", name);
    W schema = g_settings_schema_source_lookup(g_settings_schema_source_get_default(), id, 1);
    if (!schema) return NULL;
    g_settings_schema_unref(schema);
    return g_settings_new(id);
}
/* f(page) now and whenever the key changes, as long as the page is there */
void when_changed(W settings, const char *key, void *f, W page) {
    char signal[64];
    snprintf(signal, sizeof signal, "changed%s%s", *key ? "::" : "", key);
    g_signal_connect_object(settings, signal, (void (*)(void))f, page, 2);
    ((void (*)(W))f)(page);
}
W toggle_for(W settings, const char *key, W g, const char *title, const char *about) {
    W row = g_object_new(adw_switch_row_get_type(), "title", title, "subtitle", about, "use-markup", 0, NULL);
    g_settings_bind(settings, key, row, "active", 0);
    adw_preferences_group_add(g, row);
    return row;
}
static void level_moved(W adjustment, void *spec, W label) {
    double value;
    char text[64];
    (void)spec;
    g_object_get(adjustment, "value", &value, NULL);
    snprintf(text, sizeof text, g_object_get_data(label, "pharos-unit"), value == 0 ? 0.0 : value);
    gtk_label_set_text(label, value == 0 && *text == '+' ? text + 1 : text);
}
/* The wheel moves the page, never what lies below the pointer on the way. */
void calm(W w) {
    W list = gtk_widget_observe_controllers(w);
    for (unsigned i = 0; i < g_list_model_get_n_items(list); i++) {
        W one = g_list_model_get_item(list, i);
        if (!strcmp(g_type_name_from_instance(one), "GtkEventControllerScroll")) gtk_event_controller_set_propagation_phase(one, 0);
        g_object_unref(one);
    }
    g_object_unref(list);
    for (W child = gtk_widget_get_first_child(w); child; child = gtk_widget_get_next_sibling(child)) calm(child);
}
W level_for(W settings, const char *key, W g, const char *title, double from, double to, double step, const char *unit) {
    W row = line(g, title, ""), scale = gtk_scale_new_with_range(0, from, to, step), at = gtk_range_get_adjustment(scale), label;
    g_object_set(scale, "draw-value", 0, "round-digits", 0, NULL);
    gtk_widget_set_size_request(scale, 200, -1); gtk_widget_set_valign(scale, 3); calm(scale);
    adw_action_row_add_suffix(row, scale);
    label = dim(row);
    g_object_set(label, "width-chars", 7, "xalign", 1.0, NULL);
    g_object_set_data(label, "pharos-unit", (void *)unit);
    ON(at, "notify::value", level_moved, label);
    g_settings_bind(settings, key, at, "value", 0);
    level_moved(at, NULL, label);
    return row;
}
static void chosen(W row, void *spec, W settings) {
    const char *const *values = g_object_get_data(row, "pharos-values");
    unsigned n = 0;
    (void)spec;
    g_object_get(row, "selected", &n, NULL);
    char *now = g_settings_get_string(settings, g_object_get_data(row, "pharos-key"));
    if (strcmp(now, values[n])) g_settings_set_string(settings, g_object_get_data(row, "pharos-key"), values[n]);
    g_free(now);
}
static void choice_shown(W row) {
    const char *const *values = g_object_get_data(row, "pharos-values");
    char *now = g_settings_get_string(g_object_get_data(row, "pharos-settings"), g_object_get_data(row, "pharos-key"));
    for (unsigned i = 0; values[i]; i++) if (!strcmp(values[i], now)) g_object_set(row, "selected", i, NULL);
    g_free(now);
}
W choice_for(W settings, const char *key, W g, const char *title, const char *const *values, const char *const *names) {
    W row = choice(g, title, names, NULL, NULL);
    g_object_set_data(row, "pharos-key", (void *)key); g_object_set_data(row, "pharos-values", (void *)values); g_object_set_data(row, "pharos-settings", settings);
    when_changed(settings, key, choice_shown, row);
    ON(row, "notify::selected", chosen, settings);
    return row;
}

/* ---- the apps in a setting */
const char *const STYLE[] = {"blurred", "pixelated", "black", "hidden", NULL};
const char *const *style_names(void) {
    static const char *names[5];
    names[0] = T("Blurred"); names[1] = T("Pixelated"); names[2] = T("Black"); names[3] = T("Hidden");
    return names;
}
typedef struct { W settings, group, row[128]; const char *key; int n, styles, showing; unsigned due; } Apps;
static void apps_write(Apps *a, const char *id, const char *style) {       /* without a style the app is taken out */
    void *old = g_settings_get_value(a->settings, a->key), *fresh = g_variant_builder_new(a->styles ? "a{ss}" : "as");
    unsigned long at[16];
    const char *app, *has = "";
    int known = 0;
    g_variant_iter_init(at, old);
    while (g_variant_iter_next(at, a->styles ? "{&s&s}" : "&s", &app, &has)) {
        const int this = !strcmp(app, id);
        known |= this;
        if (this && !style) continue;
        if (a->styles) g_variant_builder_add(fresh, "{ss}", app, this ? style : has); else g_variant_builder_add(fresh, "s", app);
    }
    if (!known && style) { if (a->styles) g_variant_builder_add(fresh, "{ss}", id, style); else g_variant_builder_add(fresh, "s", id); }
    g_settings_set_value(a->settings, a->key, g_variant_builder_end(fresh));
    g_variant_builder_unref(fresh); g_variant_unref(old);
}
static int app_known(void *data, const char *id) {
    Apps *a = data;
    for (int i = 0; i < a->n; i++) if (!strcmp(g_object_get_data(a->row[i], "pharos-id"), id)) return 1;
    return 0;
}
static void app_added(void *data, const char *id) { apps_write(data, id, STYLE[0]); }
static void app_taken(W b, Apps *a) { apps_write(a, g_object_get_data(above(b, a->styles ? "AdwComboRow" : "AdwActionRow"), "pharos-id"), NULL); }
static void app_styled(W row, void *spec, Apps *a) {
    unsigned n = 0;
    (void)spec;
    g_object_get(row, "selected", &n, NULL);
    if (!a->showing) apps_write(a, g_object_get_data(row, "pharos-id"), STYLE[n]);
}
static void add_app(W row, Apps *a) { choose_app(row, "", app_known, app_added, a); }
static void app_row(Apps *a, const char *id) {
    W app = app_of(id), row = a->styles ? choice(a->group, "", style_names(), app_styled, a) : line(a->group, "", "");
    g_object_set(row, "use-markup", 0, "title", app ? g_app_info_get_display_name(app) : id, NULL);
    app_picture(row, app);
    adw_action_row_add_suffix(row, icon_button("list-remove-symbolic", T("Remove"), app_taken, a));
    g_object_set_data_full(row, "pharos-id", strdup(id), free);
    a->row[a->n++] = row;
    if (app) g_object_unref(app);
}
static int apps_shown(void *data) {
    Apps *a = data;
    void *now = g_settings_get_value(a->settings, a->key);
    unsigned long at[16];
    const char *id, *style = "";
    int i = 0, same = 1;
    a->due = 0; a->showing = 1;
    for (g_variant_iter_init(at, now); g_variant_iter_next(at, a->styles ? "{&s&s}" : "&s", &id, &style); i++)
        same &= i < a->n && !strcmp(g_object_get_data(a->row[i], "pharos-id"), id);
    if (!same || i != a->n) {
        while (a->n) adw_preferences_group_remove(a->group, a->row[--a->n]);
        for (g_variant_iter_init(at, now); g_variant_iter_next(at, a->styles ? "{&s&s}" : "&s", &id, &style);) if (a->n < (int)(sizeof a->row / sizeof *a->row)) app_row(a, id);
    }
    i = 0;
    for (g_variant_iter_init(at, now); a->styles && g_variant_iter_next(at, "{&s&s}", &id, &style) && i < a->n; i++)
        for (unsigned k = 0; STYLE[k]; k++) if (!strcmp(STYLE[k], style)) g_object_set(a->row[i], "selected", k, NULL);
    a->showing = 0;
    g_variant_unref(now);
    return 0;
}
/* not at once: the button that was pressed goes with its row */
static void apps_changed(W g) { Apps *a = g_object_get_data(g, "pharos-apps"); if (!a->due) a->due = g_idle_add(apps_shown, a); }
static void apps_gone(void *data) { Apps *a = data; if (a->due) g_source_remove(a->due); free(a); }
void apps_for(W settings, const char *key, W g, int styles) {
    Apps *a = calloc(1, sizeof *a);
    W row;
    if (!a) return;
    a->settings = settings; a->key = key; a->group = g; a->styles = styles;
    g_object_set_data_full(g, "pharos-apps", a, apps_gone);
    row = line(g, T("Add App…"), "");
    g_object_set(row, "activatable", 1, NULL); ON(row, "activated", add_app, a);
    when_changed(settings, key, apps_changed, g);
}
