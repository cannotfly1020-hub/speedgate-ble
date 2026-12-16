#include "timing_engine.h"

#include <inttypes.h>
#include <stdarg.h>
#include <stdio.h>

namespace {

const StoredRecord kEmptyRecord{};

}  // namespace

TimingEngine::TimingEngine(TimingConfig cfg) : cfg_(cfg) { clampConfig(); }

void TimingEngine::clampConfig() {
  if (cfg_.countdownTicks < 1) cfg_.countdownTicks = 1;
  if (cfg_.countdownTicks > 8) cfg_.countdownTicks = 8;
  if (cfg_.countdownStepUs < 1000) cfg_.countdownStepUs = 1000;
  if (cfg_.dashTimeoutUs < 1000) cfg_.dashTimeoutUs = 1000;
  if (cfg_.shuttleTimeoutUs < 1000) cfg_.shuttleTimeoutUs = 1000;
  if (cfg_.armTimeoutUs < 1000) cfg_.armTimeoutUs = 1000;
  if (cfg_.minSplitUs < 0) cfg_.minSplitUs = 0;
}

void TimingEngine::touch() { gen_++; }

void TimingEngine::enqueue(SoundCue cue) {
  if (cue == SoundCue::None) return;
  if (soundCount_ >= kSoundQ) return;
  soundQ_[soundTail_] = cue;
  soundTail_ = static_cast<uint8_t>((soundTail_ + 1) % kSoundQ);
  soundCount_++;
}

void TimingEngine::clearSounds() {
  soundHead_ = 0;
  soundTail_ = 0;
  soundCount_ = 0;
}

SoundCue TimingEngine::consumeSound() {
  if (soundCount_ == 0) return SoundCue::None;
  SoundCue cue = soundQ_[soundHead_];
  soundHead_ = static_cast<uint8_t>((soundHead_ + 1) % kSoundQ);
  soundCount_--;
  return cue;
}

bool TimingEngine::busy() const {
  return phase_ == RunPhase::Countdown || phase_ == RunPhase::Armed || phase_ == RunPhase::Running;
}

bool TimingEngine::setMode(RunMode mode) {
  if (mode == mode_) return true;
  if (busy()) return false;
  mode_ = mode;
  phase_ = RunPhase::Idle;
  reason_ = FinishReason::None;
  elapsed_ = 0;
  goLatched_ = false;
  lastAcceptedUs_ = -1;
  persistDirty_ = true;
  touch();
  return true;
}

bool TimingEngine::start(int64_t nowUs) {
  if (busy()) return false;
  clearSounds();
  lastAcceptedUs_ = -1;
  elapsed_ = 0;
  reason_ = FinishReason::None;
  goLatched_ = false;
  nextCue_ = 0;
  if (mode_ == RunMode::DashCue) {
    phase_ = RunPhase::Countdown;
    countStartUs_ = nowUs;
    goUs_ = nowUs + static_cast<int64_t>(cfg_.countdownTicks) * cfg_.countdownStepUs;
    startUs_ = 0;
    touch();
    advanceCountdown(nowUs);
    return true;
  }
  phase_ = RunPhase::Armed;
  armUs_ = nowUs;
  runDeadlineUs_ = 0;
  touch();
  enqueue(SoundCue::Arm);
  return true;
}

void TimingEngine::abort(int64_t nowUs) {
  (void)nowUs;
  if (phase_ == RunPhase::Idle) return;
  const bool live = busy();
  clearSounds();
  phase_ = RunPhase::Idle;
  reason_ = FinishReason::None;
  elapsed_ = 0;
  goLatched_ = false;
  lastAcceptedUs_ = -1;
  if (live) enqueue(SoundCue::Cancel);
  touch();
}

void TimingEngine::clearRecords() {
  if (count_ == 0 && nextId_ == 1) return;
  count_ = 0;
  nextId_ = 1;
  persistDirty_ = true;
  touch();
}

void TimingEngine::advanceCountdown(int64_t nowUs) {
  if (phase_ != RunPhase::Countdown) return;
  while (nextCue_ < cfg_.countdownTicks) {
    const int64_t at = countStartUs_ + static_cast<int64_t>(nextCue_) * cfg_.countdownStepUs;
    if (nowUs < at) break;
    enqueue(SoundCue::Tick);
    nextCue_++;
  }
  if (!goLatched_ && nowUs >= goUs_) latchGo();
}

void TimingEngine::latchGo() {
  if (goLatched_) return;
  goLatched_ = true;
  phase_ = RunPhase::Running;
  startUs_ = goUs_;
  const int64_t limit = (mode_ == RunMode::DashCue) ? cfg_.dashTimeoutUs : cfg_.shuttleTimeoutUs;
  runDeadlineUs_ = startUs_ + limit;
  enqueue(SoundCue::Go);
  touch();
}

