/* What the parts of PharOS apps use of GTK, libadwaita and GLib: the programs bring the libraries along, so
 * nothing is needed to build this. */
#include <libintl.h>

typedef void *W;                /* any GObject */
typedef unsigned long GType;
typedef int (*Sort)(W, W, void *);
typedef int (*Filter)(W, void *);
typedef void (*Header)(W, W, void *);
typedef void (*Destroy)(void *);

extern const char *g_type_name_from_instance(W), *g_intern_string(const char *);
extern GType g_type_from_name(const char *);
extern W g_object_new(GType, const char *, ...);
extern void g_object_get(W, const char *, ...), g_object_set(W, const char *, ...);
extern W g_object_ref(W); extern void g_object_unref(W); extern void g_free(void *);
extern void *g_object_get_data(W, const char *); extern void g_object_set_data(W, const char *, void *);
extern W g_object_bind_property(W, const char *, W, const char *, int);
extern unsigned long g_signal_connect_data(W, const char *, void (*)(void), void *, void *, int);
extern void g_signal_emit_by_name(W, const char *, ...);
extern unsigned g_signal_lookup(const char *, GType), g_signal_handlers_disconnect_matched(W, int, unsigned, unsigned, void *, void *, void *);
extern unsigned g_idle_add(int (*)(void *), void *), g_timeout_add(unsigned, int (*)(void *), void *);
extern unsigned g_idle_add_full(int, int (*)(void *), void *, Destroy);
extern void g_object_set_data_full(W, const char *, void *, Destroy); extern void *g_variant_new_string(const char *);
extern long long g_get_monotonic_time(void); extern const char *g_get_home_dir(void), *g_get_user_data_dir(void), *g_get_user_special_dir(int);
extern W g_file_new_for_path(const char *); extern char *g_format_size(unsigned long long);
extern void g_file_measure_disk_usage_async(W, int, int, W, void *, void *, void (*)(W, W, void *), void *);
extern int g_file_measure_disk_usage_finish(W, W, unsigned long long *, unsigned long long *, unsigned long long *, void **);
struct list { void *data; struct list *next, *before; }; extern void g_list_free(struct list *);
extern struct list *g_list_delete_link(struct list *, struct list *); extern const char *goa_provider_get_provider_type(W);
extern W g_settings_new(const char *); extern W g_settings_schema_source_get_default(void);
extern W g_settings_schema_source_lookup(W, const char *, int); extern void g_settings_schema_unref(W);
extern void g_settings_bind(W, const char *, W, const char *, int);
extern char *g_settings_get_string(W, const char *); extern int g_settings_set_string(W, const char *, const char *);
extern const char *g_app_info_get_id(W); extern W g_desktop_app_info_new(const char *);
extern int g_app_info_launch(W, void *, W, void *); extern W gtk_widget_get_display(W), gdk_display_get_app_launch_context(W);
extern W g_list_model_get_item(W, unsigned); extern unsigned g_list_model_get_n_items(W);
extern const char *gtk_buildable_get_buildable_id(W);
extern W gtk_widget_observe_controllers(W), gtk_widget_get_first_child(W), gtk_widget_get_next_sibling(W), gtk_widget_get_parent(W);
extern void gtk_widget_set_visible(W, int), gtk_widget_add_css_class(W, const char *), gtk_widget_set_size_request(W, int, int);
extern int gtk_widget_has_css_class(W, const char *);
extern void gtk_widget_set_margin_top(W, int), gtk_widget_set_margin_bottom(W, int), gtk_widget_set_valign(W, int);
extern void gtk_widget_set_hexpand(W, int), gtk_widget_set_margin_start(W, int), gtk_widget_set_margin_end(W, int);
extern void gtk_widget_add_controller(W, W);
extern W gtk_gesture_click_new(void); extern void gtk_event_controller_set_propagation_phase(W, int);
extern W gtk_label_new(const char *); extern const char *gtk_label_get_text(W); extern void gtk_label_set_text(W, const char *);
extern void gtk_label_set_xalign(W, float), gtk_label_set_ellipsize(W, int);
extern const char *gtk_image_get_icon_name(W); extern W gtk_image_new_from_icon_name(const char *);
extern int gtk_widget_get_visible(W), gtk_widget_get_direction(W), gtk_widget_activate_action(W, const char *, const char *, ...);
extern void gtk_widget_set_name(W, const char *), gtk_widget_set_direction(W, int);
extern W gtk_css_provider_new(void); extern void gtk_css_provider_load_from_string(W, const char *), gtk_style_context_add_provider_for_display(W, W, unsigned);
extern W gtk_separator_new(int); extern W gtk_scale_new_with_range(int, double, double, double); extern W gtk_range_get_adjustment(W), gtk_scrolled_window_get_vadjustment(W);
extern W gtk_string_list_new(const char *const *);
extern W gtk_box_new(int, int); extern void gtk_box_append(W, W), gtk_box_remove(W, W);
extern W gtk_list_box_row_new(void); extern void gtk_list_box_row_set_child(W, W), gtk_list_box_row_set_header(W, W), gtk_list_box_select_row(W, W);
void gtk_list_box_append(W, W); W adw_navigation_view_find_page(W, const char *);        /* these two pass by here, see below */
void gtk_list_box_set_filter_func(W, Filter, void *, Destroy);
extern char *g_utf8_casefold(const char *, long); extern const char *gtk_editable_get_text(W);
extern const char *gtk_stack_get_visible_child_name(W);
extern void gtk_search_bar_set_search_mode(W, int); extern int gtk_search_bar_get_search_mode(W);
extern void adw_header_bar_set_show_title(W, int), adw_header_bar_set_title_widget(W, W);
extern void adw_header_bar_pack_start(W, W), adw_header_bar_pack_end(W, W), adw_header_bar_remove(W, W);
extern W adw_clamp_new(void); extern void adw_clamp_set_child(W, W), adw_clamp_set_maximum_size(W, int), adw_clamp_set_tightening_threshold(W, int);
extern W adw_window_title_new(const char *, const char *);
extern W adw_navigation_view_get_navigation_stack(W), adw_navigation_view_get_visible_page(W);
extern int adw_navigation_view_pop_to_page(W, W);
extern void adw_navigation_view_push(W, W), adw_navigation_view_replace(W, W *, int), adw_navigation_view_add(W, W), adw_navigation_view_remove(W, W);
extern W adw_navigation_page_new(W, const char *), adw_toolbar_view_new(void), adw_header_bar_new(void), adw_wrap_box_new(void);
extern const char *adw_navigation_page_get_tag(W);
extern void adw_toolbar_view_add_top_bar(W, W), adw_toolbar_view_set_content(W, W), adw_wrap_box_append(W, W);
extern void adw_preferences_group_add(W, W), adw_preferences_group_remove(W, W), adw_preferences_group_set_title(W, const char *);
extern W adw_preferences_group_new(void), adw_preferences_page_new(void);
extern void adw_preferences_page_add(W, W), adw_preferences_page_insert(W, W, int), adw_preferences_page_remove(W, W);
extern GType adw_action_row_get_type(void), adw_switch_row_get_type(void), adw_combo_row_get_type(void);
extern void adw_action_row_add_suffix(W, W), adw_action_row_add_prefix(W, W);

