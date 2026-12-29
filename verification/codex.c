#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <termios.h>
#include <unistd.h>

int main(int argc, char **argv) {
  for (int index = 1; index < argc; index++) {
    if (strcmp(argv[index], "--version") == 0) {
      puts("codex-cli 0.150.0");
      return 0;
    }
    if (strcmp(argv[index], "app-server") == 0) {
      const char *fixture = getenv("FIXTURE_CODEX_PROTOCOL");
      if (fixture == NULL || fixture[0] != '/') return 1;
      argv[0] = (char *)fixture;
      execv(fixture, argv);
      return 1;
    }
  }

  struct termios original;
  if (tcgetattr(STDIN_FILENO, &original) != 0 ||
      tcgetpgrp(STDIN_FILENO) != getpgrp()) return 2;
  struct termios raw = original;
  cfmakeraw(&raw);
  if (tcsetattr(STDIN_FILENO, TCSANOW, &raw) != 0) return 3;
  static const char announcement[] = "Fixture Codex raw foreground\r\n";
  if (write(STDOUT_FILENO, announcement, sizeof(announcement) - 1) < 0) return 4;
  char input;
  while (read(STDIN_FILENO, &input, 1) == 1 && input != 3 && input != 4) {}
  tcsetattr(STDIN_FILENO, TCSANOW, &original);
  return 0;
}