void TimingEngine::beginShuttle(int64_t edgeUs) {
  phase_ = RunPhase::Running;
  startUs_ = edgeUs;
  reason_ = FinishReason::None;
  elapsed_ = 0;
  runDeadlineUs_ = edgeUs + cfg_.shuttleTimeoutUs;
  lastAcceptedUs_ = edgeUs;
  enqueue(SoundCue::Passage);
  touch();
}

GateResult TimingEngine::finishPassage(int64_t edgeUs) {
  if (edgeUs < startUs_) return GateResult::Ignored;
  elapsed_ = edgeUs - startUs_;
  phase_ = RunPhase::Finished;
  reason_ = FinishReason::Passage;
  lastAcceptedUs_ = edgeUs;
  enqueue(SoundCue::Stop);
  pushRecord(elapsed_, FinishReason::Passage);
  touch();
  return GateResult::Finished;
}

GateResult TimingEngine::finishFoul(int64_t edgeUs) {
  clearSounds();
  phase_ = RunPhase::Finished;
  reason_ = FinishReason::Foul;
  elapsed_ = 0;
  goLatched_ = true;
  lastAcceptedUs_ = edgeUs;
  enqueue(SoundCue::Foul);
  pushRecord(-1, FinishReason::Foul);
  touch();
  return GateResult::FalseStart;
}

void TimingEngine::finishTimeout() {
  if (phase_ != RunPhase::Running && phase_ != RunPhase::Armed && phase_ != RunPhase::Countdown) return;
  clearSounds();
  phase_ = RunPhase::Finished;
  reason_ = FinishReason::Timeout;
  elapsed_ = 0;
  goLatched_ = true;
  enqueue(SoundCue::Cancel);
  touch();
}

void TimingEngine::pushRecord(int64_t elapsed, FinishReason why) {
  StoredRecord row{};
  row.elapsedUs = elapsed;
  row.id = nextId_;
  nextId_++;
  if (nextId_ == 0) nextId_ = 1;
  row.mode = static_cast<uint8_t>(mode_);
  row.reason = static_cast<uint8_t>(why);
  if (count_ < kMaxRecords) count_++;
  for (uint8_t i = static_cast<uint8_t>(count_ - 1); i > 0; --i) {
    records_[i] = records_[i - 1];
  }
  records_[0] = row;
  persistDirty_ = true;
  touch();
}

GateResult TimingEngine::onGateBreak(uint8_t gateId, int64_t edgeUs) {
  // 別基板の時刻をここに直接入れない。src/gate_link.cpp 側で経過時間に直してから渡す。
  if (gateId != kLocalGateId) return GateResult::Ignored;
  if (lastAcceptedUs_ >= 0) {
    if (edgeUs < lastAcceptedUs_) return GateResult::Ignored;
    if ((edgeUs - lastAcceptedUs_) < cfg_.minSplitUs) return GateResult::Ignored;
  }

  switch (phase_) {
    case RunPhase::Countdown:
      // スタートより前にキューへ入ったパルスはフライングにしない。
      if (edgeUs < countStartUs_) return GateResult::Ignored;
      if (edgeUs < goUs_) return finishFoul(edgeUs);
      latchGo();
      return finishPassage(edgeUs);
    case RunPhase::Armed:
      if (edgeUs < armUs_) return GateResult::Ignored;
      beginShuttle(edgeUs);
      return GateResult::Started;
    case RunPhase::Running:
      // tick が先に合図まで進んだあと、合図前のエッジが届いた場合。
      if (edgeUs < startUs_) {
        if (mode_ == RunMode::DashCue) return finishFoul(edgeUs);
        return GateResult::Ignored;
      }
      return finishPassage(edgeUs);
    case RunPhase::Idle:
    case RunPhase::Finished:
      return GateResult::Ignored;
  }
  return GateResult::Ignored;
}

void TimingEngine::tick(int64_t nowUs) {
  if (phase_ == RunPhase::Countdown) {
    advanceCountdown(nowUs);
    return;
  }
  if (phase_ == RunPhase::Running) {
    if (runDeadlineUs_ > 0 && nowUs >= runDeadlineUs_) finishTimeout();
    return;
  }
  if (phase_ == RunPhase::Armed) {
    if ((nowUs - armUs_) >= cfg_.armTimeoutUs) finishTimeout();
  }
}

int64_t TimingEngine::elapsedUs(int64_t nowUs) const {
  if (phase_ == RunPhase::Running) {
    if (nowUs <= startUs_) return 0;
    return nowUs - startUs_;
  }
  if (phase_ == RunPhase::Finished && reason_ == FinishReason::Passage) return elapsed_;
  return 0;
}

int TimingEngine::countdownNumber(int64_t nowUs) const {
  if (phase_ != RunPhase::Countdown) return 0;
  int64_t into = nowUs - countStartUs_;
  if (into < 0) into = 0;
  int step = static_cast<int>(into / cfg_.countdownStepUs);
  if (step < 0) step = 0;
  if (step >= cfg_.countdownTicks) step = cfg_.countdownTicks - 1;
  return cfg_.countdownTicks - step;
}

