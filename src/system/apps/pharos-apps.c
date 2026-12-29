/* PharOS apps: puts Settings and Files in the order Mac hands know.
 *
 * Loaded into these two programs only (see the start scripts next to this file). It changes no file of
 * theirs: once a window has been built, its parts are found by name and moved, hidden or
 * renamed. Whatever is not found, because a newer version calls it something else, is left as it is.
 * Colours and spacing are in gtk-4.0/pharos-apps.css. The pages of PharOS itself are in dpi.c, sound.c, privacy.c,
 * replay.c and connect.c, made of the parts in pieces.c.
 */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <fcntl.h>
#include <glob.h>
#include <locale.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/statvfs.h>
#include <unistd.h>

#include "toolkit.h"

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
W above(W w, const char *type) {
    while (w && !is(w, type)) w = gtk_widget_get_parent(w);
    return w;
}
static void hide(W w) { if (w) gtk_widget_set_visible(w, 0); }

/* ---- words */
/* the same English words may need others elsewhere: the menu says "lock the screen", Settings "the locked screen" */
static const char *in_settings(const char *both) {
    const char *said = T(both);
    return said == both ? strchr(both, 4) + 1 : said;
}
#define P(text) in_settings("Settings\004" text)

/* A name is changed only where it can be said in the language of the session. */
static const char *rename_to(const char *text, const char *old) {
    const char *said, *lang = setlocale(LC_MESSAGES, NULL);
    bind_textdomain_codeset("pharos-desktop", "UTF-8");
    said = T(text);
    if (said != text) return said;  /* also when it is written as in English: "General" in Spanish */
    return !lang || !strncmp(lang, "en", 2) || !strcmp(lang, "C") || !strncmp(lang, "C.", 2) ? text : old;
}

static void rename_title(W w, const char *said) { g_object_set(w, "title", said, NULL); }
#define RENAME(w, text) do { \
    W named_ = (w); char *old_ = NULL; \
    if (named_) { g_object_get(named_, "title", &old_, NULL); rename_title(named_, rename_to(text, old_)); g_free(old_); } \
} while (0)

/* ---- Settings: the list on the left, in the order of the Mac. "under" is the page of an entry that has no
   line there: the Mac keeps it inside another one. */
#define USERS "org.gnome.Settings-users-symbolic"
#define SYSTEM "org.gnome.Settings-system-symbolic"
#define APPEARANCE "org.gnome.Settings-appearance-symbolic"
#define NETWORK "org.gnome.Settings-network-symbolic"
#define PRIVACY "org.gnome.Settings-privacy-symbolic"
#define APPS "org.gnome.Settings-applications-symbolic"
#define SHARING "org.gnome.Settings-sharing-symbolic"
#define COLOR "org.gnome.Settings-color-symbolic"
#define WALLPAPER "preferences-desktop-wallpaper-symbolic"
#define VPN "network-vpn-symbolic"
#define DISK "drive-harddisk-symbolic"
#define LOCK "system-lock-screen-symbolic"
#define SHIELD "security-high-symbolic"
#define UPDATE "system-update-symbolic"
#define CENSOR "view-conceal-symbolic"
#define REPLAY "pharos-replay-symbolic"
#define TOGETHER "computer-symbolic"
static const struct { const char *icon, *tile; int group; const char *under; } PANELS[] = {
    {USERS, "blue", 7, NULL},
    {UPDATE, "grey", 7, NULL},
    {"network-wireless-symbolic", "blue", 0, NULL},
    {"org.gnome.Settings-bluetooth-symbolic", "blue", 0, NULL},
    {NETWORK, "blue", 0, NULL},
    {VPN, "blue", 0, NULL},
    {SHIELD, "indigo", 0, NULL},
    {TOGETHER, "purple", 0, NULL},
    {"org.gnome.Settings-mobile-network-symbolic", "green", 0, NULL},
    {"org.gnome.Settings-power-symbolic", "green", 0, NULL},
    {SYSTEM, "grey", 1, NULL},
    {"org.gnome.Settings-about-symbolic", "grey", 1, NULL},
    {"org.gnome.Settings-time-symbolic", "blue", 1, NULL},
    {"org.gnome.Settings-region-symbolic", "blue", 1, NULL},
    {"org.gnome.Settings-remote-desktop-symbolic", "indigo", 1, NULL},
    {"utilities-terminal-symbolic", "black", 1, NULL},
    {SHARING, "grey", 1, "cc_sharing_panel_get_type"},
    {APPS, "blue", 1, "cc_applications_panel_get_type"},
    {COLOR, "orange", 1, "cc_color_panel_get_type"},
    {"org.gnome.Settings-accessibility-symbolic", "blue", 1, NULL},
    {APPEARANCE, "black", 1, NULL},
    {"org.gnome.Settings-multitasking-symbolic", "black", 1, NULL},
    {"org.gnome.Settings-display-symbolic", "blue", 1, NULL},
    {"org.gnome.Settings-search-symbolic", "grey", 1, NULL},
    {WALLPAPER, "blue", 1, NULL},
    {"org.gnome.Settings-notifications-symbolic", "red", 2, NULL},
    {"org.gnome.Settings-sound-symbolic", "pink", 2, NULL},
    {"org.gnome.Settings-wellbeing-symbolic", "indigo", 2, NULL},
    {LOCK, "black", 3, NULL},
    {PRIVACY, "blue", 3, NULL},
    {CENSOR, "indigo", 3, NULL},
    {REPLAY, "red", 3, NULL},
    {"org.gnome.Settings-online-accounts-symbolic", "blue", 4, NULL},
    {"org.gnome.Settings-keyboard-symbolic", "grey", 5, NULL},
    {"org.gnome.Settings-mouse-symbolic", "grey", 5, NULL},
    {"org.gnome.Settings-printers-symbolic", "grey", 5, NULL},
    {"org.gnome.Settings-wacom-symbolic", "grey", 5, NULL},
};
enum { PANELS_N = sizeof PANELS / sizeof *PANELS };

