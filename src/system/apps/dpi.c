/* Settings > Network > DPI Bypass. The work is done by the service in system/dpi: it tells all its settings and what
 * it is doing as lines "key value" with an empty line at the end, and again whenever something has changed; this
 * page shows them and says "set key value". Nobody is connected while the page is closed. */
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <time.h>
#include <unistd.h>
#include "toolkit.h"

typedef unsigned long long Count;
enum { SPLIT, RECORD, DISORDER, FAKE, HTTP, HOSTCASE, ENABLED, BOOT, FALLBACK, EVERY, AUTOTTL, TTL, BADSEQ, QUIC, STRONGALL, DNS, PROVIDER, SELECTED, NUMBERS };
static const char *const KEY[NUMBERS] = {"split", "record", "disorder", "fake", "http", "hostcase", "enabled", "boot", "fallback", "every",
    "autottl", "ttl", "badseq", "quic", "strongall", "dns", "provider", "selected"};
/* what the levels set, in the order above; the fourth level is any other mixture */
static const int LEVEL[3][6] = {{1, 1, 0, 0, 1, 0}, {1, 1, 1, 0, 1, 1}, {1, 1, 1, 1, 1, 1}};
static const char *const SITE[] = {"discord.com", "www.roblox.com", "gateway.discord.gg", "cdn.discordapp.com"};

/* lines that come and go; "text" is what they were made of */
typedef struct { W group, row[128]; int n; char text[8192]; } Lines;
typedef struct {
    int fd, hearing, again, loading, on, level_now, set[NUMBERS], testing;
    char *in, host[256], tested[320];
    size_t n;
    W start, notice, retry, check, verify, relayed, treated, moved, row[NUMBERS], level, fake_host, lookups, test, result;
    W only_on[12];              /* groups that mean nothing while it is off */
    int n_only_on;
    Lines apps, sites, recent, by_app;
} Page;

static void say(Page *p, const char *text) {
    if (p->fd >= 0) send(p->fd, text, strlen(text), MSG_NOSIGNAL | MSG_DONTWAIT);
}
static void say_set(Page *p, const char *verb, const char *key, const char *value) {
    char line[600];
    snprintf(line, sizeof line, "%s %s %s\n", verb, key, value);
    say(p, line);
}
static void say_number(Page *p, int key, int value) {
    char text[16];
    snprintf(text, sizeof text, "%d", value);
    say_set(p, "set", KEY[key], text);
}

/* ---- the pieces of the page */
static W group(W page, const char *title, const char *about) {
    W g = adw_preferences_group_new();
    g_object_set(g, "title", title, "description", about, NULL);
    adw_preferences_page_add(page, g);
    return g;
}
static W only_on(Page *p, W g) { return p->only_on[p->n_only_on++] = g; }
static W line(W g, const char *title, const char *about) {
    W row = g_object_new(adw_action_row_get_type(), "title", title, "subtitle", about, "use-markup", 0, NULL);
    adw_preferences_group_add(g, row);
    return row;
}
static W dim(W row) {
    W label = gtk_label_new("");
    gtk_widget_add_css_class(label, "dim-label"); gtk_widget_add_css_class(label, "numeric");
    adw_action_row_add_suffix(row, label);
    return label;
}
static W button(W row, const char *text, void (*f)(W, Page *), Page *p) {
    W b = gtk_button_new_with_label(text);
    gtk_widget_set_valign(b, 3);
    ON(b, "clicked", f, p);
    adw_action_row_add_suffix(row, b);
    return b;
}
static void turned(W row, void *spec, Page *p) {
    int on, key = (int)(long)g_object_get_data(row, "pharos-key");
    (void)spec;
    g_object_get(row, "active", &on, NULL);
    if (!p->loading) say_number(p, key, on);
}
static W toggle(Page *p, W g, int key, const char *title, const char *about) {
    W row = p->row[key] = g_object_new(adw_switch_row_get_type(), "title", title, "subtitle", about, "use-markup", 0, NULL);
    g_object_set_data(row, "pharos-key", (void *)(long)key);
    ON(row, "notify::active", turned, p);
    adw_preferences_group_add(g, row);
    return row;
}
static W choice(Page *p, W g, const char *title, const char *const *names, void (*f)(W, void *, Page *)) {
    W names_ = gtk_string_list_new(names), row = g_object_new(adw_combo_row_get_type(), "title", title, "model", names_, NULL);
    g_object_unref(names_);
    ON(row, "notify::selected", f, p);
    adw_preferences_group_add(g, row);
    return row;
}
static W entry(W g, const char *title, void (*f)(W, Page *), Page *p) {
    W row = g_object_new(adw_entry_row_get_type(), "title", title, "show-apply-button", 1, NULL);
    ON(row, "apply", f, p);
    adw_preferences_group_add(g, row);
    return row;
}

