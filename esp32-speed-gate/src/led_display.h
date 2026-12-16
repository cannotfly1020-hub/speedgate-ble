#pragma once

#include "timing_engine.h"

// 表示の出口。今は未接続。MAX7219 を足すときは render の中だけを実装する。
// 計測の状態は TimingEngine が持っていて、このクラスはそれを描くだけ。
class LedDisplay {
 public:
  void begin();
  void render(const TimingEngine &engine, int64_t nowUs);

 private:
  RunPhase lastPhase_ = RunPhase::Idle;
  FinishReason lastReason_ = FinishReason::None;
  int64_t lastBucket_ = -1;
  int lastCount_ = -1;
};
