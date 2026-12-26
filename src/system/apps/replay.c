/* Settings > Replay Buffer: the clips, and all that the recorder (system/replay) goes by. What it is doing it tells
 * over D-Bus; this page never starts it. */
#include <dirent.h>
#include <fcntl.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>
#include "toolkit.h"

#define FEW 8                   /* clips that are seen at first */
#define MICS 32
typedef struct { char *path, *name; long long size, changed; W cell, picture; int chosen; } Clip;
typedef struct {
    W recorder, state, held, save, flow, none, more, bar, chosen, watch, estimate, size, mics, mic_row[MICS], chosen_apps;
    W hide_without_mic[2], manual[3], folder, own_folder;
    Clip *clip; int n, all, picking;
    char saving[4096];          /* the clip that is being written */
    W progress;
    char mic_name[MICS][256], mic_text[MICS][256], *here; int n_mics;
    Ear *ear;
    unsigned due, due_mics;
    const char *display[17];
} Page;
static W set;

/* ---- the recorder */
static W asked(Page *p, const char *what) { return g_dbus_proxy_get_cached_property(p->recorder, what); }
static const char *length_text(char *text, size_t room, unsigned seconds) {
    if (seconds < 60) snprintf(text, room, T("%d sec"), seconds);
    else if (seconds < 3600) snprintf(text, room, T("%d min"), seconds / 60);
    else snprintf(text, room, T("%d hr"), seconds / 3600);
    return text;
}
static const char *clock_text(char *text, size_t room, unsigned seconds) {
    if (seconds < 3600) snprintf(text, room, "%u:%02u", seconds / 60, seconds % 60);
    else snprintf(text, room, "%u:%02u:%02u", seconds / 3600, seconds / 60 % 60, seconds % 60);
    return text;
}
static long long bytes_held(void) {
    char path[4096];
    long long sum = 0;
    struct stat s;
    snprintf(path, sizeof path, "%s/pharos/replay", g_get_user_cache_dir());
    DIR *d = opendir(path);
    if (!d) return 0;
    for (struct dirent *e; (e = readdir(d));) if (!fstatat(dirfd(d), e->d_name, &s, 0) && S_ISREG(s.st_mode)) sum += s.st_size;
    closedir(d);
    return sum;
}
static void state_shown(W page) {
    Page *p = g_object_get_data(page, "pharos-replay");
    const int on = g_settings_get_boolean(set, "enabled");
    W state = on ? asked(p, "State") : NULL, seconds = state ? asked(p, "Seconds") : NULL, progress = state ? asked(p, "Progress") : NULL;
    const char *is = state ? g_variant_get_string(state, NULL) : "starting";
    const unsigned held = seconds ? g_variant_get_uint32(seconds) : 0;
    char text[200], a[32], b[32], *size;
    g_object_set(p->state, "subtitle", !on ? T("Keeps the last minutes of your screen ready all the time; a shortcut saves them as a clip.")
        : !strcmp(is, "recording") ? T("Recording") : !strcmp(is, "locked") ? T("Waits while the screen is locked") : !strcmp(is, "full") ? T("Not enough free space on the disk")
        : !strcmp(is, "failed") ? T("The screen can’t be recorded at the moment") : T("Starting…"), NULL);
    gtk_widget_set_visible(p->held, on);
    if (on) {
        size = g_format_size(bytes_held());
        snprintf(text, sizeof text, "%s / %s · %s", clock_text(a, sizeof a, held), clock_text(b, sizeof b, g_settings_get_uint(set, "length")), size);
        g_free(size);
        g_object_set(p->held, "subtitle", text, NULL);
    }
    gtk_widget_set_sensitive(p->save, held && !*p->saving);
    if (p->progress && progress) gtk_progress_bar_set_fraction(p->progress, g_variant_get_double(progress));
    if (state) g_variant_unref(state);
    if (seconds) g_variant_unref(seconds);
    if (progress) g_variant_unref(progress);
}
static void save_now(W b, Page *p) { (void)b; g_dbus_proxy_call(p->recorder, "Save", NULL, 0, -1, NULL, NULL, NULL); }

