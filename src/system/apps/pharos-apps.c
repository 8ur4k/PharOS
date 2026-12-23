/* PharOS apps: puts Settings and Files in the order Mac hands know.
 *
 * Loaded into these two programs only (see the start scripts next to this file). It changes no file of
 * theirs: once a window has been built, its parts are found by name and moved, hidden or
 * renamed. Whatever is not found, because a newer version calls it something else, is left as it is.
 * Colours and spacing are in gtk-4.0/pharos-apps.css.
 */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <fcntl.h>
#include <glob.h>
#include <libintl.h>
#include <locale.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

typedef void *W;                /* any GObject */
typedef unsigned long GType;
typedef int (*Sort)(W, W, void *);
typedef void (*Header)(W, W, void *);
typedef void (*Destroy)(void *);

/* the few functions used here; the programs bring the libraries along */
extern const char *g_type_name_from_instance(W), *g_intern_string(const char *);
extern GType g_type_from_name(const char *);
extern W g_object_new(GType, const char *, ...);
extern void g_object_get(W, const char *, ...), g_object_set(W, const char *, ...);
extern W g_object_ref(W); extern void g_object_unref(W); extern void g_free(void *);
extern void *g_object_get_data(W, const char *); extern void g_object_set_data(W, const char *, void *);
extern W g_object_bind_property(W, const char *, W, const char *, int);
extern unsigned long g_signal_connect_data(W, const char *, void (*)(void), void *, void *, int);
extern void g_signal_emit_by_name(W, const char *, ...);
extern unsigned g_idle_add(int (*)(void *), void *), g_timeout_add(unsigned, int (*)(void *), void *);
extern W g_settings_new(const char *); extern W g_settings_schema_source_get_default(void);
extern W g_settings_schema_source_lookup(W, const char *, int); extern void g_settings_schema_unref(W);
extern void g_settings_bind(W, const char *, W, const char *, int);
extern char *g_settings_get_string(W, const char *); extern int g_settings_set_string(W, const char *, const char *);
extern const char *g_app_info_get_id(W); extern W g_desktop_app_info_new(const char *);
extern int g_app_info_launch(W, void *, W, void *); extern W gtk_widget_get_display(W), gdk_display_get_app_launch_context(W);
extern W g_list_model_get_item(W, unsigned);
extern const char *gtk_buildable_get_buildable_id(W);
extern W gtk_widget_get_first_child(W), gtk_widget_get_next_sibling(W), gtk_widget_get_parent(W);
extern void gtk_widget_set_visible(W, int), gtk_widget_add_css_class(W, const char *), gtk_widget_set_size_request(W, int, int);
extern int gtk_widget_has_css_class(W, const char *);
extern void gtk_widget_set_margin_top(W, int), gtk_widget_set_margin_bottom(W, int), gtk_widget_set_valign(W, int);
extern void gtk_widget_set_hexpand(W, int), gtk_widget_set_margin_start(W, int), gtk_widget_set_margin_end(W, int);
extern void gtk_widget_add_controller(W, W);
extern W gtk_gesture_click_new(void); extern void gtk_event_controller_set_propagation_phase(W, int);
extern W gtk_label_new(const char *); extern const char *gtk_label_get_text(W);
extern void gtk_label_set_xalign(W, float), gtk_label_set_ellipsize(W, int);
extern const char *gtk_image_get_icon_name(W);
extern W gtk_separator_new(int); extern W gtk_scale_new_with_range(int, double, double, double); extern W gtk_range_get_adjustment(W);
extern W gtk_string_list_new(const char *const *);
extern void gtk_box_remove(W, W);
extern void gtk_list_box_row_set_header(W, W); extern int gtk_list_box_row_is_selected(W);
extern void gtk_list_box_select_row(W, W), gtk_list_box_invalidate_filter(W);
extern void gtk_list_box_set_filter_func(W, int (*)(W, void *), void *, Destroy);
extern const char *gtk_stack_get_visible_child_name(W);
extern void gtk_search_bar_set_search_mode(W, int); extern int gtk_search_bar_get_search_mode(W);
extern void adw_header_bar_set_show_title(W, int), adw_header_bar_set_title_widget(W, W);
extern void adw_header_bar_pack_start(W, W), adw_header_bar_pack_end(W, W), adw_header_bar_remove(W, W);
extern W adw_clamp_new(void); extern void adw_clamp_set_child(W, W), adw_clamp_set_maximum_size(W, int), adw_clamp_set_tightening_threshold(W, int);
extern W adw_window_title_new(const char *, const char *);
extern W adw_navigation_view_get_navigation_stack(W); extern int adw_navigation_view_pop_to_page(W, W);
extern void adw_preferences_group_add(W, W), adw_preferences_group_remove(W, W), adw_preferences_group_set_title(W, const char *);
extern W adw_preferences_group_new(void); extern void adw_preferences_page_insert(W, W, int);
extern GType adw_action_row_get_type(void), adw_switch_row_get_type(void), adw_combo_row_get_type(void);
extern void adw_action_row_add_suffix(W, W);

