// Fans of Macs with a T2 chip. Every part that gets hot has a temperature it may have; the further the warmest of them
// is above its own, the faster the fans turn. Heat is followed slowly: a processor jumps to 100 degrees and back within
// seconds, and nobody should hear that. The speed itself moves in small steps only, never at once.
//   pharos-fans        steers the fans until it is stopped
//   pharos-fans auto   gives them back to the Mac
// The control centre speaks to it through /run/pharos-fans/socket while it is open. It is told, at each change,
//   fan 1 30 30             automatic, percent now, percent the heat asks for
//   part memory 47 55 55 30 TM0P=47   degrees now, degrees to keep, the most that may be chosen, how many further are
//                           too hot, and each of its sensors with a name
//   targets 1               every part keeps to the most that may be chosen
// and says "speed 50", "speed auto", "target memory 45", "targets auto" or "targets own". A speed chosen by hand holds
// until the next start, chosen temperatures for good. The Mac protects itself by slowing down when it gets too hot.
#define _GNU_SOURCE
#include <glob.h>
#include <math.h>
#include <poll.h>
#include <stdio.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <time.h>
#include <unistd.h>

#define COLDEST 20
#define WARMING 15   // seconds in which the fans follow most of a change
#define COOLING 30
// how much of the whole way the speed may move in a second
#define FASTER 0.03
#define SLOWER 0.02
#define BY_HAND 0.25
#define STEP 0.1     // seconds between two steps
#define DOOR "/run/pharos-fans/socket"
#define KEPT "/var/lib/pharos-fans/targets"
#define GUESTS 8

// "most": up to here the slowest speed, "way" degrees further the fastest. The sensors are named as Apple names them; a
// part is as warm as the warmest of its own, and a Mac without any of them does not have the part.
static struct Part {
  const char *id;
  int most, way;
  const char *sensors;
  struct { char path[256], name[5]; int now; } found[6];
  int count, target, now;
  double heat;
} parts[] = {
  {"processor", 60, 35, ""},                       // coretemp, on every Mac
  {"graphics", 60, 35, "TGDD TGDF TG0D TG1D"},     // and amdgpu
  {"heatsink", 45, 30, "Th1H Th2H"},
  {"power", 60, 35, "TGVP TCVP"},
  {"memory", 55, 30, "TM0P TM1P"},
  {"board", 58, 32, "Tm0P TPCD"},
  {"thunderbolt", 58, 27, "TTLD TTRD"},
  {"storage", 50, 25, "TH0X TH1X"},
  {"wireless", 58, 27, "TW0P"},
  {"speakers", 55, 25, "TaLC TaRC"},
  {"top", 37, 10, "Ts1S"},                         // the case above and below the keyboard
  {"bottom", 38, 10, "Ts0S"},
  {"palm", 35, 10, "Ts0P Ts1P Ts2S"},
  {"battery", 37, 10, "TB0T TB1T TB2T"},
};
#define PARTS (int)(sizeof parts / sizeof *parts)
enum { PROCESSOR, GRAPHICS };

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

static void add_sensor(struct Part *part, const char *folder, const char *file, const char *name) {
  if (part->count == 6) return;
  snprintf(part->found[part->count].name, sizeof part->found->name, "%s", name);
  snprintf(part->found[part->count++].path, sizeof part->found->path, "%s/%s", folder, file);
}
// labels end with the name Apple gives the sensor: "Memory Proximity Temperature (TM0P)"
static void find_sensors(const char *mac) {
  for (int n = 1;; n++) {
    char path[256], label[128] = "", input[32], *name;
    snprintf(path, sizeof path, "%s/temp%d_label", mac, n);
    FILE *f = fopen(path, "re");
    if (!f) return;
    if (fgets(label, sizeof label, f) && (name = strrchr(label, '(')) && strlen(name) >= 6) {
      name[5] = 0;
      snprintf(input, sizeof input, "temp%d_input", n);
      for (int i = 0; i < PARTS; i++) if (strstr(parts[i].sensors, name + 1)) add_sensor(&parts[i], mac, input, name + 1);
    }
    fclose(f);
  }
}
// a sensor that is not there or asleep says nothing, zero or nonsense
static int warmest(struct Part *part) {
  int most = 0;
  for (int i = 0; i < part->count; i++) {
    long value;
    int now = part->found[i].now = read_number(part->found[i].path, &value) && value > 0 && value < 130000 ? (int)lround(value / 1000.0) : 0;
    if (now > most) most = now;
  }
  return most;
}