const StoredRecord &TimingEngine::record(uint8_t index) const {
  if (index >= count_) return kEmptyRecord;
  return records_[index];
}

void TimingEngine::restore(uint8_t mode, uint16_t nextId, const StoredRecord *items, uint8_t count) {
  clearSounds();
  mode_ = (mode == static_cast<uint8_t>(RunMode::Shuttle)) ? RunMode::Shuttle : RunMode::DashCue;
  phase_ = RunPhase::Idle;
  reason_ = FinishReason::None;
  elapsed_ = 0;
  lastAcceptedUs_ = -1;
  goLatched_ = false;
  count_ = 0;
  if (items != nullptr) {
    uint8_t n = count > kMaxRecords ? kMaxRecords : count;
    for (uint8_t i = 0; i < n; ++i) records_[i] = items[i];
    count_ = n;
  }
  nextId_ = nextId == 0 ? 1 : nextId;
  persistDirty_ = false;
  touch();
}

bool TimingEngine::takePersistDirty() {
  const bool dirty = persistDirty_;
  persistDirty_ = false;
  return dirty;
}

const char *TimingEngine::modeNameOf(uint8_t mode) {
  if (mode == static_cast<uint8_t>(RunMode::Shuttle)) return "shuttle";
  return "dash";
}

const char *TimingEngine::reasonNameOf(uint8_t reason) {
  switch (static_cast<FinishReason>(reason)) {
    case FinishReason::Passage:
      return "passage";
    case FinishReason::Foul:
      return "foul";
    case FinishReason::Timeout:
      return "timeout";
    case FinishReason::Abort:
      return "abort";
    case FinishReason::None:
      return "none";
  }
  return "none";
}

const char *TimingEngine::modeName() const { return modeNameOf(static_cast<uint8_t>(mode_)); }

const char *TimingEngine::phaseName() const {
  switch (phase_) {
    case RunPhase::Idle:
      return "idle";
    case RunPhase::Countdown:
      return "countdown";
    case RunPhase::Armed:
      return "armed";
    case RunPhase::Running:
      return "running";
    case RunPhase::Finished:
      return "finished";
  }
  return "idle";
}

const char *TimingEngine::reasonName() const { return reasonNameOf(static_cast<uint8_t>(reason_)); }

size_t TimingEngine::writeStateJson(char *dst, size_t cap, int64_t nowUs, bool beam, const char *ssid,
                                    const char *version) const {
  if (dst == nullptr || cap < 2) {
    if (dst != nullptr && cap > 0) dst[0] = '\0';
    return 0;
  }
  dst[0] = '\0';
  bool bad = false;
  size_t used = 0;

  auto add = [&](const char *fmt, ...) {
    if (bad || used >= cap) {
      bad = true;
      return;
    }
    va_list ap;
    va_start(ap, fmt);
    const int n = vsnprintf(dst + used, cap - used, fmt, ap);
    va_end(ap);
    if (n < 0 || static_cast<size_t>(n) >= cap - used) {
      bad = true;
      return;
    }
    used += static_cast<size_t>(n);
  };

  auto addSanitized = [&](const char *text) {
    if (text == nullptr) return;
    for (; *text != '\0'; ++text) {
      const unsigned char c = static_cast<unsigned char>(*text);
      if (c < 32 || c == '"' || c == '\\') continue;
      if (bad || used + 1 >= cap) {
        bad = true;
        return;
      }
      dst[used++] = static_cast<char>(c);
      dst[used] = '\0';
    }
  };

  add("{\"mode\":\"%s\",\"phase\":\"%s\",\"reason\":\"%s\",\"elapsedUs\":%" PRId64
      ",\"count\":%d,\"beam\":%s,\"gen\":%" PRIu32 ",\"ver\":\"",
      modeName(), phaseName(), reasonName(), elapsedUs(nowUs), countdownNumber(nowUs),
      beam ? "true" : "false", gen_);
  addSanitized(version);
  add("\",\"ssid\":\"");
  addSanitized(ssid);
  add("\",\"records\":[");
  for (uint8_t i = 0; i < count_; ++i) {
    if (i > 0) add(",");
    const StoredRecord &row = records_[i];
    add("{\"id\":%u,\"mode\":\"%s\",\"elapsedUs\":%" PRId64 ",\"reason\":\"%s\"}",
        static_cast<unsigned>(row.id), modeNameOf(row.mode), row.elapsedUs, reasonNameOf(row.reason));
  }
  add("]}");

  if (!bad) return used;

  const int n = snprintf(dst, cap, "{\"error\":\"overflow\"}");
  if (n < 0 || static_cast<size_t>(n) >= cap) {
    dst[0] = '\0';
    return 0;
  }
  return static_cast<size_t>(n);
}