/* ---- the clips */
static const char *clips_folder(void) {
    static char path[4096];
    char *own = g_settings_get_string(set, "folder");
    const char *videos = g_get_user_special_dir(7);
    if (*own) snprintf(path, sizeof path, "%s", own); else snprintf(path, sizeof path, "%s/Replay Buffer", videos ?: g_get_home_dir());
    g_free(own);
    return path;
}
/* how long a film is: moov > mvhd in the file */
static unsigned film_seconds(const char *path) {
    unsigned char h[32];
    const int fd = open(path, O_RDONLY | O_CLOEXEC);
    off_t at = 0;
    double seconds = 0;
    if (fd < 0) return 0;
#define BE(i) ((unsigned)h[i] << 24 | h[i + 1] << 16 | h[i + 2] << 8 | h[i + 3])
    while (pread(fd, h, 16, at) == 16) {
        unsigned long long size = BE(0);
        if (size == 1) size = (unsigned long long)BE(8) << 32 | BE(12);
        if (!memcmp(h + 4, "moov", 4)) { at += 8; continue; }
        if (!memcmp(h + 4, "mvhd", 4)) {
            if (pread(fd, h, 32, at + 8) != 32) break;
            const unsigned scale = h[0] ? BE(20) : BE(12);
            const double length = h[0] ? BE(24) * 4294967296.0 + BE(28) : BE(16);
            if (scale) seconds = length / scale;
            break;
        }
        if (size < 8) break;
        at += size;
    }
#undef BE
    close(fd);
    return (unsigned)lround(seconds);
}
static Clip *clip_of(Page *p, W w) { for (int i = 0; i < p->n; i++) if (p->clip[i].cell == w || gtk_widget_is_ancestor(w, p->clip[i].cell)) return &p->clip[i]; return NULL; }
static void open_with(W w, const char *app, const char *path) {
    W file = g_file_new_for_path(path), context = gdk_display_get_app_launch_context(gtk_widget_get_display(w)), info = app ? g_desktop_app_info_new(app) : NULL;
    if (info) { struct list one = {file, NULL, NULL}; g_app_info_launch(info, &one, context, NULL); g_object_unref(info); }
    else { char *uri = g_file_get_uri(file); g_app_info_launch_default_for_uri(uri, context, NULL); g_free(uri); }
    g_object_unref(context); g_object_unref(file);
}
static void watch(W w, Page *p) { open_with(w, NULL, clip_of(p, w)->path); }
static void edit(W w, Page *p) { open_with(w, "org.pharos.VideoEditor.desktop", clip_of(p, w)->path); }
static void open_folder(W w, Page *p) { (void)p; if (!access(clips_folder(), F_OK)) open_with(w, NULL, clips_folder()); }
static void to_trash(Clip *c) { W file = g_file_new_for_path(c->path); g_file_trash(file, NULL, NULL); g_object_unref(file); }
static int picked(Page *p, long long *size) {
    int n = 0;
    for (int i = 0; i < p->n; i++) if (p->clip[i].chosen) { n++; *size += p->clip[i].size; }
    return n;
}
static void picked_shown(Page *p) {
    long long size = 0;
    const int n = picked(p, &size);
    char text[200], *s = g_format_size(size);
    snprintf(text, sizeof text, T("Selected: %1$d · %2$s"), n, s);
    g_free(s);
    g_object_set(p->bar, "title", text, NULL);
    gtk_widget_set_sensitive(p->chosen, n > 0);
}
static void trash_picked(W dialog, const char *said, Page *p) {
    (void)dialog;
    if (!strcmp(said, "trash")) for (int i = 0; i < p->n; i++) if (p->clip[i].chosen) to_trash(&p->clip[i]);
}
static void ask_trash(W w, Page *p) {
    long long size = 0;
    char text[200];
    snprintf(text, sizeof text, T("Move the selected clips to the Trash? (%d)"), picked(p, &size));
    W d = adw_alert_dialog_new(text, T("You can get them back from the Trash."));
    adw_alert_dialog_add_response(d, "cancel", T("Cancel")); adw_alert_dialog_add_response(d, "trash", T("Move to Trash"));
    adw_alert_dialog_set_response_appearance(d, "trash", 2);
    ON(d, "response", trash_picked, p);
    adw_dialog_present(d, w);
}
static void trash_one(W w, Page *p) { to_trash(clip_of(p, w)); }
static void choose(Page *p, Clip *c, int on) {
    c->chosen = on;
    if (c->cell && on) gtk_widget_add_css_class(c->cell, "chosen"); else if (c->cell) gtk_widget_remove_css_class(c->cell, "chosen");
    picked_shown(p);
}
static void pressed_clip(W flow, W cell, Page *p) {
    Clip *c = clip_of(p, cell);
    (void)flow;
    if (c && p->picking) choose(p, c, !c->chosen); else if (c) watch(cell, p);
}
static void picking(W button, Page *p) {
    p->picking = gtk_toggle_button_get_active(button);
    gtk_widget_set_visible(p->bar, p->picking);
    for (int i = 0; i < p->n; i++) choose(p, &p->clip[i], 0);
}
static void pick_all(W b, Page *p) { (void)b; for (int i = 0; i < p->n; i++) choose(p, &p->clip[i], 1); }