/* the account */
extern W act_user_manager_get_default(void), act_user_manager_get_user(W, const char *); extern const char *g_get_user_name(void), *g_get_user_cache_dir(void);
extern const char *act_user_get_real_name(W), *act_user_get_icon_file(W), *act_user_get_object_path(W);
extern int act_user_get_account_type(W), act_user_get_password_mode(W);
extern unsigned long g_signal_connect_object(W, const char *, void (*)(void), W, int);
extern W adw_avatar_new(int, const char *, int), gdk_texture_new_from_filename(const char *, void **), gtk_list_box_row_get_child(W);
extern void adw_avatar_set_text(W, const char *), adw_avatar_set_custom_image(W, W);
extern W gtk_button_new(void); extern void gtk_button_set_child(W, W); extern GType adw_button_row_get_type(void);
extern W g_bus_get_sync(int, W, void **); extern void *g_variant_new(const char *, ...);
extern void g_dbus_connection_call(W, const char *, const char *, const char *, const char *, void *, void *, int, int, W, void *, void *);

/* DPI Bypass */
extern GType adw_entry_row_get_type(void); extern void adw_entry_row_add_suffix(W, W); extern W adw_spin_row_new_with_range(double, double, double);
extern W gtk_button_new_with_label(const char *), gtk_button_new_from_icon_name(const char *), gtk_image_new_from_gicon(W);
extern const char *gtk_button_get_label(W); extern void gtk_editable_set_text(W, const char *);
extern void gtk_image_set_pixel_size(W, int), gtk_image_set_from_icon_name(W, const char *);
extern int adw_navigation_view_pop(W); extern W adw_alert_dialog_new(const char *, const char *);
extern void adw_alert_dialog_add_response(W, const char *, const char *), adw_alert_dialog_set_response_appearance(W, const char *, int), adw_dialog_present(W, W);
extern struct list *g_app_info_get_all(void), *g_list_sort(struct list *, int (*)(W, W)); extern void g_list_free_full(struct list *, void (*)(W));
extern int g_app_info_should_show(W), g_utf8_collate(const char *, const char *); extern const char *g_app_info_get_display_name(W); extern W g_app_info_get_icon(W);
extern unsigned g_unix_fd_add(int, int, int (*)(int, int, void *), void *); extern int g_source_remove(unsigned);

