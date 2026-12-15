#include "beam_debounce.h"
#include "storage.h"
#include "timing_engine.h"

#include <stdio.h>
#include <string.h>

#include <vector>

static int gFails = 0;

#define CHECK(cond)                                          \
  do {                                                       \
    if (!(cond)) {                                           \
      fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond); \
      gFails++;                                              \
    }                                                        \
  } while (0)

static std::vector<SoundCue> drain(TimingEngine &engine) {
  std::vector<SoundCue> out;
  for (;;) {
    const SoundCue cue = engine.consumeSound();
    if (cue == SoundCue::None) break;
    out.push_back(cue);
  }
  return out;
}

static void testDebounce() {
  int64_t edge = -1;
  BeamDebounce held(5000);
  held.reset(false);
  CHECK(!held.onLevel(false, 0, edge));
  CHECK(!held.poll(1000, edge));
  CHECK(!held.onLevel(true, 1000, edge));
  CHECK(!held.poll(5999, edge));
  CHECK(held.poll(6000, edge));
  CHECK(edge == 1000);
  CHECK(!held.poll(7000, edge));
  edge = -1;
  CHECK(!held.onLevel(false, 20000, edge));
  CHECK(edge == -1);

  BeamDebounce bounce(5000);
  bounce.reset(false);
  CHECK(!bounce.onLevel(true, 0, edge));
  CHECK(!bounce.onLevel(false, 2000, edge));
  CHECK(!bounce.onLevel(true, 2500, edge));
  CHECK(!bounce.poll(7499, edge));
  CHECK(bounce.poll(7500, edge));
  CHECK(edge == 2500);

  BeamDebounce late(5000);
  late.reset(false);
  edge = -1;
  CHECK(!late.onLevel(true, 100, edge));
  CHECK(late.onLevel(false, 20100, edge));
  CHECK(edge == 100);

  BeamDebounce twice(5000);
  twice.reset(false);
  CHECK(!twice.onLevel(true, 0, edge));
  CHECK(twice.poll(5000, edge));
  CHECK(edge == 0);
  edge = -1;
  CHECK(!twice.onLevel(false, 9000, edge));
  CHECK(edge == -1);
  CHECK(!twice.onLevel(true, 11000, edge));
  CHECK(twice.poll(16000, edge));
  CHECK(edge == 11000);
}

static void testDashTiming() {
  TimingEngine engine;
  CHECK(engine.start(1000));
  CHECK(engine.phase() == RunPhase::Countdown);
  CHECK(engine.countdownNumber(1000) == 3);
  CHECK(engine.countdownNumber(1000 + 999999) == 3);
  CHECK(engine.countdownNumber(1000 + 1000000) == 2);
  CHECK(engine.countdownNumber(1000 + 2000000) == 1);
  engine.tick(1000 + 3000000);
  CHECK(engine.phase() == RunPhase::Running);
  CHECK(engine.countdownNumber(1000 + 3000000) == 0);
  CHECK(engine.elapsedUs(1000 + 3000000) == 0);
  CHECK(engine.elapsedUs(1000 + 3000000 + 1500) == 1500);
  const int64_t go = 1000 + 3000000;
  CHECK(engine.onGateBreak(kLocalGateId, go + 4520000) == GateResult::Finished);
  CHECK(engine.elapsedUs(0) == 4520000);
  CHECK(engine.reason() == FinishReason::Passage);
  CHECK(engine.recordCount() == 1);
  CHECK(engine.record(0).id == 1);
  CHECK(engine.record(0).elapsedUs == 4520000);
  CHECK(engine.record(0).mode == static_cast<uint8_t>(RunMode::DashCue));
  CHECK(engine.record(0).reason == static_cast<uint8_t>(FinishReason::Passage));
  const auto sounds = drain(engine);
  CHECK(sounds.size() == 5);
  CHECK(sounds[0] == SoundCue::Tick);
  CHECK(sounds[1] == SoundCue::Tick);
  CHECK(sounds[2] == SoundCue::Tick);
  CHECK(sounds[3] == SoundCue::Go);
  CHECK(sounds[4] == SoundCue::Stop);
}