/* the small pictures are those of Files */
static W pictures;
static int picture_there(W picture, const char *uri, long long changed) {
    char *path = gnome_desktop_thumbnail_factory_lookup(pictures, uri, changed);
    if (path) gtk_picture_set_filename(picture, path);
    g_free(path);
    return path != NULL;
}
typedef struct { W picture; char *uri; long long changed; } Drawn;
static void drawn_kept(W factory, W result, void *data) {
    Drawn *d = data;
    if (gnome_desktop_thumbnail_factory_save_thumbnail_finish(factory, result, NULL)) picture_there(d->picture, d->uri, d->changed);
    g_object_unref(d->picture); g_free(d->uri); free(d);
}
static void drawn(W factory, W result, void *data) {
    Drawn *d = data;
    W pixels = gnome_desktop_thumbnail_factory_generate_thumbnail_finish(factory, result, NULL);
    if (!pixels) { g_object_unref(d->picture); g_free(d->uri); free(d); return; }
    gnome_desktop_thumbnail_factory_save_thumbnail_async(factory, pixels, d->uri, d->changed, NULL, drawn_kept, d);
    g_object_unref(pixels);
}
static void draw(Clip *c) {
    W file = g_file_new_for_path(c->path);
    char *uri = g_file_get_uri(file);
    g_object_unref(file);
    if (!pictures) pictures = gnome_desktop_thumbnail_factory_new(1);
    Drawn *d = picture_there(c->picture, uri, c->changed) ? NULL : malloc(sizeof *d);
    if (!d) { g_free(uri); return; }
    d->picture = g_object_ref(c->picture); d->uri = uri; d->changed = c->changed;
    gnome_desktop_thumbnail_factory_generate_thumbnail_async(pictures, uri, strstr(c->path, ".mov") ? "video/quicktime" : "video/mp4", NULL, drawn, d);
}
static void over(W overlay, W w, int across, int down, const char *look) {
    gtk_widget_set_halign(w, across); gtk_widget_set_valign(w, down); gtk_widget_add_css_class(w, look);
    gtk_overlay_add_overlay(overlay, w);
}
static W cell_of(W overlay, const char *title, const char *about) {
    W box = gtk_box_new(1, 2), name = gtk_label_new(title), more = gtk_label_new(about), cell = gtk_flow_box_child_new();
    gtk_widget_set_size_request(overlay, 180, 102); gtk_widget_add_css_class(overlay, "pharos-clip");
    g_object_set(overlay, "overflow", 1, NULL);
    gtk_label_set_ellipsize(name, 2); gtk_label_set_xalign(name, 0); gtk_label_set_xalign(more, 0);
    g_object_set(name, "max-width-chars", 1, "hexpand", 1, NULL); g_object_set(more, "ellipsize", 3, "max-width-chars", 1, NULL);
    gtk_widget_add_css_class(name, "caption-heading"); gtk_widget_add_css_class(more, "caption"); gtk_widget_add_css_class(more, "dim-label");
    gtk_box_append(box, overlay); gtk_box_append(box, name); gtk_box_append(box, more);
    gtk_flow_box_child_set_child(cell, box);
    return cell;
}
static void show_clip(Page *p, Clip *c) {
    W overlay = gtk_overlay_new(), tools = gtk_box_new(0, 4);
    char text[200], day[64] = "", *size = g_format_size(c->size), length[32];
    void *then = g_date_time_new_from_unix_local(c->changed);
    if (then) { char *said = g_date_time_format(then, "%x"); snprintf(day, sizeof day, "%s", said); g_free(said); g_date_time_unref(then); }
    snprintf(text, sizeof text, "%s · %s", day, size);
    g_free(size);
    c->picture = gtk_picture_new();
    gtk_picture_set_content_fit(c->picture, 2);
    gtk_overlay_set_child(overlay, c->picture);
    over(overlay, gtk_label_new(clock_text(length, sizeof length, film_seconds(c->path))), 2, 2, "pharos-clip-length");
    over(overlay, tools, 2, 1, "pharos-clip-tools");
    gtk_box_append(tools, icon_button("edit-cut-symbolic", T("Edit Clip"), edit, p));
    gtk_box_append(tools, icon_button("user-trash-symbolic", T("Move to Trash"), trash_one, p));
    c->cell = cell_of(overlay, c->name, text);
    g_object_set(c->cell, "tooltip-text", c->name, NULL);
    gtk_flow_box_append(p->flow, c->cell);
    draw(c);
}
static int newest(const void *a, const void *b) { const Clip *x = a, *y = b; return x->changed < y->changed ? 1 : x->changed > y->changed ? -1 : strcmp(y->name, x->name); }
static void forget_clips(Page *p) {
    for (int i = 0; i < p->n; i++) { free(p->clip[i].path); free(p->clip[i].name); }
    free(p->clip); p->clip = NULL; p->n = 0;
}
static int clips_shown(void *data) {
    Page *p = data;
    const char *folder = clips_folder();
    char text[200], *saving;
    DIR *d = opendir(folder);
    struct stat s;
    p->due = 0;
    gtk_flow_box_remove_all(p->flow); p->progress = NULL;
    forget_clips(p);
    for (struct dirent *e; d && (e = readdir(d));) {
        const char *end = strrchr(e->d_name, '.');
        if (*e->d_name == '.' || !end || (strcasecmp(end, ".mp4") && strcasecmp(end, ".mov")) || fstatat(dirfd(d), e->d_name, &s, 0) || !S_ISREG(s.st_mode)) continue;
        Clip *grown = realloc(p->clip, (p->n + 1) * sizeof *p->clip);
        if (!grown) break;
        p->clip = grown;
        Clip *c = &grown[p->n++];
        *c = (Clip){.name = strndup(e->d_name, end - e->d_name), .size = s.st_size, .changed = s.st_mtime};
        c->path = malloc(strlen(folder) + strlen(e->d_name) + 2);
        sprintf(c->path, "%s/%s", folder, e->d_name);
    }
    if (d) closedir(d);
    if (p->n) qsort(p->clip, p->n, sizeof *p->clip, newest);
    if (*p->saving) {
        W overlay = gtk_overlay_new();
        saving = strrchr(p->saving, '/') + 1;
        p->progress = gtk_progress_bar_new();
        g_object_set(p->progress, "margin-start", 20, "margin-end", 20, "valign", 3, NULL);
        gtk_overlay_set_child(overlay, p->progress);
        gtk_flow_box_append(p->flow, cell_of(overlay, saving, T("Saving…")));
    }
    for (int i = 0; i < p->n && (p->all || i < FEW); i++) show_clip(p, &p->clip[i]);
    gtk_widget_set_visible(p->flow, p->n || *p->saving); gtk_widget_set_visible(p->none, !p->n && !*p->saving);
    snprintf(text, sizeof text, T("Show All (%d)"), p->n);
    g_object_set(p->more, "title", p->all ? T("Show Less") : text, "visible", p->n > FEW, NULL);
    picked_shown(p);
    return 0;
}
static void clips_soon(Page *p) { if (!p->due) p->due = g_timeout_add(150, clips_shown, p); }
static void show_more(W row, Page *p) { (void)row; p->all = !p->all; clips_soon(p); }
static void folder_changed(W watching, W file, W other, int what, Page *p) { (void)watching; (void)file; (void)other; if (what == 1 || what == 2 || (what >= 8 && what <= 10)) clips_soon(p); }
static void folder_shown(W page) {
    Page *p = g_object_get_data(page, "pharos-replay");
    const char *home = g_get_home_dir(), *folder = clips_folder();
    char text[4200];
    const size_t n = strlen(home);
    if (p->watch) { g_file_monitor_cancel(p->watch); g_object_unref(p->watch); }
    W file = g_file_new_for_path(folder);
    p->watch = g_file_monitor_directory(file, 1 << 3, NULL, NULL);        /* with moves */
    g_object_unref(file);
    if (p->watch) ON(p->watch, "changed", folder_changed, p);
    if (!strncmp(folder, home, n) && folder[n] == '/') snprintf(text, sizeof text, "~%s", folder + n); else snprintf(text, sizeof text, "%s", folder);
    g_object_set(p->folder, "subtitle", text, NULL);
    char *chosen = g_settings_get_string(set, "folder");
    gtk_widget_set_visible(p->own_folder, *chosen); g_free(chosen);
    clips_soon(p);
}
static void folder_picked(W dialog, W result, void *data) {
    W file = gtk_file_dialog_select_folder_finish(dialog, result, NULL);
    (void)data;
    if (!file) return;
    char *path = g_file_get_path(file);
    if (path) g_settings_set_string(set, "folder", path);
    g_free(path); g_object_unref(file);
}
static void pick_folder(W b, Page *p) {
    W dialog = gtk_file_dialog_new();
    (void)p;
    gtk_file_dialog_select_folder(dialog, gtk_widget_get_root(b), NULL, folder_picked, NULL);
    g_object_unref(dialog);
}
static void own_folder(W b, Page *p) { (void)b; (void)p; g_settings_reset(set, "folder"); }