#define ON(object, signal, f, data) g_signal_connect_data(object, signal, (void (*)(void))(f), data, NULL, 0)
#define AFTER(object, signal, f, data) g_signal_connect_data(object, signal, (void (*)(void))(f), data, NULL, 1)

static enum { OTHER, SETTINGS, FILES } app;
static char trying[256];

__attribute__((constructor)) static void start(void) {
    char exe[256] = "";
    const ssize_t n = readlink("/proc/self/exe", exe, sizeof exe - 1);
    if (n > 0) exe[n] = 0;
    if (strstr(exe, "/gnome-control-center")) app = SETTINGS;
    else if (strstr(exe, "/nautilus")) app = FILES;
    unsetenv("LD_PRELOAD");     /* not for the programs started from here */
    if (app == OTHER || !getenv("XDG_RUNTIME_DIR")) return;
    snprintf(trying, sizeof trying, "%s/pharos-apps-%d", getenv("XDG_RUNTIME_DIR"), app);
    if (!access(trying, F_OK)) { app = OTHER; *trying = 0; }
}

/* If a window dies while it is being arranged, the program opens the plain way until the next login. */
static int went_well(void *data) { (void)data; if (*trying) unlink(trying); return 0; }
__attribute__((destructor)) static void end(void) { went_well(NULL); }
static void careful(void) {
    static int once;
    int fd;
    if (once++ || !*trying) return;
    if ((fd = open(trying, O_CREAT | O_WRONLY | O_CLOEXEC, 0600)) >= 0) close(fd);
    g_timeout_add(4000, went_well, NULL);
}

/* ---- finding things */
static int is(W w, const char *type) { return w && !strcmp(g_type_name_from_instance(w), type); }
static int named(W w, const char *id) { const char *n = gtk_buildable_get_buildable_id(w); return n && !strcmp(n, id); }

static W find(W w, const char *type, const char *id) {
    if (!w) return NULL;
    if ((!type || is(w, type)) && (!id || named(w, id))) return w;
    for (W c = gtk_widget_get_first_child(w); c; c = gtk_widget_get_next_sibling(c)) {
        W hit = find(c, type, id);
        if (hit) return hit;
    }
    return NULL;
}
static W above(W w, const char *type) {
    while (w && !is(w, type)) w = gtk_widget_get_parent(w);
    return w;
}
static void hide(W w) { if (w) gtk_widget_set_visible(w, 0); }

/* ---- words: ours come from the same file as those of the desktop */
#define T(text) dgettext("pharos-desktop", text)

/* A name is changed only where it can be said in the language of the session. */
static const char *rename_to(const char *text, const char *old) {
    const char *said, *lang = setlocale(LC_MESSAGES, NULL);
    bind_textdomain_codeset("pharos-desktop", "UTF-8");
    said = T(text);
    if (said != text) return said;  /* also when it is written as in English: "General" in Spanish */
    return !lang || !strncmp(lang, "en", 2) || !strcmp(lang, "C") || !strncmp(lang, "C.", 2) ? text : old;
}

