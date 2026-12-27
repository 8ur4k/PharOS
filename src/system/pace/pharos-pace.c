// Keeps a computer that gets too hot from being slowed down hard. Left to itself it runs at full power until its
// processor or, on a Mac, its firmware pulls the brake, and then everything stutters for minutes. This program sees the
// brake coming and saves where nobody notices it: the processor no longer runs at its highest speeds for work that can
// wait, a graphics card of AMD that has little to do leaves out the steps that cost the most, and the desktop draws its glass more simply.
// The first two it also does while it is still cool, as soon as light work goes on and on, such as a video call:
// otherwise the processor runs at its highest speed for a little drawing and uses many times the power.
// When the computer has been calm for a while, everything is as before.
//   pharos-pace        looks after the computer until it is stopped, or ends at once where there is nothing to do
//   pharos-pace back   puts everything back
// While it is too hot, there is the file /run/pharos-pace/strained; the desktop looks at it.
#define _GNU_SOURCE
#include <glob.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#define LOOK 3         // seconds between two looks
#define FOLLOW 12.0    // seconds in which the heat follows most of a change; a processor jumps to 100 degrees and back
#define NEAR 12        // degrees below the limit from which on it is too hot
#define CALM 20        // degrees below the limit at which it is over; some computers never get much colder
#define LASTING 15     // seconds it has to be hot: a short piece of work should be done quickly
#define PATIENCE 20    // seconds it has to be calm
#define WORK 0.5       // so many busy cores are light work and not just a computer that waits
#define CARD_LESS 3    // so many of its upper steps a card leaves out
#define BUSY 80        // percent from which on what a card may do is too little
#define BUSY_FOLLOW 6.0
#define SIGN "/run/pharos-pace/strained"
#define PREFERENCES "/sys/devices/system/cpu/cpufreq/policy*/energy_performance_preference"
#define CARDS "/sys/class/drm/card*/device/power_dpm_force_performance_level"

static int read_text(const char *path, char *text, int size) {
  FILE *f = fopen(path, "re");
  if (!f) return 0;
  int ok = fgets(text, size, f) != NULL;
  fclose(f);
  if (ok) text[strcspn(text, "\n")] = 0;
  return ok;
}
static double read_number(const char *path) {
  char text[32];
  return read_text(path, text, sizeof text) ? atof(text) : 0;
}
static void write_text(const char *path, const char *text) {
  FILE *f = fopen(path, "we");
  if (!f) { perror(path); return; }
  fputs(text, f);
  if (fclose(f)) perror(path);
}

// How far each part is from being slowed down. Files that a computer does not have stay empty.
static char heat_now[300], slowed_time[] = "/sys/devices/system/cpu/cpu0/thermal_throttle/package_throttle_total_time_ms";
static double limit;
static struct { char brake[300], target[300], used[300]; } loops[8];   // a Mac limits the power of each group of parts
static int loop_count;

static void find_sensors(void) {
  glob_t all;
  if (glob("/sys/class/hwmon/hwmon*/name", 0, NULL, &all)) return;
  for (size_t i = 0; i < all.gl_pathc; i++) {
    char name[64], path[300], text[128];
    const int length = (int)(strlen(all.gl_pathv[i]) - strlen("name"));
    if (!read_text(all.gl_pathv[i], name, sizeof name)) continue;
    if (!strcmp(name, "coretemp") || !strcmp(name, "k10temp")) {
      snprintf(heat_now, sizeof heat_now, "%.*stemp1_input", length, all.gl_pathv[i]);
      snprintf(path, sizeof path, "%.*stemp1_crit", length, all.gl_pathv[i]);
      limit = read_number(path) / 1000;
      if (limit < 60 || limit > 115) limit = 95;    // processors of AMD do not tell
    }
    if (strcmp(name, "macsmc_hwmon")) continue;
    // labels end with the name Apple gives: "Heatpipe Throttle (PZ0T)", E is the target, F what is used
    for (int n = 1; n < 128; n++) {
      char *key;
      snprintf(path, sizeof path, "%.*spower%d_label", length, all.gl_pathv[i], n);
      if (!read_text(path, text, sizeof text)) break;
      if (!(key = strstr(text, "(PZ")) || key[3] < '0' || key[3] > '7') continue;
      const int loop = key[3] - '0';
      char *place = key[4] == 'T' ? loops[loop].brake : key[4] == 'E' ? loops[loop].target : key[4] == 'F' ? loops[loop].used : NULL;
      if (place) snprintf(place, sizeof loops->brake, "%.*spower%d_input", length, all.gl_pathv[i], n);
      if (loop >= loop_count) loop_count = loop + 1;
    }
  }
  globfree(&all);
}

