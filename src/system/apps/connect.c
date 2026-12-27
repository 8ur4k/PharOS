/* Settings > PharOS Connect. The work is done by the service in system/connect: it tells all it knows as lines with a dot
 * at the end, and again whenever something has changed; this page shows them and answers with the same words as the
 * desktop. Nobody is connected while the page is closed. */
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>
#include "toolkit.h"

#define WIDE 576                /* the table on which the computers stand */
#define HIGH 250
enum { LEFT, RIGHT, TOP, BOTTOM };
static const char *const SIDE[] = {"left", "right", "top", "bottom"};

/* x and y: where it stands, seen from the corner of this computer */
typedef struct { char id[65], name[72]; int online, linked, side, offset, w, h; W box; double x, y; } Computer;
/* lines that come and go; "text" is what they were made of */
typedef struct { W group, row[40]; int n; char text[8192]; } Lines;
typedef struct {
    int fd, loading, w, h, n, held;
    unsigned hearing, again;
    char *in, name[72];
    size_t size;
    W on, notice, table, table_group, real_group, share, sound, mine, clip, awake, real, follow, speaker, microphone, camera, nudge[2];
    Lines known, near_, blocked;
    Computer computer[16];
    char last[65];              /* the one that was moved last; the buttons beside the title move it on */
    double scale, left, top, from_x, from_y;    /* on the table: how large a point is, and where the corner of this computer lies */
} Page;

static void say(Page *p, const char *text) { if (p->fd >= 0) send(p->fd, text, strlen(text), MSG_NOSIGNAL | MSG_DONTWAIT); }

/* ---- the pieces of the page */
static void turned(W row, void *spec, Page *p) {
    char text[32];
    int on;
    (void)spec;
    g_object_get(row, "active", &on, NULL);
    snprintf(text, sizeof text, "set %s %d\n", (const char *)g_object_get_data(row, "pharos-key"), on);
    if (!p->loading) say(p, text);
}
static W toggle(Page *p, W g, const char *key, const char *title, const char *about) {
    W row = g_object_new(adw_switch_row_get_type(), "title", title, "subtitle", about, "use-markup", 0, NULL);
    g_object_set_data(row, "pharos-key", (void *)key);
    ON(row, "notify::active", turned, p);
    adw_preferences_group_add(g, row);
    return row;
}
static void pressed(W b, Page *p) { say(p, g_object_get_data(b, "pharos-says")); }
static void says(Page *p, W b, const char *verb, const char *id, const char *more) {
    char text[128];
    snprintf(text, sizeof text, "%s %s%s\n", verb, id, more);
    g_object_set_data_full(b, "pharos-says", strdup(text), free);
    ON(b, "clicked", pressed, p);
}
static void button(Page *p, W row, const char *label, const char *verb, const char *id, const char *more) {
    W b = gtk_button_new_with_label(label);
    gtk_widget_set_valign(b, 3);
    if (!strcmp(more, " yes") || !strcmp(verb, "ask")) gtk_widget_add_css_class(b, "suggested-action");
    says(p, b, verb, id, more);
    adw_action_row_add_suffix(row, b);
}
static void sign(Page *p, W row, const char *icon, const char *name, const char *verb, const char *id) {
    W b = gtk_button_new_from_icon_name(icon);
    g_object_set(b, "tooltip-text", name, NULL);
    gtk_widget_set_valign(b, 3); gtk_widget_add_css_class(b, "flat");
    says(p, b, verb, id, "");
    adw_action_row_add_suffix(row, b);
}
static W add(Lines *l, const char *title, const char *about) {
    if (l->n == (int)(sizeof l->row / sizeof *l->row)) return NULL;
    W row = l->row[l->n++] = line(l->group, title, about);
    adw_action_row_add_prefix(row, gtk_image_new_from_icon_name("computer-symbolic"));
    return row;
}
/* the lines of the service that begin with one of these words, if they are not the ones that are shown already */
static int fresh(Lines *l, const char *all, const char *const *verbs) {
    char text[sizeof l->text];
    size_t n = 0;
    *text = 0;
    for (const char *at = all; *at; at += strcspn(at, "\n") + 1)
        for (const char *const *v = verbs; *v; v++)
            if (!strncmp(at, *v, strlen(*v)) && at[strlen(*v)] == ' ' && n + strcspn(at, "\n") + 2 < sizeof text) n += snprintf(text + n, sizeof text - n, "%.*s\n", (int)strcspn(at, "\n"), at);
    if (!strcmp(text, l->text)) return 0;
    strcpy(l->text, text);
    while (l->n) adw_preferences_group_remove(l->group, l->row[--l->n]);
    return 1;
}