/* ---- Settings: the list on the left */
static const struct { const char *icon, *tile; int group, away; } PANELS[] = {
    {"network-wireless-symbolic", "blue", 0, 0},
    {"org.gnome.Settings-bluetooth-symbolic", "blue", 0, 0},
    {"org.gnome.Settings-network-symbolic", "blue", 0, 0},
    {"org.gnome.Settings-mobile-network-symbolic", "green", 0, 0},
    {"org.gnome.Settings-power-symbolic", "green", 0, 0},
    {"org.gnome.Settings-system-symbolic", "grey", 1, 0},
    {"org.gnome.Settings-about-symbolic", "grey", 1, 0},
    {"org.gnome.Settings-time-symbolic", "blue", 1, 0},
    {"org.gnome.Settings-region-symbolic", "blue", 1, 0},
    {"org.gnome.Settings-remote-desktop-symbolic", "indigo", 1, 0},
    {"utilities-terminal-symbolic", "black", 1, 0},
    {"system-update-symbolic", "grey", 1, 0},
    {"org.gnome.Settings-sharing-symbolic", "grey", 1, 1},
    {"org.gnome.Settings-applications-symbolic", "blue", 1, 1},
    {"org.gnome.Settings-color-symbolic", "orange", 1, 1},
    {"org.gnome.Settings-accessibility-symbolic", "blue", 1, 0},
    {"org.gnome.Settings-appearance-symbolic", "black", 1, 0},
    {"org.gnome.Settings-multitasking-symbolic", "black", 1, 0},
    {"org.gnome.Settings-display-symbolic", "blue", 1, 0},
    {"org.gnome.Settings-search-symbolic", "grey", 1, 0},
    {"org.gnome.Settings-notifications-symbolic", "red", 2, 0},
    {"org.gnome.Settings-sound-symbolic", "pink", 2, 0},
    {"org.gnome.Settings-wellbeing-symbolic", "indigo", 2, 0},
    {"org.gnome.Settings-privacy-symbolic", "blue", 3, 0},
    {"org.gnome.Settings-users-symbolic", "blue", 3, 0},
    {"org.gnome.Settings-online-accounts-symbolic", "blue", 4, 0},
    {"org.gnome.Settings-keyboard-symbolic", "grey", 5, 0},
    {"org.gnome.Settings-mouse-symbolic", "grey", 5, 0},
    {"org.gnome.Settings-printers-symbolic", "grey", 5, 0},
    {"org.gnome.Settings-wacom-symbolic", "grey", 5, 0},
};
enum { PANELS_N = sizeof PANELS / sizeof *PANELS };

static int panel_of(W row) {
    W image = find(row, "GtkImage", NULL);
    const char *icon = image ? gtk_image_get_icon_name(image) : NULL;
    for (int i = 0; icon && i < PANELS_N; i++) if (!strcmp(PANELS[i].icon, icon)) return i;
    return PANELS_N;
}
static int group_of(int panel) { return panel < PANELS_N ? PANELS[panel].group : 6; }
static int shows(W row, const char *icon) { const int p = panel_of(row); return p < PANELS_N && !strcmp(PANELS[p].icon, icon); }

static void tile(W row) {
    W image = find(row, "GtkImage", NULL);
    const int p = panel_of(row);
    char name[32];
    if (!image) return;
    snprintf(name, sizeof name, "pharos-%s", p < PANELS_N ? PANELS[p].tile : "grey");
    gtk_widget_add_css_class(image, "pharos-tile");
    gtk_widget_add_css_class(image, name);
    gtk_widget_set_valign(image, 3);
}

static int by_panel(W a, W b, void *data) { (void)data; return panel_of(a) - panel_of(b); }
static void gap(W row, W before, void *data) {
    W line = NULL;
    (void)data;
    if (before && group_of(panel_of(row)) != group_of(panel_of(before))) {
        line = gtk_separator_new(0);
        gtk_widget_add_css_class(line, "pharos-gap");
    }
    gtk_list_box_row_set_header(row, line);
}
/* what the Mac keeps under General stays out of the list, unless it is open */
static int in_list(W row, void *data) {
    const int p = panel_of(row);
    (void)data;
    return p == PANELS_N || !PANELS[p].away || gtk_list_box_row_is_selected(row);
}

static W panels, chosen;        /* the list; the row that was clicked last */
static int clicked;
static void pressed(void) { clicked = 1; }
static int settle(void *data) {
    W row = chosen, nav = find((W)above(panels, "CcWindow"), "AdwNavigationView", "navigation");
    (void)data;
    clicked = 0; chosen = NULL;
    if (!row) return 0;
    if (shows(row, "org.gnome.Settings-users-symbolic")) gtk_list_box_select_row(panels, row);
    else if (nav && shows(row, "org.gnome.Settings-system-symbolic")) {
        /* a click on General leads back to its first page */
        W stack = adw_navigation_view_get_navigation_stack(nav), first = g_list_model_get_item(stack, 0);
        if (first) { adw_navigation_view_pop_to_page(nav, first); g_object_unref(first); }
        g_object_unref(stack);
    }
    return 0;
}
static void activated(W box, W row, void *data) {
    (void)box; (void)data;
    if (!clicked) return;
    if (!chosen) g_idle_add(settle, NULL);
    chosen = row;
}
static void selected(W box) { gtk_list_box_invalidate_filter(box); }

static W panel_row(const char *icon) {
    for (W c = panels ? gtk_widget_get_first_child(panels) : NULL; c; c = gtk_widget_get_next_sibling(c))
        if (is(c, "GtkListBoxRow") && shows(c, icon)) return c;
    return NULL;
}