// A Mac allows each group of its parts so much power, less and less while its case is warm. Once a group uses more, the
// Mac slows itself down hard and does not let go for minutes. So the fans turn faster the closer it comes: from half of
// what is allowed on, and at full speed at nine tenths. The labels end with Apple's names: "Heatpipe Target (PZ0E)",
// F is what is used and T how hard it brakes.
static struct { char allowed[256], used[256], brake[256]; } groups[8];
static void find_groups(const char *mac) {
  for (int n = 1;; n++) {
    char path[256], label[128] = "", *name;
    snprintf(path, sizeof path, "%s/power%d_label", mac, n);
    FILE *f = fopen(path, "re");
    if (!f) return;
    if (fgets(label, sizeof label, f) && (name = strstr(label, "(PZ")) && name[3] >= '0' && name[3] <= '7') {
      const int i = name[3] - '0';
      char *place = name[4] == 'E' ? groups[i].allowed : name[4] == 'F' ? groups[i].used : name[4] == 'T' ? groups[i].brake : NULL;
      if (place) snprintf(place, sizeof groups->brake, "%s/power%d_input", mac, n);
    }
    fclose(f);
  }
}
static double pressed(void) {
  double most = 0;
  for (int i = 0; i < 8; i++) {
    long allowed, used, brake;
    if (read_number(groups[i].brake, &brake) && brake > 0) return 1;
    if (read_number(groups[i].allowed, &allowed) && allowed > 0 && read_number(groups[i].used, &used))
      most = fmax(most, fmin(1, ((double)used / allowed - 0.5) / 0.4));
  }
  return most;
}

// 1: temperatures chosen by hand count; they stay remembered while they do not
static int own;
static void keep(void) {
  FILE *f = fopen(KEPT ".new", "we");
  if (!f) { perror(KEPT); return; }
  fprintf(f, "own %d\n", own);
  for (int i = 0; i < PARTS; i++) fprintf(f, "%s %d\n", parts[i].id, parts[i].target);
  if (fclose(f) || rename(KEPT ".new", KEPT)) perror(KEPT);
}
// colder than usual as much as one likes, never warmer
static void aim(const char *id, int degrees) {
  for (int i = 0; i < PARTS; i++)
    if (!strcmp(parts[i].id, id)) parts[i].target = degrees < COLDEST ? COLDEST : degrees > parts[i].most ? parts[i].most : degrees;
}
static void remember(void) {
  char id[16];
  int value;
  for (int i = 0; i < PARTS; i++) parts[i].target = parts[i].most;
  FILE *f = fopen(KEPT, "re");
  if (!f) return;
  while (fscanf(f, "%15s %d", id, &value) == 2) if (!strcmp(id, "own")) own = value; else aim(id, value);
  fclose(f);
}
static int target(const struct Part *part) { return own ? part->target : part->most; }

static double clock_now(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return t.tv_sec + t.tv_nsec / 1e9;
}
static double towards(double from, double to, double up, double down) {
  return to > from ? fmin(to, from + up) : fmax(to, from - down);
}
static int open_door(void) {
  struct sockaddr_un address = {.sun_family = AF_UNIX, .sun_path = DOOR};
  int door = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC | SOCK_NONBLOCK, 0);
  if (door < 0 || bind(door, (struct sockaddr *)&address, sizeof address) || chmod(DOOR, 0666) || listen(door, GUESTS)) {
    perror(DOOR);
    return -1;
  }
  return door;
}