static void said(W recorder, const char *sender, const char *signal, W with, W page) {
    Page *p = g_object_get_data(page, "pharos-replay");
    const char *path = NULL;
    (void)recorder; (void)sender;
    if (!strcmp(signal, "Saving")) { g_variant_get_child(with, 0, "&s", &path); snprintf(p->saving, sizeof p->saving, "%s", path); }
    else *p->saving = 0;
    clips_soon(p); state_shown(page);
}

/* ---- shortcuts */
static W ours;
static void shortcut_shown(W row) {
    char **keys = g_settings_get_strv(ours, g_object_get_data(row, "pharos-key")), *label = NULL;
    unsigned key = 0, mods = 0;
    if (keys && *keys) { gtk_accelerator_parse(*keys, &key, &mods); label = gtk_accelerator_get_label(key, mods); }
    gtk_label_set_text(g_object_get_data(row, "pharos-label"), label ?: T("None"));
    g_free(label); g_strfreev(keys);
}
/* Which shortcut of the system or of PharOS has these keys already? */
static int taken(const char *wanted, const char *own) {
    static const char *const WHERE[] = {"org.gnome.shell.extensions.pharos", "org.gnome.desktop.wm.keybindings", "org.gnome.shell.keybindings", "org.gnome.mutter.keybindings",
        "org.gnome.mutter.wayland.keybindings", "org.gnome.settings-daemon.plugins.media-keys"};
    unsigned key, mods, other, others;
    int hit = 0;
    gtk_accelerator_parse(wanted, &key, &mods);
    for (unsigned i = 0; i < sizeof WHERE / sizeof *WHERE && !hit; i++) {
        W schema = g_settings_schema_source_lookup(g_settings_schema_source_get_default(), WHERE[i], 1), settings;
        if (!schema) continue;
        char **names = g_settings_schema_list_keys(schema);
        settings = g_settings_new(WHERE[i]);
        for (char **name = names; *name && !hit; name++) {
            void *value = g_settings_get_value(settings, *name);
            if (g_variant_is_of_type(value, "as") && (i || strcmp(*name, own))) {
                char **keys = g_settings_get_strv(settings, *name);
                for (char **k = keys; *k; k++) { gtk_accelerator_parse(*k, &other, &others); hit |= other && other == key && others == mods; }
                g_strfreev(keys);
            }
            g_variant_unref(value);
        }
        g_strfreev(names); g_object_unref(settings); g_settings_schema_unref(schema);
    }
    return hit;
}
static int key_pressed(W keys, unsigned key, unsigned code, unsigned mods, W dialog) {
    const char *setting = g_object_get_data(dialog, "pharos-key");
    (void)keys; (void)code;
    mods &= gtk_accelerator_get_default_mod_mask();
    key = gdk_keyval_to_lower(key);
    if (key == 0xff1b && !mods) { adw_dialog_close(dialog); return 1; }
    if (key == 0xff08 && !mods) { g_settings_set_strv(ours, setting, (const char *[]){NULL}); adw_dialog_close(dialog); return 1; }
    if (!gtk_accelerator_valid(key, mods)) return 1;
    if (!(mods & ~1u) && (key < 0xffbe || key > 0xffe0)) { adw_alert_dialog_set_body(dialog, T("Add a modifier key (⌘ ⌥ ⌃ ⇧) or use an F key.")); return 1; }
    char *name = gtk_accelerator_name(key, mods);
    if (taken(name, setting)) adw_alert_dialog_set_body(dialog, T("These keys are in use already. Choose others."));
    else { g_settings_set_strv(ours, setting, (const char *[]){name, NULL}); adw_dialog_close(dialog); }
    g_free(name);
    return 1;
}
static void keys_wanted(W dialog) {
    W native = gtk_widget_get_native(dialog), surface = native ? gtk_native_get_surface(native) : NULL;
    if (surface) gdk_toplevel_inhibit_system_shortcuts(surface, NULL);
}
static void keys_done(W dialog) {
    W native = gtk_widget_get_native(dialog), surface = native ? gtk_native_get_surface(native) : NULL;
    if (surface) gdk_toplevel_restore_system_shortcuts(surface);
}
static void ask_keys(W row, void *title) {
    W dialog = adw_alert_dialog_new(title, T("Press the new keys. Backspace removes the shortcut, Esc cancels.")), keys = gtk_event_controller_key_new();
    adw_alert_dialog_add_response(dialog, "cancel", T("Cancel"));
    g_object_set_data(dialog, "pharos-key", g_object_get_data(row, "pharos-key"));
    gtk_event_controller_set_propagation_phase(keys, 1);
    ON(keys, "key-pressed", key_pressed, dialog);
    gtk_widget_add_controller(dialog, keys);
    ON(dialog, "map", keys_wanted, NULL); ON(dialog, "closed", keys_done, NULL);
    adw_dialog_present(dialog, row);
}
static void shortcut(W g, const char *key, const char *title) {
    W row = line(g, title, "");
    g_object_set_data(row, "pharos-key", (void *)key); g_object_set_data(row, "pharos-label", dim(row));
    g_object_set(row, "activatable", 1, NULL);
    ON(row, "activated", ask_keys, (void *)title);
    when_changed(ours, key, shortcut_shown, row);
}