/* ---- lines that come and go */
static int same(Lines *l, const char *text) {
    if (!strcmp(l->text, text)) return 1;
    snprintf(l->text, sizeof l->text, "%s", text);
    while (l->n) adw_preferences_group_remove(l->group, l->row[--l->n]);
    return 0;
}
static W add(Lines *l, const char *title, const char *about) {
    return l->n < (int)(sizeof l->row / sizeof *l->row) ? l->row[l->n++] = line(l->group, title, about) : NULL;
}
static void removed(W b, Page *p) { say_set(p, "remove", g_object_get_data(b, "pharos-key"), g_object_get_data(b, "pharos-value")); }
static void removable(Page *p, W row, const char *key, const char *value) {
    W b = gtk_button_new_from_icon_name("list-remove-symbolic");
    g_object_set(b, "tooltip-text", T("Remove"), NULL);
    gtk_widget_set_valign(b, 3); gtk_widget_add_css_class(b, "flat");
    g_object_set_data(b, "pharos-key", (void *)key);
    g_object_set_data_full(b, "pharos-value", strdup(value), free);
    ON(b, "clicked", removed, p);
    adw_action_row_add_suffix(row, b);
}
/* an app is known by the name of its desktop file */
static W app_of(const char *id) {
    char file[260];
    snprintf(file, sizeof file, "%s.desktop", id);
    return g_desktop_app_info_new(file);
}
static W app_line(Lines *l, const char *id, const char *title) {
    W app = app_of(id), icon = app ? g_app_info_get_icon(app) : NULL, image = icon ? gtk_image_new_from_gicon(icon) : gtk_image_new_from_icon_name("application-x-executable-symbolic");
    const char *name = app ? g_app_info_get_display_name(app) : !strcmp(id, "pharos-dpi") ? "PharOS" : id;
    W row = add(l, title ? title : name, title ? name : "");
    if (row) { gtk_image_set_pixel_size(image, 24); adw_action_row_add_prefix(row, image); }
    if (app) g_object_unref(app);
    return row;
}

/* ---- "Add App…" */
static void app_picked(W row, Page *p) {
    say_set(p, "set", p->set[SELECTED] ? "included" : "excluded", g_object_get_data(row, "pharos-value"));
    adw_navigation_view_pop(above(row, "AdwNavigationView"));
}
static int listed(Page *p, const char *id) {
    char line_[300];
    snprintf(line_, sizeof line_, "%s\n", id);
    return strstr(p->apps.text, line_) != NULL;
}
static int offer(Page *p, W g, W app) {
    const char *file = g_app_info_get_id(app), *end = file ? strstr(file, ".desktop") : NULL;
    W icon = g_app_info_get_icon(app), row, image;
    char id[256];
    if (!end) return 0;
    snprintf(id, sizeof id, "%.*s", (int)(end - file), file);
    if (listed(p, id)) return 0;
    row = line(g, g_app_info_get_display_name(app), "");
    image = icon ? gtk_image_new_from_gicon(icon) : gtk_image_new_from_icon_name("application-x-executable-symbolic");
    gtk_image_set_pixel_size(image, 24); adw_action_row_add_prefix(row, image);
    g_object_set(row, "activatable", 1, NULL);
    g_object_set_data_full(row, "pharos-value", strdup(id), free);
    ON(row, "activated", app_picked, p);
    return 1;
}
static int by_name(W a, W b) { return g_utf8_collate(g_app_info_get_display_name(a), g_app_info_get_display_name(b)); }
static void push(W from, W page, const char *title) {
    W view = adw_toolbar_view_new();
    adw_toolbar_view_add_top_bar(view, adw_header_bar_new()); adw_toolbar_view_set_content(view, page);
    adw_navigation_view_push(above(from, "AdwNavigationView"), adw_navigation_page_new(view, title));
}
static void choose_app(W b, Page *p) {
    W page = adw_preferences_page_new(), seen = group(page, T("Seen Recently"), NULL), all = group(page, T("Applications"), NULL);
    char text[sizeof p->by_app.text], *rest = text, *one;
    int any = 0;
    strcpy(text, p->by_app.text);
    while ((one = strsep(&rest, "\n"))) {
        W app;
        one[strcspn(one, " ")] = 0;
        if (!*one || !(app = app_of(one))) continue;
        any |= offer(p, seen, app);
        g_object_unref(app);
    }
    gtk_widget_set_visible(seen, any);
    struct list *apps = g_list_sort(g_app_info_get_all(), by_name);
    for (struct list *a = apps; a; a = a->next) {
        if (g_app_info_should_show(a->data)) offer(p, all, a->data);
    }
    g_list_free_full(apps, g_object_unref);
    push(b, page, T("Add App"));
}

