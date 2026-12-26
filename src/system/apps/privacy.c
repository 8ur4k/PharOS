/* Settings > Screen Privacy. The work is done inside the shell (login@pharos/privacy.js) and by WirePlumber
 * (system/sound/sound.lua); this page writes what they go by. */
#include <string.h>
#include "toolkit.h"

static W settings;
static void which_shown(W page) {
    char *notes = g_settings_get_string(settings, "notes");
    const int on = g_settings_get_boolean(settings, "enabled");
    gtk_widget_set_visible(g_object_get_data(page, "pharos-apps"), on); gtk_widget_set_visible(g_object_get_data(page, "pharos-notes"), on);
    gtk_widget_set_visible(g_object_get_data(page, "pharos-style"), strcmp(notes, "off") != 0);
    gtk_widget_set_visible(g_object_get_data(page, "pharos-chosen"), on && !strcmp(notes, "apps"));
    g_free(notes);
}
W privacy_page(void) {
    static const char *const NOTES[] = {"off", "apps", "all", NULL};
    if (!settings && !(settings = settings_of(".privacy"))) return NULL;
    W page = adw_preferences_page_new(), g;
    g = group(page, "", T("In screenshots, recordings and shared screens, the apps chosen here are censored and their sound is left out. On your own screen everything stays as it is."));
    toggle_for(settings, "enabled", g, T("Screen Privacy"), "");
    g_object_set_data(page, "pharos-apps", g = group(page, T("Apps"), NULL));
    apps_for(settings, "apps", g, 1);
    g_object_set_data(page, "pharos-notes", g = group(page, T("Notifications"), NULL));
    choice_for(settings, "notes", g, T("Censor Notifications"), NOTES, (const char *[]){T("Off"), T("Selected apps"), T("All"), NULL});
    g_object_set_data(page, "pharos-style", choice_for(settings, "notes-style", g, T("Appearance"), STYLE, style_names()));
    g_object_set_data(page, "pharos-chosen", g = group(page, "", NULL));
    apps_for(settings, "notes-apps", g, 0);
    when_changed(settings, "", which_shown, page);
    return page;
}