/* ---- numbers to choose from; "values" ends with -1 */
static void number_picked(W row, void *spec, const int *values) {
    unsigned n = 0;
    (void)spec;
    g_object_get(row, "selected", &n, NULL);
    if (g_settings_get_uint(set, g_object_get_data(row, "pharos-key")) != (unsigned)values[n]) g_settings_set_uint(set, g_object_get_data(row, "pharos-key"), values[n]);
}
static void number_shown(W row) {
    const int *values = g_object_get_data(row, "pharos-values");
    const int now = g_settings_get_uint(set, g_object_get_data(row, "pharos-key"));
    for (unsigned i = 0; values[i] >= 0; i++) if (values[i] == now) g_object_set(row, "selected", i, NULL);
}
static W numbers(W g, const char *key, const char *title, const int *values, const char *const *names) {
    W row = choice(g, title, names, NULL, NULL);
    g_object_set_data(row, "pharos-key", (void *)key); g_object_set_data(row, "pharos-values", (void *)values);
    when_changed(set, key, number_shown, row);
    ON(row, "notify::selected", number_picked, (void *)values);
    return row;
}

/* ---- how much room it takes; the same sums as in replay/media.js */
static void estimate_shown(W page) {
    static const char *const QUALITY[] = {"low", "fair", "high", "highest"};
    static const double BITS[] = {0.035, 0.06, 0.10, 0.17};
    Page *p = g_object_get_data(page, "pharos-replay");
    W screens = gdk_display_get_monitors(gdk_display_get_default()), screen = NULL;
    char *wanted = g_settings_get_string(set, "display"), *quality = g_settings_get_string(set, "quality"), *codec = g_settings_get_string(set, "codec"), text[300], *all, *minute;
    struct { int x, y, w, h; } at = {0, 0, 0, 0};
    const unsigned most = g_settings_get_uint(set, "height"), fps = g_settings_get_uint(set, "fps"), length = g_settings_get_uint(set, "length");
    double by, bits = 0;
    for (unsigned i = 0; i < g_list_model_get_n_items(screens); i++) {
        W s = g_list_model_get_item(screens, i);
        if (!screen || !strcmp(gdk_monitor_get_connector(s) ?: "", wanted)) screen = s;
        g_object_unref(s);      /* the display keeps it */
    }
    if (screen) gdk_monitor_get_geometry(screen, &at);
    const double scale = screen ? gdk_monitor_get_scale(screen) : 1, w = at.w * scale, h = at.h * scale;
    by = most && h > most ? most / h : 1;
    for (int i = 0; i < 4; i++) if (!strcmp(QUALITY[i], quality)) bits = (int)(w * by) * (double)(int)(h * by) * 30 * pow(fps / 30.0, 0.7) * BITS[i] * (strcmp(codec, "hevc") ? 1 : 0.65);
    bits = (bits < 1e6 ? 1e6 : bits > 160e6 ? 160e6 : bits) + 2 * 192000;
    all = g_format_size((unsigned long long)(bits / 8 * length)); minute = g_format_size((unsigned long long)(bits / 8 * 60));
    snprintf(text, sizeof text, T("At most %1$s, %2$s per minute. Much less while little moves on the screen. Each clip takes about as much again."), all, minute);
    g_object_set(p->estimate, "subtitle", text, NULL);
    snprintf(text, sizeof text, "%d × %d", (int)lround(w * by) & ~1, (int)lround(h * by) & ~1);
    g_object_set(p->size, "subtitle", text, NULL);
    g_free(all); g_free(minute); g_free(wanted); g_free(quality); g_free(codec);
}