/* ---- Settings: the window */
static int reopen(void *bar) {
    if (!gtk_search_bar_get_search_mode(bar)) gtk_search_bar_set_search_mode(bar, 1);
    g_object_unref(bar);
    return 0;
}
static void closed(W bar) { if (!gtk_search_bar_get_search_mode(bar)) g_idle_add(reopen, g_object_ref(bar)); }

static void settings_window(W window) {
    W bar = find(window, "GtkSearchBar", "search_bar"), button = find(window, NULL, "search_button");
    W head = above(button, "AdwHeaderBar"), menu = find(head, "GtkMenuButton", NULL), slide = find(bar, "GtkRevealer", NULL), field;
    gtk_widget_add_css_class(window, "pharos-settings");
    if (!bar || !head) return;
    hide(button); hide(menu);
    adw_header_bar_set_show_title(head, 0);
    if (slide) g_object_set(slide, "transition-type", 0, NULL);
    /* the short word of the Mac; GNOME's own is cut off in many languages */
    if ((field = find(bar, NULL, "search_entry"))) g_object_set(field, "placeholder-text", T("Search"), NULL);
    gtk_search_bar_set_search_mode(bar, 1);
    ON(bar, "notify::search-mode-enabled", closed, NULL);
}

static void go_to(W row, void *icon) { W there = panel_row(icon); (void)row; if (there) g_signal_emit_by_name(there, "activate"); }

static void open_update(W row, void *info) {
    W context = gdk_display_get_app_launch_context(gtk_widget_get_display(row));
    g_app_info_launch(info, NULL, context, NULL);
    g_object_unref(context);
}

/* General: About and updates first, then the clock and the language, then access from outside */
static void general_panel(W panel) {
    static const char *const order[] = {"datetime_row", "region_row", "*org.gnome.Settings-applications-symbolic",
        "*org.gnome.Settings-sharing-symbolic", "*org.gnome.Settings-color-symbolic", "remote_desktop_row"};
    W about = find(panel, NULL, "about_row"), updates = find(panel, NULL, "software_updates_group");
    W group = above(about, "AdwPreferencesGroup"), page = above(group, "AdwPreferencesPage"), shell = NULL, first;
    g_object_set(panel, "title", rename_to("General", T("General")), NULL);
    if (!group || !page) return;
    for (W list = gtk_widget_get_parent(about), c = gtk_widget_get_first_child(list); c; c = gtk_widget_get_next_sibling(c))
        if (find(c, "GtkImage", NULL) && shows(c, "utilities-terminal-symbolic")) shell = c;
    hide(find(panel, NULL, "users_row"));       /* has its own line in the list */
    first = adw_preferences_group_new();
    g_object_ref(about); adw_preferences_group_remove(group, about); adw_preferences_group_add(first, about); g_object_unref(about);
    adw_preferences_page_insert(page, first, 0);
    /* our updates; the way to those of the system leads through the same window */
    W update = g_desktop_app_info_new("org.pharos.Update.desktop");
    if (update) {
        W row = g_object_new(g_type_from_name("CcListRow"), "title", T("Software Update"), "icon-name", "system-update-symbolic", "show-arrow", 1, "activatable", 1, NULL);
        ON(row, "activated", open_update, update);
        adw_preferences_group_add(first, row);
        hide(updates);
    }
    for (unsigned i = 0; i < sizeof order / sizeof *order; i++) {
        W row = NULL;
        if (*order[i] == '*') {
            W there = panel_row(order[i] + 1), label = there ? find(there, "GtkLabel", NULL) : NULL;
            const GType type = g_type_from_name("CcListRow");
            if (!label || !type) continue;
            row = g_object_new(type, "title", gtk_label_get_text(label), "icon-name", order[i] + 1, "show-arrow", 1, "activatable", 1, NULL);
            ON(row, "activated", go_to, (void *)(order[i] + 1));
        } else if ((row = find(panel, NULL, order[i]))) {
            g_object_ref(row); adw_preferences_group_remove(group, row);
        }
        if (row) adw_preferences_group_add(group, row);
    }
    if (shell) { g_object_ref(shell); adw_preferences_group_remove(group, shell); adw_preferences_group_add(group, shell); g_object_unref(shell); }
    for (W list = gtk_widget_get_parent(about); list; list = list == gtk_widget_get_parent(about) && shell ? gtk_widget_get_parent(shell) : NULL)
        for (W c = gtk_widget_get_first_child(list); c; c = gtk_widget_get_next_sibling(c)) {
            if (!is(c, "CcListRow")) continue;
            g_object_set(c, "subtitle", "", NULL);
            tile(c);
        }
    if (updates && !update) tile(updates);
}

