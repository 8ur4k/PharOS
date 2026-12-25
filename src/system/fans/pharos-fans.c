// Fans of Macs with a T2 chip. The further the hotter of processor and graphics card is above QUIET, the faster they
// turn. Its heat is followed slowly: a processor jumps to 100 degrees and back within seconds, and nobody should hear
// that. The speed itself moves in small steps only, never at once.
//   pharos-fans        steers the fans until it is stopped
//   pharos-fans auto   gives them back to the Mac
// The control centre speaks to it through /run/pharos-fans/socket while it is open. It is told "1 30 30" (automatic,
// percent now, percent the heat asks for) at each change, and says "speed 50" or "auto". A speed chosen by hand holds
// until the next start; the Mac protects itself by slowing down when it gets too hot.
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

#define QUIET 60.0   // up to here the slowest speed
#define FULL 95.0    // from here on the fastest
#define WARMING 15   // seconds in which the fans follow most of a change
#define COOLING 30
// how much of the whole way the speed may move in a second
#define FASTER 0.03
#define SLOWER 0.02
#define BY_HAND 0.25
#define STEP 0.1     // seconds between two steps
#define DOOR "/run/pharos-fans/socket"
#define GUESTS 4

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
  char mac[200], chip[200], processor[256], graphics[256] = "", path[256];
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
  snprintf(processor, sizeof processor, "%s/temp1_input", chip);
  if (!write_number("/sys/module/macsmc_hwmon/parameters/fan_control", 1)) return 1;

  // every level is a part of the way from the slowest speed to the fastest; it starts where the fans are
  long turning = fans[0].min;
  snprintf(path, sizeof path, "%s/fan1_input", mac);
  read_number(path, &turning);
  double level = fmin(1, fmax(0, (double)(turning - fans[0].min) / (fans[0].max - fans[0].min)));
  double automatic = level, wanted = level, chosen = -1, heat = 0;
  double start = clock_now(), last = start, look = start;

  struct pollfd ears[1 + GUESTS];
  struct { char said[64]; size_t length; char told[32]; } guests[GUESTS];
  for (int i = 0; i <= GUESTS; i++) ears[i] = (struct pollfd){.fd = -1, .events = POLLIN};
  ears[0].fd = open_door();   // without it the fans still follow the heat

  for (;;) {
    double now = clock_now();
    if (now >= look) {
      look = now + 1;
      long hottest, card;
      if (!read_number(processor, &hottest)) { fprintf(stderr, "the processor sensor does not answer\n"); return 1; }
      // while the computer starts, the driver of the card can come later than this program; a card asleep does not answer
      if (now - start < 60 && !*graphics && find_chip("amdgpu", chip, sizeof chip)) snprintf(graphics, sizeof graphics, "%s/temp1_input", chip);
      if (*graphics && read_number(graphics, &card) && card > hottest) hottest = card;
      double t = hottest / 1000.0;
      heat = heat ? heat + (t - heat) / (t > heat ? WARMING : COOLING) : t;
      double part = fmin(1, fmax(0, (heat - QUIET) / (FULL - QUIET)));
      part *= part;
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

    for (int i = 0; i < GUESTS; i++) {
      char line[32];
      int size = snprintf(line, sizeof line, "%d %ld %ld\n", chosen < 0, lround((chosen < 0 ? level : chosen) * 100), lround(wanted * 100));
      if (ears[1 + i].fd < 0 || !strcmp(line, guests[i].told)) continue;
      if (send(ears[1 + i].fd, line, size, MSG_NOSIGNAL | MSG_DONTWAIT) == size) strcpy(guests[i].told, line);
    }

    int moving = automatic != wanted || level != (chosen < 0 ? automatic : chosen);
    double rest = fmin(look - clock_now(), moving ? STEP : 1);
    if (poll(ears, 1 + GUESTS, rest > 0 ? (int)ceil(rest * 1000) : 0) <= 0) continue;
    for (int i = 0; i < GUESTS; i++) {
      if (!ears[1 + i].revents) continue;
      char *said = guests[i].said, *end;
      ssize_t got = recv(ears[1 + i].fd, said + guests[i].length, sizeof guests[i].said - 1 - guests[i].length, MSG_DONTWAIT);
      if (got <= 0) { close(ears[1 + i].fd); ears[1 + i].fd = -1; continue; }
      said[guests[i].length += got] = 0;
      while ((end = strchr(said, '\n'))) {
        *end = 0;
        long percent;
        if (!strcmp(said, "auto")) chosen = -1;
        else if (sscanf(said, "speed %ld", &percent) == 1) chosen = fmin(100, fmax(0, percent)) / 100;
        memmove(said, end + 1, strlen(end + 1) + 1);
      }
      guests[i].length = strlen(said);
    }
    if (ears[0].revents) {
      int guest = accept4(ears[0].fd, NULL, NULL, SOCK_CLOEXEC | SOCK_NONBLOCK), i = 0;
      while (i < GUESTS && ears[1 + i].fd >= 0) i++;
      if (i == GUESTS) close(guest);
      else if (guest >= 0) { ears[1 + i].fd = guest; guests[i].length = 0; *guests[i].told = 0; }
    }
  }
}