int main(int argc, char **argv) {
  char mac[200], chip[200], path[256];
  struct { char target[256]; long min, max, now; } fans[8];
  int count = 0;

  if (!find_chip("macsmc_hwmon", mac, sizeof mac)) { fprintf(stderr, "no fans of a Mac found\n"); return 1; }
  for (; count < 8; count++) {
    snprintf(path, sizeof path, "%s/fan%d_min", mac, count + 1);
    if (!read_number(path, &fans[count].min)) break;
    snprintf(path, sizeof path, "%s/fan%d_max", mac, count + 1);
    if (!read_number(path, &fans[count].max) || fans[count].max <= fans[count].min) break;
    snprintf(fans[count].target, sizeof fans[count].target, "%s/fan%d_target", mac, count + 1);
    fans[count].now = 0;
  }
  if (argc > 1 && !strcmp(argv[1], "auto")) {
    int ok = 1;
    for (int i = 0; i < count; i++) ok &= write_number(fans[i].target, 0);
    return !ok;
  }

  if (!count || !find_chip("coretemp", chip, sizeof chip)) { fprintf(stderr, "no fan or no processor sensor found\n"); return 1; }
  add_sensor(&parts[PROCESSOR], chip, "temp1_input", "");
  find_sensors(mac);
  find_groups(mac);
  remember();
  if (!write_number("/sys/module/macsmc_hwmon/parameters/fan_control", 1)) return 1;

  // every level is a part of the way from the slowest speed to the fastest; it starts where the fans are
  long turning = fans[0].min;
  snprintf(path, sizeof path, "%s/fan1_input", mac);
  read_number(path, &turning);
  double level = fmin(1, fmax(0, (double)(turning - fans[0].min) / (fans[0].max - fans[0].min)));
  double automatic = level, wanted = level, chosen = -1;
  double start = clock_now(), last = start, look = start, looked = start - 1;
  double pressure = 0;
  double stale = 0;   // when the chosen temperatures have to be written down
  int card = 0, moving = 0;

  struct pollfd ears[1 + GUESTS];
  struct { char said[64]; size_t length; char told[PARTS + 2][96]; } guests[GUESTS];
  for (int i = 0; i <= GUESTS; i++) ears[i] = (struct pollfd){.fd = -1, .events = POLLIN};
  ears[0].fd = open_door();   // without it the fans still follow the heat

  for (;;) {
    double now = clock_now();
    if (now >= look) {
      // reading the sensors is what costs; while the fans stay as they are and nobody watches, seldom is enough
      int watched = 0;
      for (int i = 0; i < GUESTS; i++) watched |= ears[1 + i].fd >= 0;
      look = now + (moving || watched || !card && now - start < 60 ? 1 : 3);
      double since = now - looked;
      looked = now;
      if (stale && now >= stale) { stale = 0; keep(); }
      // while the computer starts, the driver of the card can come later than this program
      if (!card && now - start < 60 && find_chip("amdgpu", chip, sizeof chip)) { card = 1; add_sensor(&parts[GRAPHICS], chip, "temp1_input", ""); }
      double part = 0;
      for (int i = 0; i < PARTS; i++) {
        struct Part *p = &parts[i];
        p->now = warmest(p);
        if (i == PROCESSOR && !p->now) { fprintf(stderr, "the processor sensor does not answer\n"); return 1; }
        p->heat = p->heat && p->now ? p->heat + (p->now - p->heat) * fmin(1, since / (p->now > p->heat ? WARMING : COOLING)) : p->now;
        part = fmax(part, fmin(1, (p->heat - target(p)) / p->way));
      }
      const double now_pressed = pressed();
      pressure += (now_pressed - pressure) * fmin(1, since / (now_pressed > pressure ? WARMING : COOLING));
      part = fmax(part * part, pressure);
      // differences below one percent cannot be heard
      if (fabs(part - wanted) >= 0.01 || part == 0 || part == 1) wanted = part;
    }

    double passed = fmin(now - last, STEP);
    last = now;
    automatic = towards(automatic, wanted, FASTER * passed, SLOWER * passed);
    level = towards(level, chosen < 0 ? automatic : chosen, BY_HAND * passed, BY_HAND * passed);
    for (int i = 0; i < count; i++) {
      long speed = fans[i].min + lround(level * (fans[i].max - fans[i].min));
      if (speed == fans[i].now) continue;
      if (!write_number(fans[i].target, speed)) return 1;
      fans[i].now = speed;
    }

    for (int n = 0; n < PARTS + 2; n++) {
      char line[96];
      int size;
      if (!n) size = snprintf(line, sizeof line, "fan %d %ld %ld\n", chosen < 0, lround((chosen < 0 ? level : chosen) * 100), lround(wanted * 100));
      else if (n == 1) size = snprintf(line, sizeof line, "targets %d\n", !own);
      else {
        const struct Part *p = &parts[n - 2];
        if (!p->now) continue;
        size = snprintf(line, sizeof line, "part %s %d %d %d %d", p->id, p->now, p->target, p->most, p->way);
        for (int i = 0; i < p->count; i++)
          if (*p->found[i].name && p->found[i].now) size += snprintf(line + size, sizeof line - size, " %s=%d", p->found[i].name, p->found[i].now);
        size += snprintf(line + size, sizeof line - size, "\n");
      }
      for (int i = 0; i < GUESTS; i++) {
        if (ears[1 + i].fd < 0 || !strcmp(line, guests[i].told[n])) continue;
        if (send(ears[1 + i].fd, line, size, MSG_NOSIGNAL | MSG_DONTWAIT) == size) strcpy(guests[i].told[n], line);
      }
    }

    moving = automatic != wanted || level != (chosen < 0 ? automatic : chosen);
    double rest = look - clock_now();
    if (moving) rest = fmin(rest, STEP);
    if (poll(ears, 1 + GUESTS, rest > 0 ? (int)ceil(rest * 1000) : 0) <= 0) continue;
    for (int i = 0; i < GUESTS; i++) {
      if (!ears[1 + i].revents) continue;
      char *said = guests[i].said, *end;
      ssize_t got = recv(ears[1 + i].fd, said + guests[i].length, sizeof guests[i].said - 1 - guests[i].length, MSG_DONTWAIT);
      if (got <= 0) { close(ears[1 + i].fd); ears[1 + i].fd = -1; continue; }
      said[guests[i].length += got] = 0;
      while ((end = strchr(said, '\n'))) {
        *end = 0;
        char id[16];
        int number;
        if (!strcmp(said, "speed auto")) chosen = -1;
        else if (sscanf(said, "speed %d", &number) == 1) chosen = fmin(100, fmax(0, number)) / 100;
        else {
          if (!strcmp(said, "targets auto")) own = 0;
          else if (!strcmp(said, "targets own")) own = 1;
          else if (sscanf(said, "target %15s %d", id, &number) == 2) aim(id, number);
          stale = now + 1;    // a handle that is being moved is written down once
        }
        memmove(said, end + 1, strlen(end + 1) + 1);
      }
      guests[i].length = strlen(said);
    }
    if (ears[0].revents) {
      int guest = accept4(ears[0].fd, NULL, NULL, SOCK_CLOEXEC | SOCK_NONBLOCK), i = 0;
      while (i < GUESTS && ears[1 + i].fd >= 0) i++;
      if (i == GUESTS) close(guest);
      else if (guest >= 0) { look = 0; ears[1 + i].fd = guest; guests[i].length = 0; memset(guests[i].told, 0, sizeof guests[i].told); }
    }
  }
}