/* ---- what the person does */
static void try_again(W b, Page *p) { (void)b; say_number(p, ENABLED, 1); }
static void verify(W b, Page *p) { (void)b; say(p, "verify\n"); }
static void flush(W b, Page *p) { (void)b; say(p, "flush\n"); }
static void started(W row, void *spec, Page *p) {
    int on;
    (void)spec;
    g_object_get(row, "active", &on, NULL);
    if (!p->loading) say_number(p, ENABLED, on);
}
static void level_picked(W row, void *spec, Page *p) {
    unsigned level;
    (void)spec;
    g_object_get(row, "selected", &level, NULL);
    if (p->loading) return;
    if (level > 2) { g_object_set(row, "selected", (unsigned)p->level_now, NULL); return; }     /* a mixture is made below */
    for (int i = 0; i < 6; i++) if (p->set[i] != LEVEL[level][i]) say_number(p, i, LEVEL[level][i]);
}
static void scope_picked(W row, void *spec, Page *p) {
    unsigned chosen;
    (void)spec;
    g_object_get(row, "selected", &chosen, NULL);
    if (!p->loading) say_number(p, SELECTED, chosen);
}
static void provider_picked(W row, void *spec, Page *p) {
    unsigned chosen;
    (void)spec;
    g_object_get(row, "selected", &chosen, NULL);
    if (!p->loading) say_number(p, PROVIDER, chosen);
}
static void ttl_picked(W row, void *spec, Page *p) {
    double ttl;
    (void)spec;
    g_object_get(row, "value", &ttl, NULL);
    if (!p->loading) say_number(p, TTL, (int)ttl);
}
static void typed(Page *p, W row, const char *key) {
    say_set(p, "set", key, gtk_editable_get_text(row));
    *p->host = 0;               /* what the service made of it comes back */
}
static void fake_host_typed(W row, Page *p) { typed(p, row, "fakehost"); }
static void site_typed(W row, Page *p) { typed(p, row, "site"); gtk_editable_set_text(row, ""); }
static void test(Page *p, const char *site) {
    if (!*site) return;
    p->testing = 1;
    g_object_set(p->result, "title", site, "subtitle", T("Checking…"), "visible", 1, NULL);
    char line_[300];
    snprintf(line_, sizeof line_, "test %.250s\n", site);
    say(p, line_);
}
static void test_typed(W w, Page *p) { (void)w; test(p, gtk_editable_get_text(p->test)); }
static void test_quick(W b, Page *p) { gtk_editable_set_text(p->test, gtk_button_get_label(b)); test(p, gtk_button_get_label(b)); }
static void reset_answer(W dialog, const char *said, Page *p) { (void)dialog; if (!strcmp(said, "reset")) say(p, "defaults\n"); }
static void reset(W b, Page *p) {
    W d = adw_alert_dialog_new(T("Reset DPI Bypass?"), T("All methods, Secure DNS and starting automatically go back to how they came. The lists of apps and sites are emptied. DPI Bypass stays on."));
    adw_alert_dialog_add_response(d, "cancel", T("Cancel")); adw_alert_dialog_add_response(d, "reset", T("Reset"));
    adw_alert_dialog_set_response_appearance(d, "reset", 2);
    ON(d, "response", reset_answer, p);
    adw_dialog_present(d, b);
}

