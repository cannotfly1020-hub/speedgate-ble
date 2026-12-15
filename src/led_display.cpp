#include "led_display.h"

void LedDisplay::begin() {}

void LedDisplay::render(const TimingEngine &engine, int64_t nowUs) {
  const RunPhase phase = engine.phase();
  const FinishReason reason = engine.reason();
  const int64_t bucket = engine.elapsedUs(nowUs) / 10000;  // 10ms ごとに更新
  const int count = engine.countdownNumber(nowUs);
  if (phase == lastPhase_ && reason == lastReason_ && bucket == lastBucket_ && count == lastCount_) return;
  lastPhase_ = phase;
  lastReason_ = reason;
  lastBucket_ = bucket;
  lastCount_ = count;

  // MAX7219（ソフトウェア SPI）を足す場所。
  // ピンは include/config.h の kPinMaxDin, kPinMaxClk, kPinMaxCs。
  // phase が Countdown のときは count、Running / Finished(passage) のときは
  // elapsedUs を 0.001 秒で出す。Foul は "FOUL"、Timeout は "----"。
  switch (phase) {
    case RunPhase::Idle:
    case RunPhase::Armed:
    case RunPhase::Countdown:
    case RunPhase::Running:
    case RunPhase::Finished:
      break;
  }
}