static int panel_of(W row) {
    const char *icon = g_object_get_data(row, "pharos-line");
    W image = icon ? NULL : find(row, "GtkImage", NULL);
    if (image) icon = gtk_image_get_icon_name(image);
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
static int in_list(W row, void *data) {
    const int p = panel_of(row);
    (void)data;
    return p == PANELS_N || !PANELS[p].under;
}

static W panels, chosen;        /* the list; the row that was activated last */
static int clicked;
static const char *wanted;     /* the line a program asked for by the name of its page */
static void (*inner)(W);       /* a page inside the panel, to be opened with it */
static void pressed(void) { clicked = 1; }

static W panel_row(const char *icon) {
    for (W c = panels ? gtk_widget_get_first_child(panels) : NULL; c; c = gtk_widget_get_next_sibling(c))
        if (is(c, "GtkListBoxRow") && shows(c, icon)) return c;
    return NULL;
}
static const char *name_of(const char *icon) {
    W row = panel_row(icon), label = row ? find(row, "GtkLabel", NULL) : NULL;
    return label ? gtk_label_get_text(label) : NULL;
}

/* Some entries are parts of a panel here, or pages of ours. Their line shares what the program keeps with the line of
   that panel, so it opens the panel; settle() then shows the right part. */
static void own_line(W box, W beside, const char *icon, const char *name) {
    W row = gtk_list_box_row_new(), line = gtk_box_new(0, 12), label = gtk_label_new(name);
    gtk_label_set_xalign(label, 0); gtk_widget_set_hexpand(label, 1);
    gtk_box_append(line, gtk_image_new_from_icon_name(icon)); gtk_box_append(line, label);
    gtk_widget_set_margin_top(line, 5); gtk_widget_set_margin_bottom(line, 5);
    gtk_widget_set_margin_start(line, 6); gtk_widget_set_margin_end(line, 6);
    gtk_list_box_row_set_child(row, line);
    g_object_set_data(row, "pharos-line", (void *)icon);
    g_object_set_data(row, "data", g_object_get_data(beside, "data"));
    g_object_bind_property(beside, "visible", row, "visible", 2);
    tile(row);
    gtk_list_box_append(box, row);
}
/* GNOME's search knows only its own panels; these lines are found by their name */
static struct { Filter filter; void *data; } search;
static int found(W row, void *data) {
    W entry = find(above(row, "CcWindow"), NULL, "search_entry");
    (void)data;
    if (!g_object_get_data(row, "pharos-line")) return search.filter(row, search.data);
    if (!entry) return 0;
    char *typed = g_utf8_casefold(gtk_editable_get_text(entry), -1), *name = g_utf8_casefold(gtk_label_get_text(find(row, "GtkLabel", NULL)), -1);
    const int hit = strstr(name, typed) != NULL;
    g_free(typed); g_free(name);
    return hit;
}
static void open_storage(W);
/* the program has opened the panel by now, settle() is still to come */
static void found_line(W box, W row) {
    const char *icon = g_object_get_data(row, "pharos-line");
    (void)box;
    if (icon && !strcmp(icon, DISK)) inner = open_storage;
    else if (icon && !strcmp(icon, SHIELD)) inner = open_dpi;
    else if (icon) chosen = panel_row(icon);
}
/* shows only the group around the widget "id", or all but that one */
static void part(W panel, const char *id, int only) {
    W group = above(find(panel, NULL, id), "AdwPreferencesGroup");
    if (!group) return;
    for (W c = gtk_widget_get_first_child(gtk_widget_get_parent(group)); c; c = gtk_widget_get_next_sibling(c)) {
        const int wanted = (c == group) == only;
        if (!wanted && gtk_widget_get_visible(c)) { hide(c); g_object_set_data(c, "pharos-off", c); }
        else if (wanted && g_object_get_data(c, "pharos-off")) { gtk_widget_set_visible(c, 1); g_object_set_data(c, "pharos-off", NULL); }
    }
    adw_preferences_group_set_title(group, "");         /* the page has the name already */
}

W row_like(const char *title, const char *icon) {
    W row = g_object_new(g_type_from_name("CcListRow"), "title", title, "icon-name", icon, "show-arrow", 1, "activatable", 1, "use-markup", 0, NULL);
    tile(row);
    return row;
}
static void as_if_clicked(W row, void *old) { (void)row; g_signal_emit_by_name(old, "activated"); }

/* The Mac has access from outside in Sharing; here both lines come from General. */
static void sharing_page(W page, W general) {
    static const char *const files[] = {"personal_file_sharing_row", "media_sharing_row"};
    W remote = g_object_get_data(general, "pharos-remote"), shell = g_object_get_data(general, "pharos-shell");
    W group = above(find(page, NULL, files[0]), "AdwPreferencesGroup"), row;
    if (!group) return;
    if (remote && gtk_widget_get_visible(remote)) {
        row = row_like(rename_to("Screen Sharing", "Remote Desktop"), "org.gnome.Settings-remote-desktop-symbolic");
        g_object_set(row, "action-target", g_variant_new_string("remote-desktop"), "action-name", "navigation.push", NULL);
        adw_preferences_group_add(group, row);
    }
    for (int i = 0; i < 2; i++) if ((row = find(page, NULL, files[i]))) {
        g_object_ref(row); adw_preferences_group_remove(group, row); adw_preferences_group_add(group, row); g_object_unref(row);
        g_object_set(row, "subtitle", "", NULL); tile(row);
    }
    if (shell) {
        row = row_like(rename_to("Remote Login", "Secure Shell"), "utilities-terminal-symbolic");
        ON(row, "activated", as_if_clicked, shell);
        adw_preferences_group_add(group, row);
    }
}

/* Opens a panel as a page of the one that is open, with the way back at the top left. */
static void open_under(const char *icon, int slide) {
    W window = above(panels, "CcWindow"), nav = find(window, "AdwNavigationView", "navigation"), panel = NULL, page;
    const int p = panel_of(panel_row(icon));
    GType (*type)(void) = (GType (*)(void))dlsym(RTLD_DEFAULT, PANELS[p].under);
    struct list *(*subpages)(W) = (struct list *(*)(W))dlsym(RTLD_DEFAULT, "cc_panel_get_subpages");
    if (!nav || !type || !subpages) return;
    g_object_get(window, "active-panel", &panel, NULL);
    page = g_object_new(type(), "window", window, "title", name_of(icon), NULL);
    if (panel && !strcmp(icon, SHARING)) sharing_page(page, panel);
    struct list *all = subpages(page);
    for (struct list *l = all; l; l = l->next) {
        W old = adw_navigation_view_find_page(nav, adw_navigation_page_get_tag(l->data));
        if (old) adw_navigation_view_remove(nav, old);
        adw_navigation_view_add(nav, l->data);
    }
    g_list_free(all);
    if (slide) adw_navigation_view_push(nav, page);
    else adw_navigation_view_replace(nav, (W[]){panel, page}, 2);
    if (panel) g_object_unref(panel);
}
static void go_to(W row, void *icon) { (void)row; open_under(icon, 1); }

static W waiting;       /* the line of an update, see below */
static int to_top(void *info) {
    (void)info;
    gtk_adjustment_set_value(gtk_scrolled_window_get_vadjustment(above(panels, "GtkScrolledWindow")), 0);
    return 0;
}
/* After a line was activated: the right page of the panel, its name, and the right line marked. */
static int settle(void *data) {
    W row = chosen, window = above(panels, "CcWindow"), nav = find(window, "AdwNavigationView", "navigation");
    W stack, first, seen, page, panel = NULL;
    const int asked = clicked;
    const char *const by_name = wanted;
    void (*const page_inside)(W) = inner;
    (void)data;
    clicked = 0; wanted = NULL; chosen = NULL; inner = NULL;
    if (row && nav) g_object_get(window, "active-panel", &panel, NULL);
    if (!panel) return 0;
    stack = adw_navigation_view_get_navigation_stack(nav);
    first = g_list_model_get_item(stack, 0); seen = adw_navigation_view_get_visible_page(nav);
    const int p = panel_of(row);
    if (p < PANELS_N && PANELS[p].under) {
        /* found by the search, or named on the command line; a page inside it has its way back already */
        W home = panel_row(SYSTEM);
        if (g_list_model_get_n_items(stack) == 1) { g_signal_emit_by_name(home, "activate"); open_under(PANELS[p].icon, 0); }
        gtk_list_box_select_row(panels, home);
    } else {
        if (by_name) row = panel_row(by_name);
        if (!asked && seen != first) {
            if (is(seen, "CcUsersPage")) row = panel_row(USERS);
            if (is(seen, "CcScreenPage")) row = panel_row(LOCK);
        }
        page = panel;
        if (shows(row, LOCK)) page = adw_navigation_view_find_page(nav, "screenlock");
        if (shows(row, USERS)) {
            if (is(first, "CcUsersPage")) page = first;
            else {
                if (!is(seen, "CcUsersPage")) gtk_widget_activate_action(window, "navigation.push", "s", "users");
                page = adw_navigation_view_get_visible_page(nav);
            }
        }
        if (shows(row, CENSOR) || shows(row, REPLAY) || shows(row, TOGETHER)) {
            /* made anew each time it is opened, and gone with it */
            W inside = shows(row, CENSOR) ? privacy_page() : shows(row, REPLAY) ? replay_page() : connect_page();
            if (inside) page = framed(inside, "");
        }
        if (page && page != first) adw_navigation_view_replace(nav, &page, 1);
        else if (page && asked) adw_navigation_view_pop_to_page(nav, page);
        const char *name = shows(row, USERS) ? T("Account") : gtk_label_get_text(find(row, "GtkLabel", NULL));
        if (page) g_object_set(page, "title", name, NULL);
        /* the page of the account itself lies inside this one and has a name of its own */
        if (shows(row, USERS) && (page = find(page, "CcUserPage", NULL))) g_object_set(page, "title", name, NULL);
        part(panel, "background_chooser", shows(row, WALLPAPER));
        part(panel, "box_vpn", shows(row, VPN));
        gtk_list_box_select_row(panels, row);
        /* at the start GNOME still scrolls to the line it opened itself; after that, the top must be seen if it matters */
        if (shows(row, USERS) || (!asked && waiting && gtk_widget_get_visible(waiting))) g_idle_add_full(300, to_top, NULL, NULL);
        if (page_inside) page_inside(panel);
    }
    g_object_unref(first); g_object_unref(stack); g_object_unref(panel);
    return 0;
}
/* before the next picture is drawn */
static void settle_soon(W row) { if (!chosen) g_idle_add_full(-100, settle, NULL, NULL); chosen = row; }
static void activated(W box, W row) { (void)box; settle_soon(row); }

/* "gnome-control-center background wallpaper" is the menu of the desktop, "privacy replay-buffer" that of Replay Buffer,
   "privacy pharos-connect" that of PharOS Connect */
W adw_navigation_view_find_page(W nav, const char *tag) {
    static W (*real)(W, const char *);
    if (!real) real = (W (*)(W, const char *))dlsym(RTLD_NEXT, "adw_navigation_view_find_page");
    static const char *const NAMED[][2] = {{"wallpaper", WALLPAPER}, {"replay-buffer", REPLAY}, {"pharos-connect", TOGETHER}};
    for (int i = 0; app == SETTINGS && tag && i < 3; i++) if (!strcmp(tag, NAMED[i][0])) settle_soon(panel_row(wanted = NAMED[i][1]));
    return real(nav, tag);
}

/* ---- Settings: whoever sits at the computer stands above the list, and under them a line while an update waits */
static W me(void) { return act_user_manager_get_user(act_user_manager_get_default(), g_get_user_name()); }
/* tells "f" about the account now and whenever it changes, as long as "w" is there */
static void follow_me(W w, void (*f)(W)) {
    g_signal_connect_object(me(), "notify::is-loaded", (void (*)(void))f, w, 2);
    g_signal_connect_object(me(), "changed", (void (*)(void))f, w, 2);
    f(w);
}
static void account_shown(W row) {
    W avatar = find(row, "AdwAvatar", NULL), picture = NULL;
    const char *name = act_user_get_real_name(me()), *file = act_user_get_icon_file(me());
    if (!name || !*name) name = g_get_user_name();
    if (file) picture = gdk_texture_new_from_filename(file, NULL);
    adw_avatar_set_text(avatar, name); adw_avatar_set_custom_image(avatar, picture);
    if (picture) g_object_unref(picture);
    gtk_label_set_text(g_object_get_data(row, "pharos-name"), name);
    gtk_label_set_text(g_object_get_data(row, "pharos-kind"), act_user_get_account_type(me()) ? T("Administrator") : P("Standard"));
}
static void account_line(W row) {
    W line = gtk_box_new(0, 10), words = gtk_box_new(1, 0), name = gtk_label_new(""), kind = gtk_label_new("");
    gtk_label_set_xalign(name, 0); gtk_label_set_xalign(kind, 0);
    gtk_label_set_ellipsize(name, 3); gtk_label_set_ellipsize(kind, 3);
    gtk_widget_add_css_class(name, "heading"); gtk_widget_add_css_class(kind, "caption"); gtk_widget_add_css_class(kind, "dim-label");
    gtk_box_append(words, name); gtk_box_append(words, kind); gtk_widget_set_valign(words, 3);
    gtk_box_append(line, adw_avatar_new(40, "", 1)); gtk_box_append(line, words);
    gtk_widget_add_css_class(line, "pharos-account");
    g_object_set_data(row, "pharos-line", USERS);
    g_object_set_data(row, "pharos-name", name); g_object_set_data(row, "pharos-kind", kind);
    /* the program still knows the parts it made for this line */
    g_object_set_data_full(row, "pharos-old", g_object_ref(gtk_list_box_row_get_child(row)), g_object_unref);
    gtk_list_box_row_set_child(row, line);
    follow_me(row, account_shown);
}
static void look_for_update(void) {
    char told[4096];
    snprintf(told, sizeof told, "%s/pharos/update", g_get_user_cache_dir());       /* written by apps/update.js */
    if (waiting) gtk_widget_set_visible(waiting, !access(told, F_OK));
}
static void open_update(W row, void *info) {
    W context = gdk_display_get_app_launch_context(gtk_widget_get_display(row));
    g_app_info_launch(info, NULL, context, NULL);
    g_object_unref(context);
}
static void update_line(W box) {
    W info = g_desktop_app_info_new("org.pharos.Update.desktop"), button = gtk_button_new(), line = gtk_box_new(0, 8);
    W label = gtk_label_new(T("Software Update Available")), badge = gtk_label_new("1");
    if (!info) return;
    gtk_label_set_xalign(label, 0); g_object_set(label, "wrap", 1, "hexpand", 1, NULL);
    gtk_widget_add_css_class(badge, "pharos-badge"); gtk_widget_set_valign(badge, 3);
    gtk_box_append(line, label); gtk_box_append(line, badge);
    gtk_button_set_child(button, line); gtk_widget_add_css_class(button, "flat");
    ON(button, "clicked", open_update, info);
    waiting = gtk_list_box_row_new();
    g_object_set(waiting, "activatable", 0, "selectable", 0, "focusable", 0, "child", button, NULL);
    gtk_widget_add_css_class(waiting, "pharos-update");
    g_object_set_data(waiting, "pharos-line", UPDATE);
    look_for_update();
    gtk_list_box_append(box, waiting);
}

/* the page of an account; nobody gets in here without being asked */
static void take_out(W row) { if (row) adw_preferences_group_remove(above(row, "AdwPreferencesGroup"), row); }
static void removal_answered(W dialog, const char *answer) {
    (void)dialog;
    if (strcmp(answer, "yes")) return;
    /* 2: without a password; the system asks for the present one first */
    g_dbus_connection_call(g_bus_get_sync(1, NULL, NULL), "org.freedesktop.Accounts", act_user_get_object_path(me()), "org.freedesktop.Accounts.User",
        "SetPasswordMode", g_variant_new("(i)", 2), NULL, 2, 180000, NULL, NULL, NULL);
}
static void remove_password(W row) {
    W dialog = adw_alert_dialog_new(T("Remove the password?"),
        T("Without a password, anyone can use this computer, and apps can get administrator access without asking."));
    adw_alert_dialog_add_response(dialog, "no", T("Cancel")); adw_alert_dialog_add_response(dialog, "yes", T("Remove"));
    adw_alert_dialog_set_response_appearance(dialog, "yes", 2);
    ON(dialog, "response", removal_answered, NULL);
    adw_dialog_present(dialog, row);
}
static void password_shown(W row) { gtk_widget_set_visible(row, act_user_get_password_mode(me()) != 2); }
static void users_page(W page) {
    W password = find(page, NULL, "password_row"), row;
    take_out(find(page, NULL, "add_enterprise_user_button_row"));
    if (!password) return;
    row = g_object_new(adw_button_row_get_type(), "title", T("Remove Password…"), NULL);
    gtk_widget_add_css_class(row, "destructive-action");
    ON(row, "activated", remove_password, NULL);
    adw_preferences_group_add(above(password, "AdwPreferencesGroup"), row);
    follow_me(row, password_shown);
}

/* "Fingerprint" opens our own window (finger.js) in place of GNOME's; GNOME does not notice what is done there */
static void finger_shown(W tool, W result, void *row) {
    g_subprocess_wait_finish(tool, result, NULL);
    g_object_set(row, "secondary-label", g_subprocess_get_successful(tool) ? dgettext("gnome-control-center-2.0", "Enabled") : dgettext("gnome-control-center-2.0", "Disabled"), NULL);
    gtk_widget_set_sensitive(row, 1);
    g_object_unref(tool); g_object_unref(row);
}
static void finger_opened(W row) {
    W tool = g_subprocess_new(0, NULL, "gjs", "-m", "/usr/share/pharos/finger/finger.js", NULL);
    if (!tool) return;
    gtk_widget_set_sensitive(row, 0);
    g_subprocess_wait_async(tool, NULL, finger_shown, g_object_ref(row));
}
static void user_page(W page) {
    W finger = find(page, NULL, "fingerprint_row");
    take_out(find(page, NULL, "auto_login_row"));
    if (!finger) return;
    RENAME(finger, "Fingerprint");
    g_signal_handlers_disconnect_matched(finger, 1, g_signal_lookup("activated", adw_action_row_get_type()), 0, NULL, NULL, NULL);
    ON(finger, "activated", finger_opened, NULL);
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
    ON(window, "notify::is-active", look_for_update, NULL);
}

/* General > Storage. Sizes are counted when the page is opened; what no folder explains is System Data. */
enum { APPLICATIONS, DOCUMENTS, MOVIES, MUSIC, PHOTOS, TRASH, PHAROS, REST, KINDS };
static const struct { const char *icon, *color; } KIND[KINDS] = {
    {APPS, "#ff453a"}, {"folder-documents-symbolic", "#ff9f0a"}, {"folder-videos-symbolic", "#bf5af2"}, {"folder-music-symbolic", "#32d74b"},
    {"folder-pictures-symbolic", "#ffd60a"}, {"user-trash-symbolic", "#64d2ff"}, {"pharos-logo-symbolic", "#7d7a88"}, {"applications-system-symbolic", "#aaa7b4"},
};
typedef struct { W page, bar, size[KINDS]; unsigned long long is[KINDS], used, all; int open[KINDS], left; } Storage;
typedef struct { Storage *of; int kind; } Count;

static void storage_shown(Storage *s) {
    static W style;
    char css[2048], *text;
    unsigned long long known = 0, at = 0;
    if (!s->left) {
        /* packed files count for more than the room they take */
        for (int k = 0; k < PHAROS; k++) known += s->is[k];
        const unsigned long long room = s->used > known ? s->used - known : 0;
        if (s->is[PHAROS] > room) s->is[PHAROS] = room;
        s->is[REST] = room - s->is[PHAROS];
        s->open[REST] = 0;
    }
    int n = snprintf(css, sizeof css, "#pharos-storage { background-image: linear-gradient(to %s", gtk_widget_get_direction(s->bar) == 2 ? "left" : "right");
    for (int k = 0; k < KINDS; k++) {
        const double from = 100.0 * at / s->all;
        if (!s->open[k]) at += s->is[k];
        if (at > s->used) at = s->used;
        n += snprintf(css + n, sizeof css - n, ", %s %d.%02d%%, %s %d.%02d%%", KIND[k].color, (int)from, (int)(from * 100) % 100,
            KIND[k].color, (int)(100.0 * at / s->all), (int)(10000.0 * at / s->all) % 100);
        if (s->open[k]) continue;
        text = g_format_size(s->is[k]); gtk_label_set_text(s->size[k], text); g_free(text);
    }
    n += snprintf(css + n, sizeof css - n, ", transparent %d.%02d%%); }", (int)(100.0 * at / s->all), (int)(10000.0 * at / s->all) % 100);
    for (int k = 0; k < KINDS; k++) n += snprintf(css + n, sizeof css - n, " .pharos-kind-%d { background-color: %s; }", k, KIND[k].color);
    if (!style) gtk_style_context_add_provider_for_display(gtk_widget_get_display(s->bar), style = gtk_css_provider_new(), 800);
    gtk_css_provider_load_from_string(style, css);
}
static void counted(W file, W result, void *data) {
    Count *c = data;
    Storage *s = c->of;
    unsigned long long size = 0;
    if (g_file_measure_disk_usage_finish(file, result, &size, NULL, NULL, NULL)) s->is[c->kind] += size;
    s->open[c->kind]--; s->left--;
    storage_shown(s);
    g_object_unref(s->page); free(c);
}
static void count(Storage *s, int kind, const char *folder, const char *inside) {
    char path[4096];
    Count *c;
    if (!folder || (!*inside && !strcmp(folder, g_get_home_dir())) || !(c = malloc(sizeof *c))) return;
    snprintf(path, sizeof path, "%s%s", folder, inside);
    c->of = s; c->kind = kind; s->open[kind]++; s->left++;
    W file = g_file_new_for_path(path);
    g_object_ref(s->page);
    g_file_measure_disk_usage_async(file, 8, 200, NULL, NULL, NULL, counted, c);        /* this disk only */
    g_object_unref(file);
}
static void open_storage(W from) {
    const char *names[KINDS] = {T("Applications"), T("Documents"), T("Movies"), T("Music"), T("Photos"), T("Trash"), "PharOS", T("System Data")};
    W page = adw_preferences_page_new(), view = adw_toolbar_view_new(), top = adw_preferences_group_new(), tips = adw_preferences_group_new();
    W list = adw_preferences_group_new(), card = gtk_box_new(1, 10), line = gtk_box_new(0, 12), disk = gtk_label_new("PharOS"), usage, legend = adw_wrap_box_new();
    struct statvfs fs;
    char text[256], *used, *all;
    Storage *s = calloc(1, sizeof *s);
    if (!s || statvfs(g_get_home_dir(), &fs)) { free(s); return; }
    s->all = (unsigned long long)fs.f_blocks * fs.f_frsize; s->used = s->all - (unsigned long long)fs.f_bfree * fs.f_frsize;
    used = g_format_size(s->used); all = g_format_size(s->all);
    snprintf(text, sizeof text, T("%1$s of %2$s used"), used, all);
    g_free(used); g_free(all);

    usage = gtk_label_new(text); s->bar = gtk_box_new(0, 0);
    gtk_widget_set_name(s->bar, "pharos-storage");
    gtk_widget_add_css_class(card, "card"); gtk_widget_add_css_class(card, "pharos-storage");
    gtk_widget_add_css_class(disk, "heading"); gtk_widget_add_css_class(usage, "dim-label");
    gtk_label_set_xalign(disk, 0); gtk_widget_set_hexpand(disk, 1);
    gtk_box_append(line, disk); gtk_box_append(line, usage);
    g_object_set(legend, "child-spacing", 14, "line-spacing", 4, NULL);
    gtk_box_append(card, line); gtk_box_append(card, s->bar); gtk_box_append(card, legend);
    adw_preferences_group_add(top, card);

    adw_preferences_group_set_title(tips, T("Recommendations"));
    W trash = g_object_new(adw_switch_row_get_type(), "title", T("Empty Trash automatically"),
        "subtitle", T("Save space by automatically erasing items that have been in the Trash for more than 30 days."), NULL);
    W privacy = g_settings_new("org.gnome.desktop.privacy");
    g_settings_bind(privacy, "remove-old-trash-files", trash, "active", 0);
    g_object_unref(privacy);
    adw_preferences_group_add(tips, trash);

    for (int k = 0; k < KINDS; k++) {
        W row = g_object_new(adw_action_row_get_type(), "title", names[k], NULL), image = gtk_image_new_from_icon_name(KIND[k].icon);
        W entry = gtk_box_new(0, 5), dot = gtk_box_new(0, 0), name = gtk_label_new(names[k]);
        char kind[32];
        gtk_widget_add_css_class(image, "pharos-tile"); gtk_widget_set_valign(image, 3);
        s->size[k] = gtk_label_new(dgettext("gnome-control-center-2.0", "Calculating…"));
        gtk_widget_add_css_class(s->size[k], "dim-label"); gtk_widget_add_css_class(s->size[k], "numeric");
        adw_action_row_add_prefix(row, image); adw_action_row_add_suffix(row, s->size[k]);
        adw_preferences_group_add(list, row);
        snprintf(kind, sizeof kind, "pharos-kind-%d", k);
        gtk_widget_add_css_class(dot, "pharos-dot"); gtk_widget_add_css_class(dot, kind); gtk_widget_set_valign(dot, 3);
        gtk_widget_add_css_class(name, "caption"); gtk_widget_add_css_class(name, "dim-label");
        gtk_box_append(entry, dot); gtk_box_append(entry, name); adw_wrap_box_append(legend, entry);
    }
    adw_preferences_page_add(page, top); adw_preferences_page_add(page, tips); adw_preferences_page_add(page, list);
    adw_toolbar_view_add_top_bar(view, adw_header_bar_new()); adw_toolbar_view_set_content(view, page);
    s->page = adw_navigation_page_new(view, T("Storage"));
    g_object_set_data_full(s->page, "pharos-storage", s, free);
    adw_navigation_view_push(above(from, "AdwNavigationView"), s->page);

    s->open[REST] = 1;
    count(s, APPLICATIONS, "/var/lib/flatpak/repo", ""); count(s, APPLICATIONS, g_get_user_data_dir(), "/flatpak/repo");
    count(s, DOCUMENTS, g_get_user_special_dir(1), ""); count(s, DOCUMENTS, g_get_user_special_dir(0), ""); count(s, DOCUMENTS, g_get_user_special_dir(2), "");
    count(s, MUSIC, g_get_user_special_dir(3), ""); count(s, PHOTOS, g_get_user_special_dir(4), ""); count(s, MOVIES, g_get_user_special_dir(7), "");
    count(s, TRASH, g_get_user_data_dir(), "/Trash"); count(s, PHAROS, "/usr", "");
    storage_shown(s);
}

/* General: About, updates and storage first, then the clock, the language, the apps and sharing */
static void general_panel(W panel) {
    W about = find(panel, NULL, "about_row"), updates = find(panel, NULL, "software_updates_group");
    W group = above(about, "AdwPreferencesGroup"), page = above(group, "AdwPreferencesPage"), first, row;
    static const char *const keep[] = {"datetime_row", "region_row"}, *const pages[] = {APPS, SHARING};
    if (!group || !page) return;
    /* access from outside belongs to Sharing, see sharing_page() */
    for (W c = gtk_widget_get_first_child(gtk_widget_get_parent(about)), next; c; c = next) {
        next = gtk_widget_get_next_sibling(c);
        const char *as = named(c, "remote_desktop_row") ? "pharos-remote" : find(c, "GtkImage", NULL) && shows(c, "utilities-terminal-symbolic") ? "pharos-shell" : NULL;
        if (as) { g_object_set_data_full(panel, as, g_object_ref(c), g_object_unref); adw_preferences_group_remove(group, c); }
    }
    hide(find(panel, NULL, "users_row"));       /* has its own line in the list */
    first = adw_preferences_group_new();
    g_object_ref(about); adw_preferences_group_remove(group, about); adw_preferences_group_add(first, about); g_object_unref(about);
    g_object_set(about, "subtitle", "", NULL); tile(about);
    adw_preferences_page_insert(page, first, 0);
    /* our updates; the way to those of the system leads through the same window */
    W update = g_desktop_app_info_new("org.pharos.Update.desktop");
    if (update) {
        row = row_like(T("Software Update"), UPDATE);
        ON(row, "activated", open_update, update);
        adw_preferences_group_add(first, row);
        hide(updates);
    } else if (updates) tile(updates);
    row = row_like(T("Storage"), DISK);
    ON(row, "activated", open_storage, NULL);
    adw_preferences_group_add(first, row);
    for (int i = 0; i < 2; i++) if ((row = find(panel, NULL, keep[i]))) {
        g_object_ref(row); adw_preferences_group_remove(group, row); adw_preferences_group_add(group, row); g_object_unref(row);
        g_object_set(row, "subtitle", "", NULL); tile(row);
        if (i == 1) { g_object_set(row, "use-markup", 0, NULL); RENAME(row, "Language & Region"); }
    }
    for (int i = 0; i < 2; i++) if (name_of(pages[i]) && gtk_widget_get_visible(panel_row(pages[i]))) {
        row = row_like(name_of(pages[i]), pages[i]);
        ON(row, "activated", go_to, (void *)pages[i]);
        adw_preferences_group_add(group, row);
    }
}

/* About: the computer first, then its software; nothing about GNOME */
static W with_class(W w, const char *name) {
    if (!w || gtk_widget_has_css_class(w, name)) return w;
    for (W c = gtk_widget_get_first_child(w), hit; c; c = gtk_widget_get_next_sibling(c)) if ((hit = with_class(c, name))) return hit;
    return NULL;
}
static int release(void *object) { g_object_unref(object); return 0; }
static void answered(W row, void *spec, W about) { (void)row; (void)spec; g_idle_add(release, about); }
static void about_page(W about) {
    static const char *const order[] = {"processor_row", "memory_row", "disk_row"};
    W machine = find(about, NULL, "hardware_group"), page = above(machine, "AdwPreferencesPage"), version = find(about, NULL, "gnome_version_row"), row;
    W away[] = {above(with_class(about, "suggested-action"), "AdwPreferencesGroup"), above(find(about, "AdwButtonRow", NULL), "AdwPreferencesGroup")};
    if (version) {
        adw_preferences_group_remove(above(version, "AdwPreferencesGroup"), version);
        /* GNOME asks the shell for this number and crashes if the page is gone before the answer; so it waits for it */
        ON(version, "notify::subtitle", answered, g_object_ref(about));
    }
    if (!page) return;
    for (int i = 0; i < 2; i++) if (away[i]) adw_preferences_page_remove(page, away[i]);
    for (int i = 0; i < 3; i++) if ((row = find(machine, NULL, order[i]))) {
        g_object_ref(row); adw_preferences_group_remove(machine, row); adw_preferences_group_add(machine, row); g_object_unref(row);
    }
    g_object_ref(machine); adw_preferences_page_remove(page, machine); adw_preferences_page_insert(page, machine, 2); g_object_unref(machine);
}

static void bluetooth_panel(W panel) {
    W none = find(panel, "AdwStatusPage", NULL);        /* the first page of its stack */
    if (none) g_object_set(none, "title", T("Bluetooth Not Available"), "description", T("PharOS found no Bluetooth on this computer."), NULL);
}

/* VPN has its own line in the list; what gets past the filters of the provider without one is here */
static void network_panel(W panel) {
    W page = above(find(panel, NULL, "box_vpn"), "AdwPreferencesPage"), group = adw_preferences_group_new(), row = row_like("DPI Bypass", SHIELD);
    ON(row, "activated", open_dpi, NULL);
    adw_preferences_group_add(group, row);
    if (page) adw_preferences_page_add(page, group);
    part(panel, "box_vpn", 0);
}

/* the apps have groups of their own (sound.c) in place of GNOME's window "Volume Levels" */
static void sound_panel(W panel) {
    W alert = find(panel, NULL, "alert_sound_row"), page = above(alert, "AdwPreferencesPage");
    if (!page) return;
    for (W c = gtk_widget_get_first_child(gtk_widget_get_parent(alert)); c; c = gtk_widget_get_next_sibling(c)) if (c != alert) hide(c);
    sound_page(panel, page);
}

/* the color profiles are in Displays */
static void display_panel(W panel) {
    W night = find(panel, NULL, "night_light_row"), row;
    if (!night || !name_of(COLOR)) return;
    row = row_like(name_of(COLOR), COLOR);
    ON(row, "activated", go_to, COLOR);
    adw_preferences_group_add(above(night, "AdwPreferencesGroup"), row);
    tile(night);
}

/* the lock screen has its own line in the list */
static void privacy_panel(W panel) {
    W list = gtk_widget_get_parent(above(find(panel, "CcListRow", NULL), "CcListRow"));
    for (W c = list ? gtk_widget_get_first_child(list) : NULL; c; c = gtk_widget_get_next_sibling(c))
        if (find(c, "GtkImage", NULL) && !strcmp(gtk_image_get_icon_name(find(c, "GtkImage", NULL)) ?: "", "org.gnome.Settings-screen-lock-symbolic")) hide(c);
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
    gtk_widget_set_size_request(scale, 220, -1); gtk_widget_set_valign(scale, 3); calm(scale);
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
static int ours(void) {
    if (!pharos) {
        W schema = g_settings_schema_source_lookup(g_settings_schema_source_get_default(), "org.gnome.shell.extensions.pharos", 1);
        if (!schema) return 0;
        g_settings_schema_unref(schema);
        pharos = g_settings_new("org.gnome.shell.extensions.pharos");
    }
    return 1;
}
/* the brightness by the light is ours (login@pharos/ambient.js): the same line in the same place, with our setting. GNOME goes
 * on showing and hiding its own, which hangs nowhere any more */
static void power_panel(W panel) {
    W theirs = find(panel, NULL, "als_row"), dim = find(panel, NULL, "dim_screen_row"), low = find(panel, NULL, "power_saver_low_battery_row"), group = above(theirs, "AdwPreferencesGroup"), row;
    char *title = NULL, *subtitle = NULL;
    glob_t sensor;
    if (!group || !dim || !low || !ours()) return;
    g_object_ref(theirs); adw_preferences_group_remove(group, theirs);
    if (glob("/sys/bus/iio/devices/*/in_illuminance_*", GLOB_NOSORT, NULL, &sensor)) return;
    globfree(&sensor);
    g_object_get(theirs, "title", &title, "subtitle", &subtitle, NULL);
    row = toggle(title, "auto-brightness");
    g_object_set(row, "subtitle", subtitle, "use-underline", 1, NULL);
    g_free(title); g_free(subtitle);
    adw_preferences_group_add(group, row);
    for (int i = 0; i < 2; i++) {
        W after = i ? low : dim;
        g_object_ref(after); adw_preferences_group_remove(group, after); adw_preferences_group_add(group, after); g_object_unref(after);
    }
}
static void dock_panel(W panel) {
    W page = find(panel, "AdwPreferencesPage", NULL), dock, desk, size;
    if (!page || !ours()) return;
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
        else if (is(widget, "CcUserPage")) user_page(widget);
        else if (is(widget, "CcUsersPage")) users_page(widget);
        else if (is(widget, "CcAboutPage")) about_page(widget);
        else if (is(widget, "CcRegionPage")) RENAME(widget, "Language & Region");
        else if (is(widget, "CcRemoteDesktopPage")) RENAME(widget, "Screen Sharing");
        else if (is(widget, "CcSecureShellPage")) {
            W child = NULL;
            g_object_get(widget, "child", &child, NULL);  /* as above */
            RENAME(widget, "Remote Login");
            RENAME(find(child, NULL, "secure_shell_row"), "Remote Login");
            if (child) g_object_unref(child);
        }
        else if (is(widget, "CcBluetoothPanel")) bluetooth_panel(widget);
        else if (is(widget, "CcDisplayPanel")) display_panel(widget);
        else if (is(widget, "CcPrivacyPanel")) privacy_panel(widget);
        else if (is(widget, "CcBackgroundPanel")) {
            W light = find(widget, NULL, "default_label");
            part(widget, "background_chooser", 0);
            if (light) gtk_label_set_text(light, T("Light"));
        }
        else if (is(widget, "CcSoundPanel")) sound_panel(widget);
        else if (is(widget, "CcNetworkPanel")) network_panel(widget);
        else if (is(widget, "CcMultitaskingPanel")) dock_panel(widget);
        else if (is(widget, "CcPowerPanel")) power_panel(widget);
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
        if (box == panels && shows(row, USERS)) { gtk_widget_set_visible(row, 1); account_line(row); }
    }
    real(box, row);
    if (app != SETTINGS || (box != panels && !named(box, "search_listbox"))) return;
    if (box == panels && shows(row, USERS)) update_line(box);
    if (shows(row, APPEARANCE)) own_line(box, row, WALLPAPER, T("Wallpaper"));
    if (shows(row, NETWORK)) { own_line(box, row, VPN, T("VPN")); own_line(box, row, TOGETHER, "PharOS Connect"); }
    if (shows(row, PRIVACY)) {
        own_line(box, row, LOCK, P("Lock Screen"));
        own_line(box, row, CENSOR, T("Screen Privacy"));
        own_line(box, row, REPLAY, "Replay Buffer");
    }
    if (shows(row, SYSTEM) && box != panels) own_line(box, row, DISK, T("Storage"));
    if (shows(row, NETWORK) && box != panels) own_line(box, row, SHIELD, "DPI Bypass");
}

/* Internet Accounts offers an account at Fedora and one of an enterprise; without its kind in the list there is no line for it. */
int goa_provider_get_all_finish(struct list **all, W result, void **error) {
    static int (*real)(struct list **, W, void **);
    int fine;
    if (!real) real = (int (*)(struct list **, W, void **))dlsym(RTLD_NEXT, "goa_provider_get_all_finish");
    fine = real(all, result, error);
    if (app != SETTINGS || !fine || !all) return fine;
    for (struct list *l = *all, *next; l; l = next) {
        const char *kind = goa_provider_get_provider_type(l->data);
        next = l->next;
        if (strcmp(kind, "fedora") && strcmp(kind, "kerberos")) continue;
        g_object_unref(l->data);
        *all = g_list_delete_link(*all, l);
    }
    return fine;
}

void gtk_list_box_set_filter_func(W box, Filter filter, void *data, Destroy gone) {
    static void (*real)(W, Filter, void *, Destroy);
    if (!real) real = (void (*)(W, Filter, void *, Destroy))dlsym(RTLD_NEXT, "gtk_list_box_set_filter_func");
    if (app == SETTINGS && named(box, "search_listbox")) {
        search.filter = filter; search.data = data;
        real(box, found, NULL, NULL);
        AFTER(box, "row-activated", found_line, NULL);
    } else real(box, filter, data, gone);
}

const char *g_app_info_get_name(W info) {
    static const struct { const char *panel, *name; } NAMES[] = {
        {"system", "General"}, {"multitasking", "Desktop & Dock"}, {"power", "Energy"}, {"wellbeing", "Screen Time"},
        {"online-accounts", "Internet Accounts"}, {"users", "Account"}, {"printers", "Printers & Scanners"},
        {"search", "Spotlight"},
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

/* The Wi-Fi page scans every 15 s. A scan holds up all that goes over Wi-Fi for some seconds, above all the mouse of a
 * linked computer, so once a minute has to do. Who waits for an answer gets it. */
void nm_device_wifi_request_scan_async(W device, W cancel, void (*done)(W, W, void *), void *data) {
    static void (*real)(W, W, void (*)(W, W, void *), void *);
    static long long last;
    const long long now = g_get_monotonic_time();
    if (!real) real = (void (*)(W, W, void (*)(W, W, void *), void *))dlsym(RTLD_NEXT, "nm_device_wifi_request_scan_async");
    if (app == SETTINGS && !done && last && now - last < 59000000) return;
    last = now;
    real(device, cancel, done, data);
}