/* ---- what the service says */
static const char *number(Count n) {
    static char text[4][32];
    static int i;
    char *t = text[i = (i + 1) % 4];
    snprintf(t, sizeof *text, "%'llu", n);
    return t;
}
static const char *size(Count n, char out[64]) { char *t = g_format_size(n); snprintf(out, 64, "%s", t); g_free(t); return out; }
static void put(W label, const char *text) { if (strcmp(gtk_label_get_text(label), text)) gtk_label_set_text(label, text); }

static const char *why_not(int answer, int on) {
    switch (answer) {           /* as curl counts */
    case 3: return T("Enter the address of a site, for example discord.com.");
    case 6: return T("The address was not found: possibly blocked in the DNS. Turn on Secure DNS.");
    case 7: return T("The server can’t be reached: its address may be blocked, which DPI Bypass can’t get past.");
    case 28: return T("The site did not answer; it may be blocked.");
    case 35: case 60: return T("No secure connection was possible; something may be in between.");
    case 52: case 55: case 56: return on ? T("The connection was cut, probably by a block. Add the site by hand or try a stronger level.") : T("The connection was cut, probably by a block. Turn on DPI Bypass and try again.");
    }
    return T("The site could not be opened.");
}
static void tested(Page *p, const char *said) {
    char host[256], how[8], text[400];
    int code, ms;
    if (!strcmp(p->tested, said)) return;
    snprintf(p->tested, sizeof p->tested, "%s", said);
    if (!p->testing || sscanf(said, "%255s %7s %d %d", host, how, &code, &ms) != 4) return;
    p->testing = 0;
    if (*how == 'g') snprintf(text, sizeof text, T("Opens: answer %1$d after %2$d ms"), code, ms);
    else snprintf(text, sizeof text, "%s", why_not(code, p->set[ENABLED]));
    if (*host != '?') g_object_set(p->result, "title", host, NULL);
    g_object_set(p->result, "subtitle", text, NULL);
}
static const char *method(const char *m) {
    if (!strcmp(m, "split")) return T("split");
    if (!strcmp(m, "disorder")) return T("reordered");
    if (!strcmp(m, "fake")) return T("fake packet");
    if (!strcmp(m, "none")) return T("no method");
    if (!strcmp(m, "auto")) return T("automatic");
    return !strcmp(m, "record") ? "TLS" : "Host";
}
static void show_recent(Page *p, char *text) {
    char *one;
    if (same(&p->recent, text)) return;
    for (int n = 0; n < 14 && (one = strsep(&text, "\n")) && *one; n++) {
        long long at;
        char app[256], host[256], done[80], said[256] = "", when[32], *m, *rest = done;
        if (sscanf(one, "%lld %255s %255s %79s", &at, app, host, done) != 4) continue;
        W row = app_line(&p->recent, app, host);
        if (!strcmp(done, "-")) snprintf(said, sizeof said, "%s", T("left alone"));
        else while ((m = strsep(&rest, "+"))) snprintf(said + strlen(said), sizeof said - strlen(said), "%s%s", *said ? " + " : "", method(m));
        strftime(when, sizeof when, "%T", localtime(&(time_t){at}));
        snprintf(said + strlen(said), sizeof said - strlen(said), "  %s", when);
        put(dim(row), said);
    }
    if (!p->recent.n) add(&p->recent, T("No connections yet"), T("They appear here as soon as you open a site."));
}
static void show_by_app(Page *p, char *text) {
    char *one, said[200];
    if (same(&p->by_app, text)) return;
    for (int n = 0; n < 8 && (one = strsep(&text, "\n")) && *one; n++) {
        char app[256];
        Count all, treated;
        if (sscanf(one, "%255s %llu %llu", app, &all, &treated) != 3) continue;
        W row = app_line(&p->by_app, app, NULL);
        snprintf(said, sizeof said, T("Connections: %1$s, with a method: %2$s"), number(all), number(treated));
        put(dim(row), said);
    }
}
static void show_list(Page *p, Lines *l, char *text, const char *key) {
    char *one;
    if (same(l, text)) return;
    while ((one = strsep(&text, "\n")) && *one) {
        W row = l == &p->apps ? app_line(l, one, NULL) : add(l, one, "");
        if (row) removable(p, row, key, one);
    }
}
static const char *icon_of(int good) { return good > 0 ? "object-select-symbolic" : good < 0 ? "dialog-warning-symbolic" : "dialog-question-symbolic"; }
static void show_notice(Page *p, const char *title, const char *about, int again) {
    g_object_set(p->notice, "title", title, "subtitle", about, "visible", *title != 0, NULL);
    gtk_widget_set_visible(p->retry, again);
}