/* ---- microphones */
static int mics_shown(void *data);
static void mics_soon(Page *p) { if (!p->due_mics) p->due_mics = g_idle_add(mics_shown, p); }
static void mic_up(W b, Page *p) {
    const int at = (int)(long)g_object_get_data(b, "pharos-at");
    const char *order[MICS + 1] = {NULL};
    for (int i = 0; i < p->n_mics; i++) order[i == at ? at - 1 : i == at - 1 ? at : i] = p->mic_name[i];
    g_settings_set_strv(set, "mics", order);
}
static int mics_shown(void *data) {
    Page *p = data;
    char **order = g_settings_get_strv(set, "mics"), names[MICS][256], texts[MICS][256];
    const int on = g_settings_get_boolean(set, "mic");
    int n = 0;
    p->due_mics = 0;
    /* the chosen order, then those that are new */
    for (int turn = 0; turn < 2; turn++) for (char **o = order; turn ? o == order : *o != NULL; o++) for (int i = 0; i < p->n_mics; i++) {
        int has = 0;
        for (int k = 0; k < n; k++) has |= !strcmp(names[k], p->mic_name[i]);
        if (!has && (turn || !strcmp(*o, p->mic_name[i]))) { strcpy(names[n], p->mic_name[i]); strcpy(texts[n++], p->mic_text[i]); }
    }
    g_strfreev(order);
    memcpy(p->mic_name, names, n * sizeof *names); memcpy(p->mic_text, texts, n * sizeof *texts);
    for (int i = 0; i < MICS; i++) if (p->mic_row[i]) { adw_preferences_group_remove(p->mics, p->mic_row[i]); p->mic_row[i] = NULL; }
    for (int i = 0; i < n; i++) {
        char quoted[260];
        snprintf(quoted, sizeof quoted, "\"%s\"", p->mic_name[i]);
        W row = p->mic_row[i] = line(p->mics, p->mic_text[i], p->here && strstr(p->here, quoted) ? T("Connected") : T("Not Connected")), up = icon_button("go-up-symbolic", T("Move Up"), mic_up, p);
        g_object_set_data(up, "pharos-at", (void *)(long)i); gtk_widget_set_sensitive(up, i > 0);
        adw_action_row_add_suffix(row, up);
    }
    gtk_widget_set_visible(p->mics, on && n > 1);
    return 0;
}
static void heard(void *data, const char *key, const char *value) {
    Page *p = data;
    if (!strcmp(key, "here")) { free(p->here); p->here = strdup(value); }
    else if (!strcmp(key, "audio.source")) {
        W node = json_from_string(value, NULL), list = node ? json_node_get_array(node) : NULL;
        p->n_mics = 0;
        for (unsigned i = 0; list && i < json_array_get_length(list) && p->n_mics < MICS; i++) {
            W d = json_array_get_object_element(list, i);
            const char *name = json_object_get_string_member(d, "name");
            snprintf(p->mic_name[p->n_mics], sizeof *p->mic_name, "%s", name);
            snprintf(p->mic_text[p->n_mics++], sizeof *p->mic_text, "%s", json_object_has_member(d, "text") ? json_object_get_string_member(d, "text") : name);
        }
        if (node) json_node_unref(node);
    } else return;
    mics_soon(p);
}
static void parts_shown(W page) {
    Page *p = g_object_get_data(page, "pharos-replay");
    const int mic = g_settings_get_boolean(set, "mic");
    char *noise = g_settings_get_string(set, "noise");
    for (int i = 0; i < 2; i++) gtk_widget_set_visible(p->hide_without_mic[i], mic);
    for (int i = 0; i < 3; i++) gtk_widget_set_visible(p->manual[i], mic && !strcmp(noise, "manual"));
    gtk_widget_set_visible(p->chosen_apps, g_settings_get_boolean(set, "chosen-only"));
    g_free(noise);
    mics_soon(p);
}
static void scope_picked(W row, void *spec, void *data) {
    unsigned n = 0;
    (void)spec; (void)data;
    g_object_get(row, "selected", &n, NULL);
    g_settings_set_boolean(set, "chosen-only", n);
}