/* Desktop & Dock: the Dock comes first */
static W pharos;                /* our settings */
static W toggle(const char *title, const char *key) {
    W row = g_object_new(adw_switch_row_get_type(), "title", title, NULL);
    g_settings_bind(pharos, key, row, "active", 0);
    return row;
}
static W slider(const char *title, const char *key, double from, double to) {
    W row = g_object_new(adw_action_row_get_type(), "title", title, NULL), scale = gtk_scale_new_with_range(0, from, to, 2);
    g_object_set(scale, "draw-value", 0, "hexpand", 1, NULL);
    gtk_widget_set_size_request(scale, 220, -1); gtk_widget_set_valign(scale, 3);
    g_settings_bind(pharos, key, gtk_range_get_adjustment(scale), "value", 0);
    adw_action_row_add_suffix(row, scale);
    return row;
}
static const char *const SIDES[] = {"left", "bottom", "right"};
static void side_picked(W row) {
    unsigned n = 1;
    g_object_get(row, "selected", &n, NULL);
    if (n < 3) g_settings_set_string(pharos, "dock-position", SIDES[n]);
}
static W side(void) {
    const char *names[] = {T("Left"), T("Bottom"), T("Right"), NULL};
    char *now = g_settings_get_string(pharos, "dock-position");
    W row = g_object_new(adw_combo_row_get_type(), "title", T("Position on screen"), "model", gtk_string_list_new(names), NULL);
    for (unsigned i = 0; i < 3; i++) if (!strcmp(SIDES[i], now)) g_object_set(row, "selected", i, NULL);
    g_free(now);
    ON(row, "notify::selected", side_picked, NULL);
    return row;
}
static void dock_panel(W panel) {
    W page = find(panel, "AdwPreferencesPage", NULL), dock, desk, size, schema;
    if (!page) return;
    if (!pharos) {
        schema = g_settings_schema_source_lookup(g_settings_schema_source_get_default(), "org.gnome.shell.extensions.pharos", 1);
        if (!schema) return;
        g_settings_schema_unref(schema);
        pharos = g_settings_new("org.gnome.shell.extensions.pharos");
    }
    hide(find(panel, NULL, "hot_corner_row"));
    dock = adw_preferences_group_new(); adw_preferences_group_set_title(dock, "Dock");
    adw_preferences_group_add(dock, slider(T("Size"), "dock-size", 28, 112));
    adw_preferences_group_add(dock, toggle(T("Magnification"), "dock-magnify"));
    size = slider(T("Magnified size"), "dock-magnify-size", 40, 160);
    g_settings_bind(pharos, "dock-magnify", size, "visible", 1);
    adw_preferences_group_add(dock, size);
    adw_preferences_group_add(dock, side());
    adw_preferences_group_add(dock, toggle(T("Automatically hide and show the Dock"), "dock-autohide"));
    adw_preferences_group_add(dock, toggle(T("Animate opening apps"), "dock-bounce"));
    adw_preferences_group_add(dock, toggle(T("Show indicators for open apps"), "dock-dots"));
    adw_preferences_page_insert(page, dock, 0);
    desk = adw_preferences_group_new(); adw_preferences_group_set_title(desk, T("Desktop"));
    adw_preferences_group_add(desk, toggle(T("Show items on the desktop"), "desktop-icons"));
    adw_preferences_group_add(desk, toggle(T("Give all app icons the same shape"), "icon-plates"));
    adw_preferences_page_insert(page, desk, 1);
}