/* ---- the table: every computer can be moved around this one */
static void beside(const Page *p, Computer *c) {
    c->x = c->side == LEFT ? -c->w : c->side == RIGHT ? p->w : c->offset;
    c->y = c->side == TOP ? -c->h : c->side == BOTTOM ? p->h : c->offset;
}
static double max(double a, double b) { return a > b ? a : b; }
static double min(double a, double b) { return a < b ? a : b; }
static void put(const Page *p, W box, double x, double y) { gtk_fixed_move(p->table, box, p->left + x * p->scale, p->top + y * p->scale); }
static W box_of(Page *p, const char *name) {
    W box = gtk_box_new(1, 2), icon = gtk_image_new_from_icon_name("computer-symbolic"), label = gtk_label_new(name);
    gtk_label_set_ellipsize(label, 3); g_object_set(label, "margin-start", 6, "margin-end", 6, NULL);
    gtk_widget_set_vexpand(icon, 1); gtk_widget_set_valign(icon, 2);
    gtk_widget_set_vexpand(label, 1); gtk_widget_set_valign(label, 1);
    g_object_set(box, "tooltip-text", name, "overflow", 1, NULL);
    gtk_widget_add_css_class(box, "pharos-computer");
    gtk_box_append(box, icon); gtk_box_append(box, label);
    gtk_fixed_put(p->table, box, 0, 0);
    return box;
}
/* everything is seen, and there is room to move a computer to another side */
static void lay(Page *p) {
    double x0 = 0, y0 = 0, x1 = p->w, y1 = p->h, wide = 0, high = 0;
    for (int i = 0; i < p->n; i++) {
        const Computer *c = &p->computer[i];
        x0 = min(x0, c->x); y0 = min(y0, c->y); x1 = max(x1, c->x + c->w); y1 = max(y1, c->y + c->h);
        wide = max(wide, c->w); high = max(high, c->h);
    }
    p->scale = min(WIDE / max(x1 - x0, p->w + 2 * wide), HIGH / max(y1 - y0, p->h + 2 * high)) * 0.94;
    p->left = (WIDE - (x1 + x0) * p->scale) / 2; p->top = (HIGH - (y1 + y0) * p->scale) / 2;
    gtk_widget_set_size_request(p->mine, (int)(p->w * p->scale), (int)(p->h * p->scale)); put(p, p->mine, 0, 0);
    for (int i = 0; i < p->n; i++) {
        Computer *c = &p->computer[i];
        gtk_widget_set_size_request(c->box, (int)(c->w * p->scale), (int)(c->h * p->scale)); put(p, c->box, c->x, c->y);
    }
}
static void taken(W drag, double x, double y, Page *p) {
    (void)drag;
    x = (x - p->left) / p->scale; y = (y - p->top) / p->scale;
    for (p->held = p->n - 1; p->held >= 0; p->held--) {
        const Computer *c = &p->computer[p->held];
        if (x >= c->x && x < c->x + c->w && y >= c->y && y < c->y + c->h) { p->from_x = c->x; p->from_y = c->y; gtk_widget_add_css_class(c->box, "held"); return; }
    }
}
/* "mark": the service shows on both screens where they would meet; "place": it stands there */
static void tell(Page *p, const char *verb, const Computer *c) {
    char text[128];
    snprintf(text, sizeof text, "%s %s %s %d\n", verb, c->id, SIDE[c->side], c->offset);
    say(p, text);
}
/* the buttons point along the edge at which the last one stands; the way is the same in every language */
static void aim(Page *p) {
    int upright = 1;
    for (int i = 0; i < p->n; i++) if (!i || !strcmp(p->computer[i].id, p->last)) upright = p->computer[i].side < TOP;
    for (int i = 0; i < 2; i++) {
        W image = gtk_image_new_from_icon_name(((const char *[]){"go-previous-symbolic", "go-next-symbolic", "go-up-symbolic", "go-down-symbolic"})[upright * 2 + i]);
        gtk_widget_set_direction(image, 1);
        gtk_button_set_child(p->nudge[i], image);
    }
}
/* It goes to the edge it is nearest to. At least a quarter of the smaller edge touches, and nobody stands on another one. */
static void settle(Page *p, Computer *c) {
    const double away[] = {c->x + c->w, p->w - c->x, c->y + c->h, p->h - c->y};        /* how far it reaches over each edge */
    int side = LEFT;
    for (int i = 1; i < 4; i++) if (away[i] < away[side]) side = i;
    const int upright = side < TOP;
    const double ours = upright ? p->h : p->w, its = upright ? c->h : c->w, touch = min(ours, its) / 4;
    double at = upright ? c->y : c->x;
    for (int i = 0; i < p->n; i++) {
        const Computer *o = &p->computer[i];
        const double length = upright ? o->h : o->w;
        if (o == c || o->side != side || at + its <= o->offset || at >= o->offset + length) continue;
        at = at + its / 2 < o->offset + length / 2 ? o->offset - its : o->offset + length;
    }
    c->side = side; c->offset = (int)max(touch - its, min(ours - touch, at));
    beside(p, c);
}
/* what is held already stands where it would stay */
static void moved(W drag, double x, double y, Page *p) {
    (void)drag;
    if (p->held < 0) return;
    Computer *c = &p->computer[p->held];
    const int side = c->side, offset = c->offset;
    c->x = p->from_x + x / p->scale; c->y = p->from_y + y / p->scale;
    settle(p, c);
    if (c->side == side && c->offset == offset) return;     /* GTK also tells that the box has moved under the pointer */
    put(p, c->box, c->x, c->y);
    tell(p, "mark", c);
}
static void let_go(W drag, double x, double y, Page *p) {
    (void)drag; (void)x; (void)y;
    if (p->held < 0) return;
    Computer *c = &p->computer[p->held];
    gtk_widget_remove_css_class(c->box, "held");
    p->held = -1; strcpy(p->last, c->id);
    lay(p); aim(p);
    tell(p, "place", c);
}
/* less than a millimetre */
static void nudged(W b, Page *p) {
    Computer *c = p->computer;
    for (int i = 0; i < p->n; i++) if (!strcmp(p->computer[i].id, p->last)) c = &p->computer[i];
    const int upright = c->side < TOP, step = max(1, (upright ? p->h : p->w) / (upright ? 500 : 800));
    *(upright ? &c->y : &c->x) += b == p->nudge[0] ? -step : step;
    settle(p, c); lay(p);
    tell(p, "place", c); tell(p, "mark", c);
}