/* one whole message */
static void show(Page *p, char *text) {
    enum { USED, ACTIVE, CHECKING, OPEN, TOTAL, TREATED, UNTOUCHED, UP, DOWN, RETRIES, WINS, NOFAKE, NODNS, ASKED, ENCRYPTED, MS, STATE, SEEN };
    static const char *const SAID[SEEN] = {"used", "active", "checking", "open", "total", "treated", "untouched", "up", "down", "retries", "wins", "nofake", "nodns",
        "dns-asked", "dns-encrypted", "dns-ms", "dns-state"};
    Count is[SEEN] = {0};
    char *one, safe[32] = "", error[32] = "", verdict[32] = "", host[256] = "", said[400], a[64], b[64];
    static char recent[8192], by_app[8192], excluded[8192], included[8192], sites[8192];
    struct { const char *key; char *all; } lists[] = {{"recent", recent}, {"app", by_app}, {"excluded", excluded}, {"included", included}, {"site", sites}};
    for (int i = 0; i < 5; i++) *lists[i].all = 0;
    while ((one = strsep(&text, "\n"))) {
        char *v = strchr(one, ' ');
        if (!v) continue;
        *v++ = 0;
        for (int i = 0; i < NUMBERS; i++) if (!strcmp(one, KEY[i])) p->set[i] = atoi(v);
        for (int i = 0; i < SEEN; i++) if (!strcmp(one, SAID[i])) is[i] = strtoull(v, NULL, 10);
        for (int i = 0; i < 5; i++) if (!strcmp(one, lists[i].key) && strlen(lists[i].all) + strlen(v) + 2 < sizeof recent) { strcat(lists[i].all, v); strcat(lists[i].all, "\n"); }
        if (!strcmp(one, "safe")) snprintf(safe, sizeof safe, "%s", v);
        if (!strcmp(one, "error")) snprintf(error, sizeof error, "%s", v);
        if (!strcmp(one, "verdict")) snprintf(verdict, sizeof verdict, "%s", v);
        if (!strcmp(one, "fakehost")) snprintf(host, sizeof host, "%s", v);
        if (!strcmp(one, "tested")) tested(p, v);
    }
    const int on = p->set[ENABLED] && !*safe, *set = p->set;
    if (on != p->on) { p->on = on; if (!p->testing) gtk_widget_set_visible(p->result, 0); }    /* it speaks of what was before */
    int level = 0;
    while (level < 3 && memcmp(set, LEVEL[level], sizeof LEVEL[level])) level++;
    p->level_now = level;
    p->loading = 1;

    g_object_set(p->start, "active", on, "sensitive", 1, "title", is[ACTIVE] ? T("DPI Bypass is on") : *safe ? T("DPI Bypass has stopped itself") : on && !*error ? T("Starting…") : T("DPI Bypass is off"), "subtitle",
        !is[ACTIVE] ? T("Gets past blocks of internet providers without a VPN.") : set[SELECTED] ? T("HTTP and HTTPS connections of the chosen apps go out with the methods below.")
        : T("HTTP and HTTPS connections of the whole computer go out with the methods below."), NULL);
    if (*safe) show_notice(p, T("Your internet works without it"), !strcmp(safe, "crashes") ? T("The service ended several times in a short while.")
        : !strcmp(safe, "destination") ? T("It could not be found out where the connections wanted to go.") : T("Connections did not get through DPI Bypass, although the internet works."), 1);
    else if (*error) show_notice(p, T("DPI Bypass could not be started"), !strcmp(error, "port") ? T("Another program uses its place in the network.") : T("The rules of the firewall could not be loaded."), 0);
    else if (on && set[DNS] && is[NODNS]) show_notice(p, T("Secure DNS is not working"), T("Another program uses its place in the network."), 0);
    else if (on && set[DNS] && is[STATE] == 2) show_notice(p, T("The DNS provider can’t be reached"), T("For now lookups go to the normal DNS. You can choose another provider below."), 0);
    else if (on && is[NOFAKE]) show_notice(p, T("Fake packets can’t be sent"), T("The other methods go on working."), 0);
    else show_notice(p, "", "", 0);
    g_object_set(p->row[BOOT], "visible", set[ENABLED] || is[USED], NULL);

    const int good = is[CHECKING] || !*verdict ? 0 : !strcmp(verdict, "good") ? 1 : -1;
    g_object_set(p->check, "visible", on && is[ACTIVE], "title", is[CHECKING] ? T("Checking…") : good > 0 ? T("Connections go through DPI Bypass") : !*verdict ? T("Not checked yet")
        : !strcmp(verdict, "around") ? T("Connections went past DPI Bypass; its rules were loaded again") : !strcmp(verdict, "offline") ? T("No internet connection")
        : !strcmp(verdict, "again") ? T("That did not work; another try follows") : T("The trial connection got no answer"), NULL);
    gtk_image_set_from_icon_name(p->verify, icon_of(good));
    for (int i = 0; i < p->n_only_on; i++) gtk_widget_set_visible(p->only_on[i], on);

    snprintf(said, sizeof said, T("Open now: %s"), number(is[OPEN])); g_object_set(above(p->relayed, "AdwActionRow"), "subtitle", said, NULL);
    put(p->relayed, number(is[TOTAL]));
    snprintf(said, sizeof said, T("Tried again with another method: %1$s, opened: %2$s, left alone: %3$s"), number(is[RETRIES]), number(is[WINS]), number(is[UNTOUCHED]));
    g_object_set(above(p->treated, "AdwActionRow"), "subtitle", said, NULL);
    put(p->treated, number(is[TREATED]));
    snprintf(said, sizeof said, "\342\206\223 %s  \342\206\221 %s", size(is[DOWN], a), size(is[UP], b)); put(p->moved, said);

    for (int i = 0; i < NUMBERS; i++) if (p->row[i]) {
        if (i == TTL) g_object_set(p->row[i], "value", (double)set[i], NULL);
        else if (i == SELECTED || i == PROVIDER) g_object_set(p->row[i], "selected", (unsigned)set[i], NULL);
        else g_object_set(p->row[i], "active", set[i], NULL);
    }
    g_object_set(p->level, "selected", (unsigned)level, "subtitle", level == 0 ? T("Sites added by hand: the first message is split into two TLS records and several packets.")
        : level == 1 ? T("Sites added by hand: also out of order, and with a changed Host header.")
        : level == 2 ? T("Sites added by hand: also a fake first message with another site name. Experimental.") : T("You have chosen the methods yourself."), NULL);
    gtk_widget_set_visible(p->fake_host, set[FAKE]); gtk_widget_set_visible(p->row[AUTOTTL], set[FAKE]);
    gtk_widget_set_visible(p->row[TTL], set[FAKE]); gtk_widget_set_visible(p->row[BADSEQ], set[FAKE]);
    g_object_set(p->row[TTL], "subtitle", set[AUTOTTL] ? T("Used where it can’t be found automatically.")
        : T("Long enough for the filter, too short for the server, mostly 3 to 8."), NULL);
    if (strcmp(p->host, host)) { snprintf(p->host, sizeof p->host, "%s", host); gtk_editable_set_text(p->fake_host, host); }
    gtk_widget_set_visible(p->row[PROVIDER], set[DNS]); gtk_widget_set_visible(p->lookups, set[DNS]);
    snprintf(said, sizeof said, T("%1$s, encrypted: %2$s, average time: %3$s ms"), number(is[ASKED]), number(is[ENCRYPTED]), number(is[MS]));
    g_object_set(p->lookups, "subtitle", said, NULL);

    show_list(p, &p->apps, set[SELECTED] ? included : excluded, set[SELECTED] ? "included" : "excluded");
    g_object_set(p->apps.group, "description", !set[SELECTED] ? T("Applies to all apps except those in the list. If an app has trouble, add it here.")
        : *included ? T("Applies only to the apps in the list.") : T("No app chosen yet: DPI Bypass does nothing at the moment."), NULL);
    show_list(p, &p->sites, sites, "site");
    show_recent(p, recent); show_by_app(p, by_app);
    gtk_widget_set_visible(p->by_app.group, on && p->by_app.n);
    p->loading = 0;
}