/* ---- Files: back, forward and the name of the folder on the left; view and search on the right */
static void switched(W stack) {
    const char *page = gtk_stack_get_visible_child_name(stack);
    const int shown = page && strcmp(page, "pathbar");
    gtk_widget_set_visible(stack, shown); gtk_widget_set_visible(gtk_widget_get_parent(stack), shown);
}
static void files_window(W window) {
    W bar = find(window, "NautilusToolbar", NULL), head = find(bar, "AdwHeaderBar", NULL);
    W box = find(bar, NULL, "header_toolbar"), field = find(bar, NULL, "toolbar_switcher"), search = find(bar, NULL, "search_button_stack");
    W view = find(head, "NautilusViewControls", NULL), folder = find(bar, NULL, "new_folder_button");
    W side_head = find(above(find(window, NULL, "places_sidebar"), "AdwToolbarView"), "AdwHeaderBar", NULL), title;
    gtk_widget_add_css_class(window, "pharos-files");
    if (side_head) {
        adw_header_bar_set_show_title(side_head, 0);
        hide(find(side_head, "GtkToggleButton", NULL)); hide(find(side_head, "GtkMenuButton", NULL));
    }
    if (!head || !box || !field || !search || !view) return;
    g_object_ref(field); g_object_ref(search); g_object_ref(view); if (folder) g_object_ref(folder);
    gtk_box_remove(box, field); gtk_box_remove(box, search);
    adw_header_bar_remove(head, view); if (folder) adw_header_bar_remove(head, folder);
    adw_header_bar_set_title_widget(head, adw_window_title_new("", ""));
    /* on its own the search field asks for so much room that it pushes the buttons over the name */
    W narrow = adw_clamp_new();
    adw_clamp_set_maximum_size(narrow, 260); adw_clamp_set_tightening_threshold(narrow, 260); adw_clamp_set_child(narrow, field);
    title = gtk_label_new("");
    gtk_label_set_ellipsize(title, 3); gtk_label_set_xalign(title, 0);
    gtk_widget_add_css_class(title, "pharos-folder");
    g_object_bind_property(window, "title", title, "label", 2);
    adw_header_bar_pack_start(head, title);
    adw_header_bar_pack_end(head, search); adw_header_bar_pack_end(head, narrow); adw_header_bar_pack_end(head, view);
    if (folder) adw_header_bar_pack_end(head, folder);
    gtk_widget_set_size_request(field, 220, -1); gtk_widget_set_hexpand(field, 0); gtk_widget_set_hexpand(search, 0);
    gtk_widget_set_margin_start(title, 2); gtk_widget_set_margin_end(title, 12);
    ON(field, "notify::visible-child-name", switched, NULL); switched(field);
    g_object_unref(field); g_object_unref(search); g_object_unref(view); if (folder) g_object_unref(folder);
}

/* the sidebar: Recents, Favorites, Locations */
enum { S_RECENT, S_FAVORITES, S_CLOUD, S_PLACES, S_NONE };
static int place(W row, int *rank) {
    int section = 0, group;
    char *uri = NULL;
    g_object_get(row, "section-type", &section, "uri", &uri, NULL);
    *rank = 1;
    if (section == 2) group = S_FAVORITES;
    else if (section == 3) group = S_CLOUD;
    else if (uri && !strncmp(uri, "recent:", 7)) group = S_RECENT;
    else if (uri && strstr(uri, "starred:")) group = S_NONE;
    else {
        group = S_PLACES;
        if (section == 1 && uri) *rank = !strncmp(uri, "file:", 5) ? 0 : !strncmp(uri, "trash:", 6) ? 3 : 2;
    }
    g_free(uri);
    return group;
}
typedef struct { Sort sort; void *data; Destroy gone; } Old;
static int by_place(W a, W b, void *data) {
    Old *old = data;
    int ra, rb;
    if (is(a, "NautilusSidebarRow") && is(b, "NautilusSidebarRow")) {
        const int ga = place(a, &ra), gb = place(b, &rb);
        if (ga != gb) return ga - gb;
        if (ra != rb) return ra - rb;
    }
    return old->sort(a, b, old->data);
}
static void old_gone(void *data) { Old *old = data; if (old->gone) old->gone(old->data); free(old); }
static int not_starred(W row, void *data) { int r; (void)data; return !is(row, "NautilusSidebarRow") || place(row, &r) != S_NONE; }
static void place_title(W row, W before, void *data) {
    int r;
    const int group = place(row, &r);
    W label = NULL;
    (void)data;
    if ((!before || place(before, &r) != group) && !gtk_widget_has_css_class(row, "sidebar-new-bookmark-row")) {
        if (group == S_FAVORITES) label = gtk_label_new(T("Favorites"));
        if (group == S_PLACES) label = gtk_label_new(T("Locations"));
    }
    if (label) { gtk_label_set_xalign(label, 0); gtk_widget_add_css_class(label, "pharos-section"); }
    gtk_list_box_row_set_header(row, label);
}

/* ---- where the programs pass by */
void gtk_widget_init_template(W widget) {
    static void (*real)(W);
    if (!real) real = (void (*)(W))dlsym(RTLD_NEXT, "gtk_widget_init_template");
    real(widget);
    if (app == SETTINGS) {
        if (is(widget, "CcWindow")) { careful(); settings_window(widget); }
        /* it has Cancel; the close button beside it only takes the room of the title */
        else if (is(widget, "CcLanguageChooser")) {
            W child = NULL, head = NULL;
            g_object_get(widget, "child", &child, NULL);  /* not in the dialog's own tree before it is shown */
            if (child) { head = find(child, "AdwHeaderBar", NULL); g_object_unref(child); }
            if (head) g_object_set(head, "show-start-title-buttons", 0, NULL);
            g_object_set(widget, "content-width", 460, NULL);
        }
        else if (is(widget, "CcSystemPanel")) general_panel(widget);
        else if (is(widget, "CcMultitaskingPanel")) dock_panel(widget);
    } else if (app == FILES && is(widget, "NautilusWindow")) { careful(); files_window(widget); }
}

