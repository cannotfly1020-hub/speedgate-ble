#include "config.h"
#include "timing_engine.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

namespace {

TimingEngine gEngine;
bool gBeam = false;

void drain() {
  while (gEngine.consumeSound() != SoundCue::None) {
  }
}

const char *resultName(GateResult result) {
  switch (result) {
    case GateResult::Started:
      return "started";
    case GateResult::Finished:
      return "finished";
    case GateResult::FalseStart:
      return "foul";
    case GateResult::Ignored:
      return "ignored";
  }
  return "ignored";
}

void printState(int64_t nowUs) {
  char buf[4096];
  const size_t n = gEngine.writeStateJson(buf, sizeof(buf), nowUs, gBeam, cfg::kApSsid, cfg::kFirmwareVersion);
  if (n == 0) {
    printf("ERR state\n");
    return;
  }
  printf("%s\n", buf);
}

bool parseUs(const char *text, int64_t &out) {
  if (text == nullptr || text[0] == '\0') return false;
  char *end = nullptr;
  const long long value = strtoll(text, &end, 10);
  if (end == text || *end != '\0') return false;
  out = static_cast<int64_t>(value);
  return true;
}

void trimEnd(char *text) {
  size_t n = strlen(text);
  while (n > 0 && (text[n - 1] == '\n' || text[n - 1] == '\r' || text[n - 1] == ' ' || text[n - 1] == '\t')) {
    text[--n] = '\0';
  }
}

}  // namespace

int main() {
  setvbuf(stdout, nullptr, _IONBF, 0);
  char line[160];
  while (fgets(line, sizeof(line), stdin) != nullptr) {
    trimEnd(line);
    if (line[0] == '\0') {
      printf("ERR empty\n");
      continue;
    }
    char *arg = strchr(line, ' ');
    if (arg != nullptr) {
      *arg = '\0';
      arg++;
      while (*arg == ' ') arg++;
    } else {
      arg = const_cast<char *>("");
    }
    const char *cmd = line;

    if (strcmp(cmd, "quit") == 0) {
      printf("OK\n");
      break;
    }
    if (strcmp(cmd, "help") == 0) {
      printf("OK\n");
      continue;
    }
    if (strcmp(cmd, "mode") == 0) {
      RunMode mode;
      if (strcmp(arg, "dash") == 0) {
        mode = RunMode::DashCue;
      } else if (strcmp(arg, "shuttle") == 0) {
        mode = RunMode::Shuttle;
      } else {
        printf("ERR mode\n");
        continue;
      }
      if (!gEngine.setMode(mode)) {
        printf("ERR busy\n");
      } else {
        printf("OK\n");
      }
      drain();
      continue;
    }
    if (strcmp(cmd, "level") == 0) {
      if (strcmp(arg, "0") == 0) {
        gBeam = false;
      } else if (strcmp(arg, "1") == 0) {
        gBeam = true;
      } else {
        printf("ERR level\n");
        continue;
      }
      printf("OK\n");
      continue;
    }
    if (strcmp(cmd, "clear") == 0) {
      gEngine.clearRecords();
      drain();
      printf("OK\n");
      continue;
    }

    int64_t t = 0;
    const bool timed = strcmp(cmd, "start") == 0 || strcmp(cmd, "abort") == 0 || strcmp(cmd, "beam") == 0 ||
                       strcmp(cmd, "tick") == 0 || strcmp(cmd, "state") == 0 || strcmp(cmd, "sync") == 0;
    if (timed && !parseUs(arg, t)) {
      printf("ERR time\n");
      continue;
    }
    if (strcmp(cmd, "start") == 0) {
      if (!gEngine.start(t)) {
        printf("ERR busy\n");
      } else {
        printf("OK\n");
      }
      drain();
      continue;
    }
    if (strcmp(cmd, "abort") == 0) {
      gEngine.abort(t);
      drain();
      printf("OK\n");
      continue;
    }
    if (strcmp(cmd, "beam") == 0) {
      const GateResult result = gEngine.onGateBreak(kLocalGateId, t);
      drain();
      printf("OK %s\n", resultName(result));
      continue;
    }
    if (strcmp(cmd, "tick") == 0) {
      gEngine.tick(t);
      drain();
      printf("OK\n");
      continue;
    }
    if (strcmp(cmd, "state") == 0) {
      drain();
      printState(t);
      continue;
    }
    if (strcmp(cmd, "sync") == 0) {
      gEngine.tick(t);
      drain();
      printState(t);
      continue;
    }
    printf("ERR command\n");
  }
  return 0;
}