static void testDashJumpAndLateBeam() {
  TimingEngine jumped;
  CHECK(jumped.start(0));
  jumped.tick(3000000);
  CHECK(jumped.phase() == RunPhase::Running);
  const auto jumpSounds = drain(jumped);
  CHECK(jumpSounds.size() == 4);
  CHECK(jumpSounds[3] == SoundCue::Go);

  TimingEngine late;
  CHECK(late.start(0));
  CHECK(late.onGateBreak(kLocalGateId, 3500000) == GateResult::Finished);
  CHECK(late.elapsedUs(0) == 500000);
  late.tick(4000000);
  CHECK(late.phase() == RunPhase::Finished);
  CHECK(late.recordCount() == 1);
  const auto lateSounds = drain(late);
  CHECK(lateSounds.size() == 3);
  CHECK(lateSounds[0] == SoundCue::Tick);
  CHECK(lateSounds[1] == SoundCue::Go);
  CHECK(lateSounds[2] == SoundCue::Stop);
}

static void testStaleEdges() {
  TimingEngine dash;
  CHECK(dash.start(1000));
  CHECK(dash.onGateBreak(kLocalGateId, 500) == GateResult::Ignored);
  CHECK(dash.phase() == RunPhase::Countdown);

  TimingEngine lateFoul;
  CHECK(lateFoul.start(0));
  lateFoul.tick(3000000);
  CHECK(lateFoul.phase() == RunPhase::Running);
  CHECK(lateFoul.onGateBreak(kLocalGateId, 1500000) == GateResult::FalseStart);
  CHECK(lateFoul.phase() == RunPhase::Finished);
  CHECK(lateFoul.reason() == FinishReason::Foul);

  TimingEngine shuttle;
  CHECK(shuttle.setMode(RunMode::Shuttle));
  CHECK(shuttle.start(1000));
  CHECK(shuttle.onGateBreak(kLocalGateId, 500) == GateResult::Ignored);
  CHECK(shuttle.phase() == RunPhase::Armed);
  CHECK(shuttle.onGateBreak(kLocalGateId, 2000) == GateResult::Started);
}

static void testFoulAndExactGo() {
  TimingEngine early;
  CHECK(early.start(0));
  CHECK(early.onGateBreak(kLocalGateId, 2999999) == GateResult::FalseStart);
  early.tick(5000000);
  CHECK(early.phase() == RunPhase::Finished);
  CHECK(early.reason() == FinishReason::Foul);
  CHECK(early.elapsedUs(0) == 0);
  CHECK(early.recordCount() == 1);
  CHECK(early.record(0).elapsedUs == -1);
  CHECK(early.record(0).reason == static_cast<uint8_t>(FinishReason::Foul));
  const auto foulSounds = drain(early);
  CHECK(foulSounds.size() == 1);
  CHECK(foulSounds[0] == SoundCue::Foul);

  TimingEngine exact;
  CHECK(exact.start(0));
  CHECK(exact.onGateBreak(kLocalGateId, 3000000) == GateResult::Finished);
  CHECK(exact.elapsedUs(0) == 0);
  CHECK(exact.reason() == FinishReason::Passage);
}

static void testAbortTimeoutAndMode() {
  TimingEngine live;
  CHECK(live.start(0));
  CHECK(!live.start(10));
  CHECK(live.phase() == RunPhase::Countdown);
  live.abort(20);
  CHECK(live.phase() == RunPhase::Idle);
  CHECK(live.recordCount() == 0);
  const auto cancel = drain(live);
  CHECK(cancel.size() == 1);
  CHECK(cancel[0] == SoundCue::Cancel);

  TimingEngine done;
  CHECK(done.start(0));
  done.tick(3000000);
  CHECK(done.onGateBreak(kLocalGateId, 4000000) == GateResult::Finished);
  drain(done);
  done.abort(5000000);
  CHECK(done.phase() == RunPhase::Idle);
  CHECK(done.recordCount() == 1);
  CHECK(drain(done).empty());

  TimingConfig cfg;
  cfg.dashTimeoutUs = 5000000;
  TimingEngine timed(cfg);
  CHECK(timed.start(0));
  timed.tick(3000000);
  timed.tick(3000000 + 4999999);
  CHECK(timed.phase() == RunPhase::Running);
  timed.tick(3000000 + 5000000);
  CHECK(timed.phase() == RunPhase::Finished);
  CHECK(timed.reason() == FinishReason::Timeout);
  CHECK(timed.recordCount() == 0);

  TimingEngine modes;
  CHECK(modes.onGateBreak(kLocalGateId, 0) == GateResult::Ignored);
  CHECK(modes.setMode(RunMode::Shuttle));
  CHECK(modes.start(0));
  CHECK(modes.phase() == RunPhase::Armed);
  CHECK(!modes.setMode(RunMode::DashCue));
  CHECK(modes.mode() == RunMode::Shuttle);
  modes.abort(10);
  CHECK(modes.setMode(RunMode::DashCue));
  CHECK(modes.phase() == RunPhase::Idle);
}