void gtk_list_box_set_sort_func(W box, Sort sort, void *data, Destroy gone) {
    static void (*real)(W, Sort, void *, Destroy);
    if (!real) real = (void (*)(W, Sort, void *, Destroy))dlsym(RTLD_NEXT, "gtk_list_box_set_sort_func");
    if (app == SETTINGS && named(box, "main_listbox") && !panels) {
        W click = gtk_gesture_click_new();
        panels = box;
        real(box, by_panel, NULL, NULL);
        gtk_list_box_set_filter_func(box, in_list, NULL, NULL);
        gtk_event_controller_set_propagation_phase(click, 1);
        ON(click, "pressed", pressed, NULL);
        gtk_widget_add_controller(box, click);
        AFTER(box, "row-activated", activated, NULL);
        ON(box, "row-selected", selected, NULL);
    } else if (app == FILES && sort) {
        Old *old = malloc(sizeof *old);
        if (!old) { real(box, sort, data, gone); return; }
        old->sort = sort; old->data = data; old->gone = gone;
        real(box, by_place, old, old_gone);
    } else real(box, sort, data, gone);
}

void gtk_list_box_set_header_func(W box, Header header, void *data, Destroy gone) {
    static void (*real)(W, Header, void *, Destroy);
    if (!real) real = (void (*)(W, Header, void *, Destroy))dlsym(RTLD_NEXT, "gtk_list_box_set_header_func");
    if (app == SETTINGS && box == panels) real(box, gap, NULL, NULL);
    else if (app == FILES && gtk_widget_has_css_class(box, "navigation-sidebar")) {
        real(box, place_title, NULL, NULL);
        gtk_list_box_set_filter_func(box, not_starred, NULL, NULL);
    } else real(box, header, data, gone);
}

void gtk_list_box_append(W box, W row) {
    static void (*real)(W, W);
    if (!real) real = (void (*)(W, W))dlsym(RTLD_NEXT, "gtk_list_box_append");
    if (app == SETTINGS && (box == panels || named(box, "search_listbox")) && panel_of(row) < PANELS_N) {
        W grid = find(row, "GtkGrid", NULL);
        tile(row);
        if (grid) { gtk_widget_set_margin_top(grid, 5); gtk_widget_set_margin_bottom(grid, 5); }
        /* the people of this computer have a line of their own */
        if (box == panels && shows(row, "org.gnome.Settings-users-symbolic")) gtk_widget_set_visible(row, 1);
    }
    real(box, row);
}

const char *g_app_info_get_name(W info) {
    static const struct { const char *panel, *name; } NAMES[] = {
        {"system", "General"}, {"multitasking", "Desktop & Dock"}, {"power", "Energy"}, {"wellbeing", "Screen Time"},
        {"online-accounts", "Internet Accounts"}, {"users", "Users & Groups"}, {"printers", "Printers & Scanners"},
    };
    static const char *(*real)(W);
    const char *name, *id;
    char panel[64];
    glob_t battery;
    if (!real) real = (const char *(*)(W))dlsym(RTLD_NEXT, "g_app_info_get_name");
    name = real(info);
    if (app != SETTINGS || !(id = g_app_info_get_id(info)) || strncmp(id, "gnome-", 6)) return name;
    for (unsigned i = 0; i < sizeof NAMES / sizeof *NAMES; i++) {
        snprintf(panel, sizeof panel, "gnome-%s-panel.desktop", NAMES[i].panel);
        if (strcmp(id, panel)) continue;
        if (!strcmp(NAMES[i].panel, "power") && !glob("/sys/class/power_supply/BAT*", 0, NULL, &battery)) {
            globfree(&battery);
            return rename_to("Battery", name);
        }
        return rename_to(NAMES[i].name, name);
    }
    return dgettext("gnome-control-center-2.0", name);  /* still English where GNOME's own translation has a hole */
}