/* ---- what the service says */
static void show(Page *p, char *all) {
    static const char *const KNOWN[] = {"peer", NULL}, *const NEAR[] = {"asks", "waits", "near", NULL}, *const BLOCKED[] = {"blocked", NULL};
    int on = 0, clip = 0, awake = 0, real = 0, follow = 0, speaker = 0, microphone = 0, camera = 0, at;
    char id[65], code[8], verb[12];
    for (char *l = all; *l; l += strcspn(l, "\n") + 1) {
        sscanf(l, "on %d", &on); sscanf(l, "clip %d", &clip); sscanf(l, "awake %d", &awake); sscanf(l, "real %d", &real);
        sscanf(l, "follow %d", &follow); sscanf(l, "speaker %d", &speaker); sscanf(l, "microphone %d", &microphone); sscanf(l, "camera %d", &camera);
        sscanf(l, "screen %d %d", &p->w, &p->h); sscanf(l, "me %*s %71[^\n]", p->name);
    }
    p->loading = 1;
    gtk_widget_set_visible(p->notice, 0);
    g_object_set(p->on, "active", on, "sensitive", 1, NULL); g_object_set(p->clip, "active", clip, NULL); g_object_set(p->awake, "active", awake, NULL); g_object_set(p->real, "active", real, NULL);
    g_object_set(p->follow, "active", follow, NULL); g_object_set(p->speaker, "active", speaker, NULL); g_object_set(p->microphone, "active", microphone, NULL); g_object_set(p->camera, "active", camera, NULL);
    p->loading = 0;
    if (fresh(&p->known, all, KNOWN)) {
        if (p->mine) gtk_fixed_remove(p->table, p->mine);
        while (p->n) gtk_fixed_remove(p->table, p->computer[--p->n].box);
        p->held = -1;
        p->mine = box_of(p, p->name); gtk_widget_add_css_class(p->mine, "mine");
        for (const char *l = p->known.text; *l && p->n < (int)(sizeof p->computer / sizeof *p->computer); l += strcspn(l, "\n") + 1) {
            Computer *c = &p->computer[p->n];
            char side[8];
            if (sscanf(l, "peer %64s %*s %d %d %7s %d %d %d %71[^\n]", c->id, &c->online, &c->linked, side, &c->offset, &c->w, &c->h, c->name) != 8) continue;
            for (c->side = 0; c->side < 3 && strcmp(SIDE[c->side], side); c->side++) ;
            beside(p, c);
            c->box = box_of(p, c->name); p->n++;
            if (!c->online) gtk_widget_add_css_class(c->box, "away");
            W row = add(&p->known, c->name, c->linked ? T("Connected") : c->online ? T("Push the pointer against an edge of the screen to connect.") : T("Not reachable"));
            if (c->online) button(p, row, c->linked ? T("Disconnect") : T("Connect"), c->linked ? "unlink" : "link", c->id, "");
            sign(p, row, "action-unavailable-symbolic", T("Block"), "block", c->id);
            sign(p, row, "list-remove-symbolic", T("Forget This Computer"), "forget", c->id);
        }
        lay(p); aim(p);
    }
    if (fresh(&p->near_, all, NEAR)) for (const char *l = p->near_.text; *l; l += strcspn(l, "\n") + 1) {
        char name[72], about[128];
        if (sscanf(l, "%11s %64s %n", verb, id, &at) != 2) continue;
        if (*verb == 'n') {     /* the one that asks or is asked has a line further down */
            if (sscanf(l + at, "%*s %71[^\n]", name) == 1 && !strstr(l + at, id)) button(p, add(&p->near_, name, ""), T("Connect"), "ask", id, "");
        } else if (sscanf(l + at, "%7s %*s %71[^\n]", code, name) == 2) {
            char parted[9];     /* a no-break space also keeps the halves in order from right to left */
            snprintf(parted, sizeof parted, "%.3s\u00a0%s", code, code + 3);
            snprintf(about, sizeof about, T("It shows the same code: %s"), parted);
            W row = add(&p->near_, name, about);
            if (*verb == 'w') button(p, row, T("Cancel"), "answer", id, " no");
            else {
                button(p, row, T("Block"), "answer", id, " block"); button(p, row, T("Decline"), "answer", id, " no"); button(p, row, T("Accept"), "answer", id, " yes");
            }
            g_object_set(p->near_.group, "description", "", NULL);
        }
    }
    if (fresh(&p->blocked, all, BLOCKED)) for (const char *l = p->blocked.text; *l; l += strcspn(l, "\n") + 1) {
        char name[72];
        if (sscanf(l, "blocked %64s %*s %71[^\n]", id, name) == 2) button(p, add(&p->blocked, name, ""), T("Unblock"), "unblock", id, "");
    }
    gtk_widget_set_visible(p->table_group, on && p->n); gtk_widget_set_visible(p->real_group, on && p->n); gtk_widget_set_visible(p->known.group, on && p->n);
    gtk_widget_set_visible(p->near_.group, on); gtk_widget_set_visible(p->share, on); gtk_widget_set_visible(p->sound, on); gtk_widget_set_visible(p->blocked.group, on && p->blocked.n);
}
static void heard(Page *p, const char *said) {
    char text[160];
    if (!strncmp(said, "refused ", 8)) snprintf(text, sizeof text, T("%s declined the request."), said + 8);
    else if (!strcmp(said, "unreachable")) snprintf(text, sizeof text, "%s", T("The computer does not answer."));
    else return;
    g_object_set(p->near_.group, "description", text, NULL);
}