static void testShuttle() {
  TimingEngine engine;
  CHECK(engine.setMode(RunMode::Shuttle));
  CHECK(engine.onGateBreak(kLocalGateId, 50) == GateResult::Ignored);
  CHECK(engine.start(100));
  CHECK(engine.phase() == RunPhase::Armed);
  CHECK(engine.onGateBreak(kLocalGateId, 10000000) == GateResult::Started);
  CHECK(engine.phase() == RunPhase::Running);
  CHECK(engine.onGateBreak(kLocalGateId, 10000000 + 199999) == GateResult::Ignored);
  CHECK(engine.phase() == RunPhase::Running);
  CHECK(engine.onGateBreak(kLocalGateId, 10000000 + 7250000) == GateResult::Finished);
  CHECK(engine.elapsedUs(0) == 7250000);
  CHECK(engine.record(0).mode == static_cast<uint8_t>(RunMode::Shuttle));
  const auto sounds = drain(engine);
  CHECK(sounds.size() == 3);
  CHECK(sounds[0] == SoundCue::Arm);
  CHECK(sounds[1] == SoundCue::Passage);
  CHECK(sounds[2] == SoundCue::Stop);

  TimingEngine boundary;
  CHECK(boundary.setMode(RunMode::Shuttle));
  CHECK(boundary.start(0));
  CHECK(boundary.onGateBreak(kLocalGateId, 1000) == GateResult::Started);
  CHECK(boundary.onGateBreak(kLocalGateId, 1000 + 200000) == GateResult::Finished);
  CHECK(boundary.elapsedUs(0) == 200000);

  TimingConfig cfg;
  cfg.armTimeoutUs = 10000000;
  TimingEngine armed(cfg);
  CHECK(armed.setMode(RunMode::Shuttle));
  CHECK(armed.start(0));
  armed.tick(9999999);
  CHECK(armed.phase() == RunPhase::Armed);
  armed.tick(10000000);
  CHECK(armed.phase() == RunPhase::Finished);
  CHECK(armed.reason() == FinishReason::Timeout);
  CHECK(armed.recordCount() == 0);
}

static void testRecordsAndRestore() {
  TimingEngine engine;
  int64_t t = 0;
  for (int i = 0; i < 31; ++i) {
    const int64_t elapsed = 1000000 + static_cast<int64_t>(i) * 1000;
    CHECK(engine.start(t));
    t += 3000000;
    engine.tick(t);
    t += elapsed;
    CHECK(engine.onGateBreak(kLocalGateId, t) == GateResult::Finished);
    t += 1000000;
    drain(engine);
  }
  CHECK(engine.recordCount() == kMaxRecords);
  CHECK(engine.record(0).id == 31);
  CHECK(engine.record(0).elapsedUs == 1000000 + 30 * 1000);
  CHECK(engine.record(29).id == 2);
  CHECK(engine.record(29).elapsedUs == 1000000 + 1000);
  CHECK(engine.record(30).id == 0);

  CHECK(engine.phase() == RunPhase::Finished);
  CHECK(engine.setMode(RunMode::DashCue));
  CHECK(engine.phase() == RunPhase::Finished);
  CHECK(engine.setMode(RunMode::Shuttle));
  CHECK(engine.phase() == RunPhase::Idle);
  CHECK(engine.recordCount() == kMaxRecords);
  CHECK(engine.takePersistDirty());

  engine.clearRecords();
  CHECK(engine.recordCount() == 0);
  CHECK(engine.takePersistDirty());
  engine.clearRecords();
  CHECK(!engine.takePersistDirty());

  TimingEngine restored;
  StoredRecord rows[1]{};
  rows[0].id = 7;
  rows[0].elapsedUs = 333000;
  rows[0].mode = static_cast<uint8_t>(RunMode::DashCue);
  rows[0].reason = static_cast<uint8_t>(FinishReason::Passage);
  restored.restore(static_cast<uint8_t>(RunMode::Shuttle), 8, rows, 1);
  CHECK(restored.mode() == RunMode::Shuttle);
  CHECK(restored.phase() == RunPhase::Idle);
  CHECK(restored.record(0).id == 7);
  CHECK(!restored.takePersistDirty());
  CHECK(restored.start(0));
  CHECK(restored.onGateBreak(kLocalGateId, 1000) == GateResult::Started);
  CHECK(restored.onGateBreak(kLocalGateId, 1000 + 500000) == GateResult::Finished);
  CHECK(restored.record(0).id == 8);
  CHECK(restored.record(1).id == 7);
  CHECK(restored.takePersistDirty());

  TimingEngine remote;
  CHECK(remote.start(0));
  remote.tick(3000000);
  CHECK(remote.onGateBreak(kRemoteGateId, 4000000) == GateResult::Ignored);
  CHECK(remote.phase() == RunPhase::Running);
}