/* ---- the connection */
static int hear(int fd, int what, void *data);
static int reach(void *data) {
    Page *p = data;
    struct sockaddr_un to = {.sun_family = AF_UNIX, .sun_path = "/run/pharos-dpi.sock"};
    p->again = 0;
    p->fd = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
    if (!connect(p->fd, (struct sockaddr *)&to, sizeof to)) { p->hearing = g_unix_fd_add(p->fd, 1 | 16, hear, p); return 0; }
    const int why = errno;
    close(p->fd); p->fd = -1;
    g_object_set(p->start, "sensitive", 0, NULL);
    if (why == EACCES) show_notice(p, T("Only an administrator can change this"), "", 0);
    else { show_notice(p, T("The service does not answer"), "", 0); p->again = g_timeout_add(1000, reach, p); }
    return 0;
}
static int hear(int fd, int what, void *data) {
    Page *p = data;
    char part[8192], *end;
    const ssize_t n = recv(fd, part, sizeof part, MSG_DONTWAIT);
    (void)what;
    if (n < 0 && (errno == EAGAIN || errno == EINTR)) return 1;
    if (n <= 0) {               /* it was restarted, by an update for example */
        close(fd); p->fd = -1; p->n = 0; p->hearing = 0; p->testing = 0;
        p->again = g_timeout_add(1000, reach, p);
        return 0;
    }
    char *in = realloc(p->in, p->n + n + 1);
    if (!in) return 1;
    p->in = in; memcpy(in + p->n, part, n); p->n += n; in[p->n] = 0;
    while ((end = strstr(in, "\n\n"))) {
        end[1] = 0;
        show(p, in);
        p->n -= end + 2 - in; memmove(in, end + 2, p->n + 1);
    }
    return 1;
}
static void gone(void *data) {
    Page *p = data;
    if (p->hearing) g_source_remove(p->hearing);
    if (p->again) g_source_remove(p->again);
    if (p->fd >= 0) close(p->fd);
    free(p->in); free(p);
}