/* only where the graphics card can write and read it */
static void hevc_known(W tool, W result, void *data) {
    Page *p = g_object_get_data(data, "pharos-replay");
    static const char *const CODEC[] = {"h264", "hevc", NULL};
    if (g_subprocess_wait_finish(tool, result, NULL) && g_subprocess_get_successful(tool) && p)
        choice_for(set, "codec", above(p->size, "AdwPreferencesGroup"), T("Codec"), CODEC, (const char *[]){"H.264", "HEVC (H.265)", NULL});
    g_object_unref(tool); g_object_unref(data);
}
static void gone(void *data) {
    Page *p = data;
    if (p->due) g_source_remove(p->due);
    if (p->due_mics) g_source_remove(p->due_mics);
    if (p->watch) { g_file_monitor_cancel(p->watch); g_object_unref(p->watch); }
    g_object_unref(p->recorder);
    ear_close(p->ear); forget_clips(p); free(p->here); free(p);
}

W replay_page(void) {
    static const int LENGTH[] = {15, 30, 60, 120, 180, 300, 600, 900, 1800, 3600, 7200, -1}, HEIGHT[] = {0, 2160, 1440, 1080, 720, 480, -1}, FPS[] = {30, 60, 120, -1};
    static const char *const QUALITY[] = {"low", "fair", "high", "highest", NULL}, *const FILES[] = {"mp4", "mov", NULL}, *const NOISE[] = {"off", "auto", "manual", NULL};
    static char lengths[11][32];
    const char *names[17] = {NULL};
    if ((!set && !(set = settings_of(".replay"))) || (!ours && !(ours = settings_of("")))) return NULL;
    Page *p = calloc(1, sizeof *p);
    if (!p) return NULL;
    W page = adw_preferences_page_new(), g, row, box, b;
    p->recorder = g_dbus_proxy_new_for_bus_sync(2, 1 << 2 | 1 << 4, NULL, "org.pharos.Replay", "/org/pharos/Replay", "org.pharos.Replay", NULL, NULL);
    if (!p->recorder) { free(p); return NULL; }
    g_object_set_data_full(page, "pharos-replay", p, gone);

    g = group(page, "", NULL);
    p->state = toggle_for(set, "enabled", g, "Replay Buffer", "");
    p->held = line(g, T("Ready to Save"), "");
    p->save = b = gtk_button_new_with_label(T("Save Clip")); gtk_widget_set_valign(b, 3); ON(b, "clicked", save_now, p); adw_action_row_add_suffix(p->held, b);

    g = group(page, T("Clips"), NULL);
    box = gtk_box_new(0, 4);
    b = gtk_toggle_button_new(); g_object_set(b, "icon-name", "edit-select-all-symbolic", "tooltip-text", T("Select"), NULL); gtk_widget_add_css_class(b, "flat"); ON(b, "toggled", picking, p);
    gtk_box_append(box, b); gtk_box_append(box, icon_button("folder-open-symbolic", T("Open Folder"), open_folder, p));
    adw_preferences_group_set_header_suffix(g, box);
    p->none = line(g, T("Clips you save appear here."), "");
    p->bar = line(g, "", "");
    b = gtk_button_new_with_label(T("Select All")); gtk_widget_set_valign(b, 3); ON(b, "clicked", pick_all, p); adw_action_row_add_suffix(p->bar, b);
    p->chosen = b = gtk_button_new_with_label(T("Move to Trash")); gtk_widget_set_valign(b, 3); gtk_widget_add_css_class(b, "destructive-action"); ON(b, "clicked", ask_trash, p); adw_action_row_add_suffix(p->bar, b);
    gtk_widget_set_visible(p->bar, 0);
    p->flow = gtk_flow_box_new();
    g_object_set(p->flow, "min-children-per-line", 2, "max-children-per-line", 4, "selection-mode", 0, "homogeneous", 1, "row-spacing", 8, "column-spacing", 8, "margin-top", 8, NULL);
    ON(p->flow, "child-activated", pressed_clip, p);
    adw_preferences_group_add(g, p->flow);
    p->more = g_object_new(adw_button_row_get_type(), "visible", 0, NULL); ON(p->more, "activated", show_more, p);
    adw_preferences_group_add(g, p->more);

    g = group(page, T("Keyboard Shortcuts"), NULL);
    shortcut(g, "replay-save", T("Save Clip"));
    shortcut(g, "replay-toggle", T("Turn Replay Buffer on or off"));

    g = group(page, T("Length and Quality"), NULL);
    for (int i = 0; LENGTH[i] >= 0; i++) names[i] = length_text(lengths[i], sizeof *lengths, LENGTH[i]);
    numbers(g, "length", T("Length"), LENGTH, names);
    p->estimate = line(g, T("Space on the disk"), "");
    W screens = gdk_display_get_monitors(gdk_display_get_default());
    const unsigned n = g_list_model_get_n_items(screens);
    if (n > 1) {
        p->display[0] = ""; names[0] = T("Main display");
        unsigned i = 0;
        for (; i < n && i < 15; i++) { W s = g_list_model_get_item(screens, i); p->display[i + 1] = g_intern_string(gdk_monitor_get_connector(s)); names[i + 1] = gdk_monitor_get_description(s) ?: p->display[i + 1]; g_object_unref(s); }
        names[i + 1] = NULL;
        choice_for(set, "display", g, T("Display"), p->display, names);
    }
    p->size = numbers(g, "height", T("Resolution"), HEIGHT, (const char *[]){T("As on the display"), "2160p (4K)", "1440p", "1080p", "720p", "480p", NULL});
    numbers(g, "fps", T("Frame Rate"), FPS, (const char *[]){"30 FPS", "60 FPS", "120 FPS", NULL});
    choice_for(set, "quality", g, T("Quality"), QUALITY, (const char *[]){T("Low"), T("Fair"), T("High"), T("Highest"), NULL});
    choice_for(set, "container", g, T("File Format"), FILES, (const char *[]){"MP4", "MOV", NULL});
    toggle_for(set, "cursor", g, T("Show the mouse pointer"), "");

    g = group(page, T("Apps"), NULL);
    row = choice(g, T("Record"), (const char *[]){T("Whole screen"), T("Selected apps"), NULL}, NULL, NULL);
    g_object_set(row, "selected", (unsigned)g_settings_get_boolean(set, "chosen-only"), NULL); ON(row, "notify::selected", scope_picked, NULL);
    toggle_for(set, "uncensored", g, T("Record without Screen Privacy"), T("Clips then contain everything uncensored, with its sound. Other apps still see the censored screen."));
    toggle_for(set, "hide-signs", g, T("Hide Privacy Indicators"), T("Replay Buffer then doesn’t show the icons for the microphone and the screen in the menu bar. Its own icon stays."));
    p->chosen_apps = g = group(page, "", T("Only the windows and the sound of these apps are recorded."));
    apps_for(set, "apps", g, 0);

    g = group(page, T("Sound"), NULL);
    toggle_for(set, "sound", g, T("System Sound"), "");
    row = level_for(set, "sound-level", g, T("Volume"), -20, 20, 1, "%+.0f dB"); g_settings_bind(set, "sound", row, "visible", 1);
    toggle_for(set, "mic", g, T("Microphone"), T("On a track of its own, so it can be changed later on."));
    p->hide_without_mic[0] = level_for(set, "mic-level", g, T("Microphone Volume"), -20, 20, 1, "%+.0f dB");
    p->hide_without_mic[1] = choice_for(set, "noise", g, T("Noise Suppression"), NOISE, (const char *[]){T("Off"), T("Automatic"), T("Custom"), NULL});
    p->manual[0] = level_for(set, "noise-strength", g, T("Strength"), 0, 100, 5, "%.0f %%");
    p->manual[1] = level_for(set, "noise-gate", g, T("Silence below"), -90, -30, 1, "%.0f dB");
    p->manual[2] = toggle_for(set, "noise-low-cut", g, T("Cut low rumble"), "");
    p->mics = group(page, T("Microphone Priority"), T("A microphone that is connected takes over from those below it."));

    g = group(page, T("Saving"), NULL);
    toggle_for(set, "notice", g, T("Show a notice after saving"), T("With buttons to edit the clip or to shorten it at once."));
    toggle_for(set, "chime", g, T("Play a sound"), "");
    row = adw_spin_row_new_with_range(1, 500, 1); calm(row);
    g_object_set(row, "title", T("Keep free on the disk (GB)"), "subtitle", T("Recording stops when there is less."), NULL);
    g_settings_bind(set, "min-free", row, "value", 0); adw_preferences_group_add(g, row);
    p->folder = line(g, T("Folder"), "");
    adw_action_row_add_suffix(p->folder, p->own_folder = icon_button("edit-undo-symbolic", T("Default"), own_folder, p));
    adw_action_row_add_suffix(p->folder, icon_button("folder-open-symbolic", T("Choose…"), pick_folder, p));

    p->ear = ear_open(heard, p);
    g_signal_connect_object(p->recorder, "g-properties-changed", (void (*)(void))state_shown, page, 2);
    g_signal_connect_object(p->recorder, "notify::g-name-owner", (void (*)(void))state_shown, page, 2);
    g_signal_connect_object(p->recorder, "g-signal", (void (*)(void))said, page, 0);
    when_changed(set, "enabled", state_shown, page);
    when_changed(set, "folder", folder_shown, page);
    when_changed(set, "", parts_shown, page); when_changed(set, "", estimate_shown, page);
    W tool = g_subprocess_new(1 << 3 | 1 << 5, NULL, "sh", "-c", "for e in vah265lpenc vah265enc; do gst-inspect-1.0 --exists $e && gst-inspect-1.0 --exists vah265dec && exit; done; exit 1", NULL);
    if (tool) g_subprocess_wait_async(tool, NULL, hevc_known, g_object_ref(page));
    return page;
}