/* ---- the connection */
static void show_notice(Page *p, const char *title) {
    g_object_set(p->notice, "title", title, NULL); gtk_widget_set_visible(p->notice, 1);
    g_object_set(p->on, "sensitive", 0, NULL);
}
static int hear(int fd, int what, void *data);
static int reach(void *data) {
    Page *p = data;
    struct sockaddr_un to = {.sun_family = AF_UNIX, .sun_path = "/run/pharos-connect.sock"};
    p->again = 0;
    p->fd = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
    if (!connect(p->fd, (struct sockaddr *)&to, sizeof to)) { p->hearing = g_unix_fd_add(p->fd, 1 | 16, hear, p); say(p, "listen\nfind\n"); return 0; }
    const int why = errno;
    close(p->fd); p->fd = -1;
    if (why == EACCES) show_notice(p, T("Only an administrator can change this"));
    else { show_notice(p, T("The service does not answer")); p->again = g_timeout_add(1000, reach, p); }
    return 0;
}
/* What is no answer to "listen" (the mouse, the files) belongs to the desktop. */
static int hear(int fd, int what, void *data) {
    Page *p = data;
    char part[8192], *end, *all;
    const ssize_t n = recv(fd, part, sizeof part, MSG_DONTWAIT);
    (void)what;
    if (n < 0 && (errno == EAGAIN || errno == EINTR)) return 1;
    if (n <= 0) {               /* it was restarted, by an update for example */
        close(fd); p->fd = -1; p->size = 0; p->hearing = 0;
        p->again = g_timeout_add(1000, reach, p);
        return 0;
    }
    char *in = realloc(p->in, p->size + n + 1);
    if (!in) return 1;
    p->in = in; memcpy(in + p->size, part, n); p->size += n; in[p->size] = 0;
    for (char *l = all = in; (end = strchr(l, '\n')); l = end + 1) {
        if (!strncmp(l, "on ", 3)) all = l;
        if (end == l + 1 && *l == '.') { *l = 0; show(p, all); all = end + 1; }
        else if (!strncmp(l, "refused ", 8) || !strncmp(l, "unreachable", 11)) { *end = 0; heard(p, l); *end = '\n'; }
    }
    p->size -= all - in; memmove(in, all, p->size + 1);
    return 1;
}
static void gone(void *data) {
    Page *p = data;
    if (p->hearing) g_source_remove(p->hearing);
    if (p->again) g_source_remove(p->again);
    if (p->fd >= 0) close(p->fd);
    free(p->in); free(p);
}
static void look(W b, Page *p) { (void)b; g_object_set(p->near_.group, "description", "", NULL); say(p, "find\n"); }

