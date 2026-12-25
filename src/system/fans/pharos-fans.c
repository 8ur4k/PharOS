// Fans of Macs with a T2 chip. The hotter of processor and graphics card decides, but its heat is followed slowly:
// a processor jumps to 100 degrees and back within seconds, and nobody should hear that. Only work that lasts makes
// the fans faster, step by step, and they calm down even more slowly.
//   pharos-fans        steers the fans until it is stopped
//   pharos-fans auto   gives them back to the Mac
#include <glob.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

#define QUIET 60.0   // up to here the slowest speed
#define FULL 95.0    // from here on the fastest
#define WARMING 15   // seconds in which the fans follow most of a change
#define COOLING 30

static int read_number(const char *path, long *value) {
  FILE *f = fopen(path, "re");
  if (!f) return 0;
  int ok = fscanf(f, "%ld", value) == 1;
  fclose(f);
  return ok;
}
static int write_number(const char *path, long value) {
  FILE *f = fopen(path, "we");
  if (!f) { perror(path); return 0; }
  fprintf(f, "%ld", value);
  if (fclose(f)) { perror(path); return 0; }
  return 1;
}
// the folder of a sensor chip; their numbers change from start to start
static int find_chip(const char *wanted, char *folder, size_t size) {
  glob_t all;
  int found = 0;
  if (glob("/sys/class/hwmon/hwmon*/name", 0, NULL, &all)) return 0;
  for (size_t i = 0; i < all.gl_pathc && !found; i++) {
    char name[64] = "";
    FILE *f = fopen(all.gl_pathv[i], "re");
    if (!f) continue;
    if (fscanf(f, "%63s", name) == 1 && !strcmp(name, wanted)) {
      snprintf(folder, size, "%.*s", (int)(strlen(all.gl_pathv[i]) - strlen("/name")), all.gl_pathv[i]);
      found = 1;
    }
    fclose(f);
  }
  globfree(&all);
  return found;
}

int main(int argc, char **argv) {
  char mac[200], chip[200], processor[256], graphics[256] = "", path[256];
  struct { char target[256]; long min, max, now; } fans[8];
  int count = 0;

  if (!find_chip("macsmc_hwmon", mac, sizeof mac)) { fprintf(stderr, "no fans of a Mac found\n"); return 1; }
  for (; count < 8; count++) {
    snprintf(path, sizeof path, "%s/fan%d_min", mac, count + 1);
    if (!read_number(path, &fans[count].min)) break;
    snprintf(path, sizeof path, "%s/fan%d_max", mac, count + 1);
    if (!read_number(path, &fans[count].max)) break;
    snprintf(fans[count].target, sizeof fans[count].target, "%s/fan%d_target", mac, count + 1);
    fans[count].now = 0;
  }
  if (argc > 1 && !strcmp(argv[1], "auto")) {
    int ok = 1;
    for (int i = 0; i < count; i++) ok &= write_number(fans[i].target, 0);
    return !ok;
  }

  if (!count || !find_chip("coretemp", chip, sizeof chip)) { fprintf(stderr, "no fan or no processor sensor found\n"); return 1; }
  snprintf(processor, sizeof processor, "%s/temp1_input", chip);
  if (!write_number("/sys/module/macsmc_hwmon/parameters/fan_control", 1)) return 1;

  double heat = 0;
  for (int second = 0;; second++, sleep(1)) {
    long hottest, card;
    if (!read_number(processor, &hottest)) { fprintf(stderr, "the processor sensor does not answer\n"); return 1; }
    // while the computer starts, the driver of the card can come later than this program; a card asleep does not answer
    if (second < 60 && !*graphics && find_chip("amdgpu", chip, sizeof chip)) snprintf(graphics, sizeof graphics, "%s/temp1_input", chip);
    if (*graphics && read_number(graphics, &card) && card > hottest) hottest = card;

    double t = hottest / 1000.0;
    heat = heat ? heat + (t - heat) / (t > heat ? WARMING : COOLING) : t;
    double part = heat <= QUIET ? 0 : heat >= FULL ? 1 : (heat - QUIET) / (FULL - QUIET);
    for (int i = 0; i < count; i++) {
      long range = fans[i].max - fans[i].min, speed = fans[i].min + (long)(part * part * range), change = speed - fans[i].now;
      // smaller steps cannot be heard
      if (change > -range / 100 && change < range / 100) continue;
      if (!write_number(fans[i].target, speed)) return 1;
      fans[i].now = speed;
    }
  }
}