/* Sound */
extern W g_subprocess_new(int, void **, const char *, ...), g_subprocess_get_stdout_pipe(W);
extern void g_subprocess_force_exit(W), g_subprocess_wait_async(W, W, void (*)(W, W, void *), void *); extern int g_subprocess_wait_finish(W, W, void **);
extern int g_unix_input_stream_get_fd(W), g_source_remove_by_user_data(void *); extern const char *g_app_info_get_executable(W);
extern GType adw_expander_row_get_type(void); extern void adw_expander_row_add_row(W, W), adw_expander_row_add_prefix(W, W);
extern void gtk_button_set_icon_name(W, const char *), gtk_scale_add_mark(W, double, int, const char *), gtk_adjustment_set_value(W, double);
extern W json_from_string(const char *, void **), json_node_new(int), json_node_get_object(W), json_node_get_array(W); extern char *json_to_string(W, int);
extern int json_node_equal(W, W); extern void json_node_unref(W), json_node_take_array(W, W);
extern W json_object_new(void), json_object_ref(W), json_object_get_object_member(W, const char *); extern struct list *json_object_get_members(W);
extern int json_object_has_member(W, const char *), json_object_get_boolean_member(W, const char *);
extern const char *json_object_get_string_member(W, const char *); extern double json_object_get_double_member(W, const char *);
extern void json_object_set_object_member(W, const char *, W), json_object_set_string_member(W, const char *, const char *), json_object_remove_member(W, const char *);
extern void json_object_set_double_member(W, const char *, double), json_object_set_boolean_member(W, const char *, int);
extern W json_array_new(void), json_array_get_object_element(W, unsigned); extern unsigned json_array_get_length(W);
extern const char *json_array_get_string_element(W, unsigned); extern void json_array_add_object_element(W, W);

/* Screen Privacy and Replay Buffer */
extern void *g_settings_get_value(W, const char *); extern int g_settings_set_value(W, const char *, void *), g_settings_get_boolean(W, const char *);
extern unsigned g_settings_get_uint(W, const char *); extern char **g_settings_get_strv(W, const char *); extern int g_settings_set_strv(W, const char *, const char *const *);
extern int g_settings_set_boolean(W, const char *, int), g_settings_set_uint(W, const char *, unsigned);
extern void g_settings_reset(W, const char *), g_strfreev(char **);
extern unsigned long g_variant_iter_init(void *, void *); extern int g_variant_iter_next(void *, const char *, ...); extern void g_variant_unref(void *);
extern void *g_variant_builder_new(const char *), *g_variant_builder_end(void *); extern void g_variant_builder_add(void *, const char *, ...), g_variant_builder_unref(void *);
extern W g_dbus_proxy_new_for_bus_sync(int, int, void *, const char *, const char *, const char *, W, void **), g_dbus_proxy_get_cached_property(W, const char *);
extern void g_dbus_proxy_call(W, const char *, void *, int, int, W, void *, void *);
extern const char *g_variant_get_string(void *, void *); extern unsigned g_variant_get_uint32(void *); extern double g_variant_get_double(void *);
extern void g_variant_get_child(void *, unsigned long, const char *, ...); extern int g_variant_is_of_type(void *, const char *);
extern char **g_settings_schema_list_keys(W); extern int g_subprocess_get_successful(W);
extern char *g_file_get_uri(W), *g_file_get_path(W); extern int g_file_trash(W, W, void **), g_app_info_launch_default_for_uri(const char *, W, void **);
extern W g_file_monitor_directory(W, int, W, void **); extern int g_file_monitor_cancel(W);
extern void *g_date_time_new_from_unix_local(long long); extern char *g_date_time_format(void *, const char *); extern void g_date_time_unref(void *);
extern W gnome_desktop_thumbnail_factory_new(int), gnome_desktop_thumbnail_factory_generate_thumbnail_finish(W, W, void **);
extern char *gnome_desktop_thumbnail_factory_lookup(W, const char *, long);
extern void gnome_desktop_thumbnail_factory_generate_thumbnail_async(W, const char *, const char *, W, void (*)(W, W, void *), void *);
extern void gnome_desktop_thumbnail_factory_save_thumbnail_async(W, W, const char *, long, W, void (*)(W, W, void *), void *);
extern int gnome_desktop_thumbnail_factory_save_thumbnail_finish(W, W, void **);
extern W gdk_display_get_default(void), gdk_display_get_monitors(W); extern void gdk_monitor_get_geometry(W, void *);
extern const char *gdk_monitor_get_connector(W), *gdk_monitor_get_description(W); extern double gdk_monitor_get_scale(W);
extern W gtk_flow_box_new(void), gtk_flow_box_child_new(void); extern void gtk_flow_box_append(W, W), gtk_flow_box_remove_all(W), gtk_flow_box_child_set_child(W, W);
extern W gtk_overlay_new(void); extern void gtk_overlay_set_child(W, W), gtk_overlay_add_overlay(W, W);
extern W gtk_picture_new(void); extern void gtk_picture_set_filename(W, const char *), gtk_picture_set_content_fit(W, int);
extern W gtk_progress_bar_new(void); extern void gtk_progress_bar_set_fraction(W, double);
extern W gtk_toggle_button_new(void); extern int gtk_toggle_button_get_active(W), gtk_widget_is_ancestor(W, W);
extern void gtk_widget_set_sensitive(W, int), gtk_widget_set_halign(W, int), gtk_widget_remove_css_class(W, const char *);
extern W gtk_file_dialog_new(void), gtk_file_dialog_select_folder_finish(W, W, void **), gtk_widget_get_root(W), gtk_widget_get_native(W), gtk_native_get_surface(W);
extern void gtk_file_dialog_select_folder(W, W, W, void (*)(W, W, void *), void *);
extern void adw_preferences_group_set_header_suffix(W, W), adw_alert_dialog_set_body(W, const char *); extern int adw_dialog_close(W);
extern W gtk_event_controller_key_new(void); extern unsigned gtk_accelerator_get_default_mod_mask(void), gdk_keyval_to_lower(unsigned);
extern int gtk_accelerator_parse(const char *, unsigned *, unsigned *), gtk_accelerator_valid(unsigned, unsigned);
extern char *gtk_accelerator_name(unsigned, unsigned), *gtk_accelerator_get_label(unsigned, unsigned);
extern void gdk_toplevel_inhibit_system_shortcuts(W, W), gdk_toplevel_restore_system_shortcuts(W);      /* they pass by pharos-apps.c */