static void testJson() {
  TimingEngine engine;
  char buf[4096];
  const char *expected =
      "{\"mode\":\"dash\",\"phase\":\"idle\",\"reason\":\"none\",\"elapsedUs\":0,\"count\":0,"
      "\"beam\":false,\"gen\":0,\"ver\":\"1.0.0\",\"ssid\":\"SpeedGate\",\"records\":[]}";
  const size_t n = engine.writeStateJson(buf, sizeof(buf), 0, false, "SpeedGate", "1.0.0");
  if (strcmp(buf, expected) != 0) {
    fprintf(stderr, "JSON:\n%s\nexpected:\n%s\n", buf, expected);
    gFails++;
  }
  CHECK(n == strlen(expected));

  char quoted[512];
  engine.writeStateJson(quoted, sizeof(quoted), 0, true, "A\"B\\C", "1.0");
  CHECK(strstr(quoted, "\"ssid\":\"ABC\"") != nullptr);
  CHECK(strstr(quoted, "\"beam\":true") != nullptr);

  char tiny[8];
  CHECK(engine.writeStateJson(tiny, sizeof(tiny), 0, false, "SpeedGate", "1.0.0") == 0);
  CHECK(tiny[0] == '\0');
  CHECK(engine.writeStateJson(nullptr, 16, 0, false, "SpeedGate", "1.0.0") == 0);

  char mid[32];
  const size_t midN = engine.writeStateJson(mid, sizeof(mid), 0, false, "SpeedGate", "1.0.0");
  CHECK(strcmp(mid, "{\"error\":\"overflow\"}") == 0);
  CHECK(midN == strlen(mid));

  CHECK(engine.start(0));
  engine.tick(3000000);
  CHECK(engine.onGateBreak(kLocalGateId, 3000000 + 4520000) == GateResult::Finished);
  char after[1024];
  const size_t afterN = engine.writeStateJson(after, sizeof(after), 0, false, "SpeedGate", "1.0.0");
  CHECK(afterN > 0);
  CHECK(after[afterN - 1] == '}');
  CHECK(strstr(after, "\"phase\":\"finished\"") != nullptr);
  CHECK(strstr(after, "\"elapsedUs\":4520000") != nullptr);
  CHECK(strstr(after, "\"reason\":\"passage\"") != nullptr);
  int braces = 0;
  int brackets = 0;
  for (size_t i = 0; i < afterN; ++i) {
    if (after[i] == '{') braces++;
    else if (after[i] == '}') braces--;
    else if (after[i] == '[') brackets++;
    else if (after[i] == ']') brackets--;
  }
  CHECK(braces == 0);
  CHECK(brackets == 0);
}

int main() {
  testDebounce();
  testDashTiming();
  testDashJumpAndLateBeam();
  testStaleEdges();
  testFoulAndExactGo();
  testAbortTimeoutAndMode();
  testShuttle();
  testRecordsAndRestore();
  testJson();
  if (gFails != 0) {
    fprintf(stderr, "%d checks failed\n", gFails);
    return 1;
  }
  printf("ok\n");
  return 0;
}