void open_dpi(W from) {
    Page *p = calloc(1, sizeof *p);
    if (!p) return;
    W page = adw_preferences_page_new(), g, row, box;
    p->fd = -1; p->loading = 1;

    g = group(page, "", NULL);
    p->start = g_object_new(adw_switch_row_get_type(), "title", "DPI Bypass", "sensitive", 0, NULL);
    ON(p->start, "notify::active", started, p); adw_preferences_group_add(g, p->start);
    p->notice = line(g, "", ""); adw_action_row_add_prefix(p->notice, row = gtk_image_new_from_icon_name(icon_of(-1))); gtk_widget_add_css_class(row, "warning");
    p->retry = button(p->notice, T("Try Again"), try_again, p);
    toggle(p, g, BOOT, T("Start automatically"), T("On after every start of the computer, even if you had turned it off."));
    p->check = line(g, "", ""); adw_action_row_add_prefix(p->check, p->verify = gtk_image_new_from_icon_name(icon_of(0)));
    button(p->check, T("Verify"), verify, p);

    g = only_on(p, group(page, "", NULL));
    p->relayed = dim(line(g, T("Relayed connections"), "")); p->treated = dim(line(g, T("With a method"), "")); p->moved = dim(line(g, T("Data relayed"), ""));

    g = p->apps.group = only_on(p, group(page, T("Apps"), ""));
    p->row[SELECTED] = choice(p, g, T("Applies to"), (const char *[]){T("Whole computer"), T("Chosen apps"), NULL}, scope_picked);
    row = line(g, T("Add App…"), ""); g_object_set(row, "activatable", 1, NULL); ON(row, "activated", choose_app, p);

    g = only_on(p, group(page, T("Methods"), NULL));
    p->level = choice(p, g, T("Level"), (const char *[]){T("Standard"), T("Strong"), T("Strongest"), T("Custom"), NULL}, level_picked);
    toggle(p, g, FALLBACK, T("Try another method when a connection does not open"), T("If a site cuts the connection before it answers, the next method follows by itself. What worked is remembered for an hour."));

    g = only_on(p, group(page, "HTTPS", T("Splitting and the measured fake packet apply to every site, the other methods only to sites added by hand.")));
    toggle(p, g, EVERY, T("Send a fake packet to every site"), T("Blocked sites open at the first try. It passes the filter but never reaches the site; it is not sent inside a VPN or where the network could not be measured."));
    toggle(p, g, SPLIT, T("Split the first message"), T("The first piece is one byte, the second cut goes through the middle of the site name."));
    toggle(p, g, RECORD, T("Split the TLS record"), T("Filters that put the pieces together again can’t read this. Some banks and authorities refuse it."));
    toggle(p, g, DISORDER, T("Change the order"), T("The first piece gets lost on the way and arrives last. Connections open a little more slowly."));
    toggle(p, g, FAKE, T("Send a fake first message"), T("One with another site name goes ahead and does not reach the server. Experimental."));
    p->fake_host = entry(g, T("Fake site name"), fake_host_typed, p);
    toggle(p, g, AUTOTTL, T("Find the lifetime automatically"), T("In every network the way to the provider is measured, so that the packet passes the filter but does not reach the server."));
    p->row[TTL] = adw_spin_row_new_with_range(1, 32, 1);
    g_object_set(p->row[TTL], "title", T("Lifetime (TTL)"), NULL);
    ON(p->row[TTL], "notify::value", ttl_picked, p); adw_preferences_group_add(g, p->row[TTL]);
    toggle(p, g, BADSEQ, T("Wrong sequence number"), T("Not recommended: filters that follow the numbers ignore such a packet."));

    g = only_on(p, group(page, T("HTTP and QUIC"), NULL));
    toggle(p, g, HTTP, T("Split HTTP requests"), T("In the middle of the method and of the site name."));
    toggle(p, g, HOSTCASE, T("Change the Host header"), T("It is written as “hoSt:” without a space. Some old servers refuse that."));
    toggle(p, g, QUIC, T("Block QUIC (HTTP/3)"), T("Browsers then use TCP; the methods work only there. Applies only to the whole computer."));

    g = p->sites.group = only_on(p, group(page, T("Sites Added by Hand"), T("Mostly not needed. If a site does not open, add it here; the strong methods apply to it. If a site stops working, remove it.")));
    entry(g, T("Add Site"), site_typed, p);
    toggle(p, g, STRONGALL, T("Strong methods for all sites"), T("Not recommended: banks, authorities and Microsoft may take a few seconds longer to open."));

    g = only_on(p, group(page, T("Secure DNS"), T("Gets past blocks made with false DNS answers.")));
    toggle(p, g, DNS, T("Encrypt DNS lookups"), T("Names in the local network and lookups inside a VPN go as they are."));
    p->row[PROVIDER] = choice(p, g, T("Provider"), (const char *[]){"Cloudflare", "Google", "Quad9", "AdGuard", "Yandex", NULL}, provider_picked);
    p->lookups = line(g, T("Lookups"), "");
    button(p->lookups, T("Flush DNS Cache"), flush, p);

    g = group(page, T("Site Test"), T("Checks whether a site opens right now."));
    p->test = g_object_new(adw_entry_row_get_type(), "title", T("Address"), "text", SITE[0], NULL);
    ON(p->test, "entry-activated", test_typed, p); adw_preferences_group_add(g, p->test);
    adw_entry_row_add_suffix(p->test, row = gtk_button_new_with_label(T("Test"))); gtk_widget_set_valign(row, 3); ON(row, "clicked", test_typed, p);
    p->result = line(g, "", ""); gtk_widget_set_visible(p->result, 0);
    box = adw_wrap_box_new(); g_object_set(box, "child-spacing", 6, "line-spacing", 6, "margin-top", 8, NULL);
    for (int i = 0; i < 4; i++) {
        W b = gtk_button_new_with_label(SITE[i]);
        ON(b, "clicked", test_quick, p);
        adw_wrap_box_append(box, b);
    }
    adw_preferences_group_add(g, box);

    p->recent.group = only_on(p, group(page, T("Recent Connections"), NULL)); *p->recent.text = 1;
    p->by_app.group = group(page, T("By App"), NULL);
    g = only_on(p, group(page, "", NULL));
    row = line(g, T("Reset to Defaults…"), ""); g_object_set(row, "activatable", 1, NULL); ON(row, "activated", reset, p);

    for (int i = 0; i < p->n_only_on; i++) gtk_widget_set_visible(p->only_on[i], 0);
    gtk_widget_set_visible(p->by_app.group, 0); gtk_widget_set_visible(p->row[BOOT], 0); gtk_widget_set_visible(p->check, 0); gtk_widget_set_visible(p->notice, 0);
    g_object_set_data_full(page, "pharos-dpi", p, gone);
    push(from, page, "DPI Bypass");
    reach(p);
}