/* PharOS Connect */
extern W gtk_fixed_new(void), gtk_gesture_drag_new(void); extern void gtk_fixed_put(W, W, double, double), gtk_fixed_move(W, W, double, double), gtk_fixed_remove(W, W);
extern void gtk_widget_set_vexpand(W, int);

#define ON(object, signal, f, data) g_signal_connect_data(object, signal, (void (*)(void))(f), data, NULL, 0)
#define AFTER(object, signal, f, data) g_signal_connect_data(object, signal, (void (*)(void))(f), data, NULL, 1)

/* ours come from the same file as those of the desktop */
#define T(text) dgettext("pharos-desktop", text)

/* shared by the parts, invisible to the programs */
#define OURS __attribute__((visibility("hidden")))
OURS W row_like(const char *title, const char *icon);
OURS W above(W, const char *type);
OURS void open_dpi(W from);
OURS W replay_page(void), privacy_page(void), connect_page(void);
OURS void sound_page(W panel, W page);
/* pieces.c */
OURS W group(W page, const char *title, const char *about), line(W group, const char *title, const char *about), dim(W row);
OURS W icon_button(const char *icon, const char *name, void *f, void *data), choice(W group, const char *title, const char *const *names, void *f, void *data);
OURS W app_of(const char *id);
OURS W framed(W page, const char *title);
OURS void app_picture(W row, W app), push_page(W from, W page, const char *title);
OURS void choose_app(W from, const char *recent, int (*listed)(void *, const char *), void (*picked)(void *, const char *), void *data);
/* our settings: none if this computer does not know them */
OURS W settings_of(const char *schema);
OURS void calm(W widget);
OURS W toggle_for(W settings, const char *key, W group, const char *title, const char *about), level_for(W settings, const char *key, W group, const char *title, double from, double to, double step, const char *unit);
OURS W choice_for(W settings, const char *key, W group, const char *title, const char *const *values, const char *const *names);
OURS void when_changed(W settings, const char *key, void *f, W page);
/* a list of apps in a setting: with styles (a{ss}) or without (as) */
OURS void apps_for(W settings, const char *key, W group, int styles);
OURS extern const char *const STYLE[]; OURS const char *const *style_names(void);
/* what sound.lua keeps (sound.c) */
typedef struct Ear Ear;
OURS Ear *ear_open(void (*said)(void *, const char *key, const char *value), void *data);
OURS void ear_close(Ear *);