// a file beside the one that says who decides about the speed of a card
static const char *beside(const char *level, const char *name) {
  static char path[300];
  snprintf(path, sizeof path, "%.*s%s", (int)(strlen(level) - strlen("power_dpm_force_performance_level")), level, name);
  return path;
}
static int awake(const char *level) {    // a sleeping card would wake up for our questions
  char text[16];
  return read_text(beside(level, "power/runtime_status"), text, sizeof text) && !strcmp(text, "active");
}
static double busiest;
static void ask_card(const char *level, int hold) {
  (void)hold;
  if (awake(level)) busiest = fmax(busiest, read_number(beside(level, "gpu_busy_percent")));
}
// FREE, SPARING: without the upper steps of its clock, LOWEST: its lowest step; both with the slow memory. The lowest
// saves by far the most.
enum { FREE, SPARING, LOWEST };
static int held;
static void hold_card(const char *level, int hold) {
  char text[64], steps[64] = "";
  if (!read_text(level, text, sizeof text) || strcmp(text, held ? "manual" : "auto")) return;   // somebody else decides
  if (!hold) { write_text(level, "auto"); return; }
  FILE *f = awake(level) ? fopen(beside(level, "pp_dpm_sclk"), "re") : NULL;
  if (!f) return;
  int count = 0;
  while (fgets(text, sizeof text, f)) count++;
  fclose(f);
  if (count < 6) return;       // newer cards name only the ends of their range
  const int most = hold == LOWEST ? 1 : count - CARD_LESS;
  for (int i = 0; i < most; i++) snprintf(steps + strlen(steps), sizeof steps - strlen(steps), "%d ", i);
  write_text(level, "manual");
  write_text(beside(level, "pp_dpm_sclk"), steps);
  write_text(beside(level, "pp_dpm_mclk"), "0");
}

static void each(const char *pattern, void (*what)(const char *, int), int hold) {
  glob_t all;
  if (glob(pattern, 0, NULL, &all)) return;
  for (size_t i = 0; i < all.gl_pathc; i++) what(all.gl_pathv[i], hold);
  globfree(&all);
}
// "Low Power" and "Performance" use other words and stay as they were chosen
static void hold_processor(const char *path, int hold) {
  char text[64];
  if (read_text(path, text, sizeof text) && !strcmp(text, hold ? "balance_performance" : "balance_power"))
    write_text(path, hold ? "balance_power" : "balance_performance");
}
// STEADY: light work goes on and on, STRAINED: too hot
enum { AT_EASE, STEADY, STRAINED };
static void save(int hold) {
  if (hold == STRAINED) write_text(SIGN, ""); else unlink(SIGN);
  // on battery the system itself has chosen the sparing word
  char profile[64] = "";
  read_text("/etc/tuned/active_profile", profile, sizeof profile);
  if (hold || !strstr(profile, "battery")) each(PREFERENCES, hold_processor, hold);
  if (hold) return;
  each(CARDS, hold_card, FREE);
  held = FREE;
}
// how many cores were busy on average since the last call
static double working(void) {
  static double before_busy, before_all;
  double t[8] = {0}, all = 0;
  FILE *f = fopen("/proc/stat", "re");
  if (!f) return 0;
  if (fscanf(f, "cpu %lf %lf %lf %lf %lf %lf %lf %lf", t, t + 1, t + 2, t + 3, t + 4, t + 5, t + 6, t + 7) != 8) t[0] = 0;
  fclose(f);
  for (int i = 0; i < 8; i++) all += t[i];
  const double busy = all - t[3] - t[4], share = all > before_all ? (busy - before_busy) / (all - before_all) : 0;
  before_busy = busy; before_all = all;
  return share * sysconf(_SC_NPROCESSORS_ONLN);
}