/* Keys are written with the signs on them. In Files, Command arrives as Control. */
static const char *key_sign(const char *k) {
    if (!strcmp(k, "Super") || !strcmp(k, "Meta")) return "⌘";
    if (!strcmp(k, "Ctrl")) return app == FILES ? "⌘" : "⌃";
    if (!strcmp(k, "Alt")) return "⌥";
    if (!strcmp(k, "Shift")) return "⇧";
    return NULL;
}
const char *g_dpgettext(const char *domain, const char *id, size_t offset) {
    static const char *(*real)(const char *, const char *, size_t);
    if (!real) real = (const char *(*)(const char *, const char *, size_t))dlsym(RTLD_NEXT, "g_dpgettext");
    const char *sign = app != OTHER && id && !strncmp(id, "keyboard label\004", 15) ? key_sign(id + 15) : NULL;
    return sign ? sign : real(domain, id, offset);
}
const char *g_dpgettext2(const char *domain, const char *context, const char *id) {
    static const char *(*real)(const char *, const char *, const char *);
    if (!real) real = (const char *(*)(const char *, const char *, const char *))dlsym(RTLD_NEXT, "g_dpgettext2");
    const char *sign = app != OTHER && id && context && !strcmp(context, "keyboard label") ? key_sign(id) : NULL;
    return sign ? sign : real(domain, context, id);
}

/* Chinese, Japanese and Korean name the letter for the Alt key in brackets: "About(_A)". A Mac has no such letters.
   All of gettext ends up here, also what GTK reads from its own files. */
char *dcgettext(const char *domain, const char *id, int category) {
    static char *(*real)(const char *, const char *, int);
    if (!real) real = (char *(*)(const char *, const char *, int))dlsym(RTLD_NEXT, "dcgettext");
    char *said = real(domain, id, category), *at, text[512];
    if (app == OTHER || !said || said == id || !(at = strstr(said, "(_")) || !at[2] || at[3] != ')') return said;
    size_t n = at - said, rest = strlen(at + 4);
    while (n && said[n - 1] == ' ') n--;
    if (n + rest >= sizeof text) return said;
    memcpy(text, said, n);
    memcpy(text + n, at + 4, rest + 1);
    return (char *)g_intern_string(text);
}

/* ⌘W, not ⌘+W */
static char *without_plus(char *label) {
    static const char *const SIGNS[] = {"⌘", "⌃", "⌥", "⇧"};
    if (app == OTHER || !label) return label;
    for (unsigned i = 0; i < sizeof SIGNS / sizeof *SIGNS; i++) {
        const size_t n = strlen(SIGNS[i]);
        for (char *at = label; (at = strstr(at, SIGNS[i])); at += n)
            if (at[n] == '+' && at[n + 1]) memmove(at + n, at + n + 1, strlen(at + n + 1) + 1);
    }
    return label;
}
char *gtk_accelerator_get_label(unsigned key, unsigned mods) {
    static char *(*real)(unsigned, unsigned);
    if (!real) real = (char *(*)(unsigned, unsigned))dlsym(RTLD_NEXT, "gtk_accelerator_get_label");
    return without_plus(real(key, mods));
}
char *gtk_accelerator_get_label_with_keycode(W display, unsigned key, unsigned code, unsigned mods) {
    static char *(*real)(W, unsigned, unsigned, unsigned);
    if (!real) real = (char *(*)(W, unsigned, unsigned, unsigned))dlsym(RTLD_NEXT, "gtk_accelerator_get_label_with_keycode");
    return without_plus(real(display, key, code, mods));
}

/* While a new shortcut is being pressed, the key daemon must pass Command on as it is. */
static void raw_keys(int on) {
    static char before;
    const int fd = open("/run/pharos/focus", O_RDWR | O_CLOEXEC | O_NOFOLLOW);
    if (fd < 0) return;
    if (on) {
        if (!before && read(fd, &before, 1) == 1 && lseek(fd, 0, SEEK_SET) == 0 && write(fd, "k", 1) < 0) before = 0;
    } else if (before) {
        if (write(fd, &before, 1) == 1) before = 0;
    }
    close(fd);
}
void gdk_toplevel_inhibit_system_shortcuts(W top, W event) {
    static void (*real)(W, W);
    if (!real) real = (void (*)(W, W))dlsym(RTLD_NEXT, "gdk_toplevel_inhibit_system_shortcuts");
    if (app == SETTINGS) raw_keys(1);
    real(top, event);
}
void gdk_toplevel_restore_system_shortcuts(W top) {
    static void (*real)(W);
    if (!real) real = (void (*)(W))dlsym(RTLD_NEXT, "gdk_toplevel_restore_system_shortcuts");
    if (app == SETTINGS) raw_keys(0);
    real(top);
}