W connect_page(void) {
    Page *p = calloc(1, sizeof *p);
    if (!p) return NULL;
    W page = adw_preferences_page_new(), g, drag, nudge = gtk_box_new(0, 0);
    p->fd = p->held = -1; p->w = 1920; p->h = 1080; p->loading = 1;
    *p->known.text = 1;         /* so that this computer is drawn the first time */

    g = group(page, "", NULL);
    p->on = toggle(p, g, "on", "PharOS Connect", T("One mouse, one keyboard and one clipboard for the computers beside this one. They need PharOS or Lighthouse and the same network."));
    p->notice = line(g, "", "");

    p->table_group = group(page, T("Arrangement"), T("Drag a computer to where it really stands. Both screens then show the lines 1 to 3: where they go on straight from one screen to the other, the pointer does too."));
    p->table = gtk_fixed_new(); gtk_widget_set_size_request(p->table, WIDE, HIGH);
    gtk_widget_set_halign(p->table, 3); gtk_widget_add_css_class(p->table, "pharos-table");
    drag = gtk_gesture_drag_new(); gtk_widget_add_controller(p->table, drag);
    ON(drag, "drag-begin", taken, p); ON(drag, "drag-update", moved, p); ON(drag, "drag-end", let_go, p);
    adw_preferences_group_add(p->table_group, p->table);
    gtk_widget_set_direction(nudge, 1);
    for (int i = 0; i < 2; i++) {
        p->nudge[i] = gtk_button_new(); gtk_widget_set_valign(p->nudge[i], 3); gtk_widget_add_css_class(p->nudge[i], "flat");
        g_object_set(p->nudge[i], "tooltip-text", T("Move a Little"), NULL);
        ON(p->nudge[i], "clicked", nudged, p); gtk_box_append(nudge, p->nudge[i]);
    }
    adw_preferences_group_set_header_suffix(p->table_group, nudge);
    p->real_group = group(page, "", NULL);
    p->real = toggle(p, p->real_group, "real", T("Real Screen Size"), T("The screens stand beside each other as large as they really are. When off, only their pixels count. This applies to both computers."));

    p->known.group = group(page, T("My Computers"), NULL);
    p->near_.group = group(page, T("Computers Nearby"), NULL);
    adw_preferences_group_set_header_suffix(p->near_.group, icon_button("view-refresh-symbolic", T("Search Again"), look, p));
    p->share = group(page, "", NULL);
    p->clip = toggle(p, p->share, "clip", T("Share Clipboard"), T("What is copied on one computer can be pasted on the other: text, pictures and files."));
    p->awake = toggle(p, p->share, "awake", T("Stay awake while connected"), T("On mains power this computer does not sleep while one of my computers is on; only the screen turns off."));
    p->sound = group(page, T("Sound"), T("While they are connected, the speakers and microphones of the other computers appear in the sound settings of this one."));
    p->follow = toggle(p, p->sound, "follow", T("Main Computer’s Sound"), T("When another computer connects to this one, sound plays on its speakers and apps hear its microphone. Another device can be chosen at any time."));
    p->speaker = toggle(p, p->sound, "speaker", T("Share Speakers"), T("The other computers can play their sound on this one."));
    p->microphone = toggle(p, p->sound, "microphone", T("Share Microphone"), T("Apps on the other computers can use the microphone of this one, except while it is locked."));
    p->camera = toggle(p, p->share, "camera", T("Share Camera"), T("Apps on the other computers can use the camera of this one, except while it is locked."));
    p->blocked.group = group(page, T("Blocked Computers"), T("They can no longer send requests."));

    gtk_widget_set_visible(p->notice, 0); gtk_widget_set_visible(p->table_group, 0); gtk_widget_set_visible(p->real_group, 0); gtk_widget_set_visible(p->known.group, 0);
    gtk_widget_set_visible(p->near_.group, 0); gtk_widget_set_visible(p->share, 0); gtk_widget_set_visible(p->sound, 0); gtk_widget_set_visible(p->blocked.group, 0);
    g_object_set_data_full(page, "pharos-connect", p, gone);
    reach(p);
    return page;
}