int main(int argc, char **argv) {
  if (argc > 1 && !strcmp(argv[1], "back")) { held = SPARING; save(AT_EASE); return 0; }
  // while the computer starts, the drivers can come later than this program, on a Mac the one for its firmware last
  const int mac = !access("/sys/bus/acpi/devices/APP0001:00", F_OK);
  for (int i = 0; i < 20; i++) {
    find_sensors();
    if (*heat_now && (loop_count || !mac)) break;
    sleep(LOOK);
  }
  if (!*heat_now) return 0;

  double heat = read_number(heat_now) / 1000, slowed = read_number(slowed_time);
  const double cores = sysconf(_SC_NPROCESSORS_ONLN);
  double busy = 0, work = working();
  int state = access(SIGN, F_OK) ? AT_EASE : STRAINED, hot = 0, calm = 0, steady = 0, idle = 0, enough = LOWEST, pause = LOOK;
  for (;;) {
    sleep(pause);
    const double now = read_number(heat_now) / 1000, longer = read_number(slowed_time);
    heat += (now - heat) * fmin(1, pause / FOLLOW);
    const int near = heat > limit - NEAR || longer - slowed > pause * 100;
    int far = heat < limit - CALM && longer == slowed;
    slowed = longer;
    int brake = 0;
    for (int i = 0; i < loop_count; i++) {
      const double target = read_number(loops[i].target), used = read_number(loops[i].used);
      if (!*loops[i].brake || !*loops[i].target || !*loops[i].used || target <= 0) continue;
      const int braked = read_number(loops[i].brake) > 0;
      brake |= braked || used > target * 0.8;
      far &= !braked && used < target * 0.6;
    }
    // the firmware of a Mac does not let go for minutes, so that comes first
    hot = brake ? LASTING : near ? hot + pause : 0;
    calm = far ? calm + pause : 0;
    // more than half of the cores: somebody waits for heavy work, which should be done quickly while it is cool
    work = working();
    steady = work > WORK && work < cores / 2 ? steady + pause : 0;
    idle = work < WORK / 2 ? idle + pause : 0;
    const int before = state;
    if (state < STRAINED && hot >= LASTING) { state = STRAINED; calm = 0; enough = LOWEST; }
    else if (state == STRAINED && calm >= PATIENCE) { state = STEADY; enough = SPARING; idle = 0; }
    else if (state == AT_EASE && steady >= LASTING) { state = STEADY; enough = SPARING; idle = 0; }
    else if (state == STEADY && (idle >= PATIENCE || work >= cores / 2)) { state = AT_EASE; steady = 0; }
    if (state != before) { if (state > before) busy = -1; save(state); }
    if (state) {
      // a game needs the whole card, also when it is hot; what was too little once is not tried again until all is calm
      busiest = 0;
      each(CARDS, ask_card, 0);
      busy = busy < 0 ? busiest : busy + (busiest - busy) * fmin(1, pause / BUSY_FOLLOW);
      if (held == LOWEST && busy > BUSY) enough = SPARING;
      const int hold = busy > (held ? BUSY : BUSY / 2) && held < LOWEST ? FREE : enough;
      if (hold != held) { each(CARDS, hold_card, hold); held = hold; busy = BUSY / 2; }
    }
    pause = state || !far || work > WORK ? LOOK : 2 * LOOK;
  }
}
