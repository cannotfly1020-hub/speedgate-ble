#pragma once

#include "beam_debounce.h"

#include <stdint.h>

// 光電センサー1本。GPIO 割り込みでエッジ時刻を取り、1ms タイマでデバウンスする。
// インスタンスは2つまで。2本目は begin するだけで同じ仕組みになる。
class SensorInput {
 public:
  bool begin(int pin, bool activeLow, int64_t debounceUs);
  // 確定した遮光を1件取り出す。edgeUs はアクティブになり始めた時刻。
  bool poll(int64_t &edgeUs);
  // 今の生レベル。配線確認用。計測は poll の時刻を使う。
  bool broken() const;
  uint32_t dropped() const;

 private:
  static void isr0();
  static void isr1();
  static void timerThunk(void *arg);
  void onEdge();
  void onTimer();
  void pushConfirmed(int64_t edgeUs);
  bool levelActive() const;
  void releaseSlot();

  static SensorInput *slot0_;
  static SensorInput *slot1_;

  static constexpr int kLevelQ = 16;
  static constexpr int kConfQ = 8;

  BeamDebounce debounce_{5000};
  void *timer_ = nullptr;
  int pin_ = -1;
  int slot_ = -1;
  int64_t levelQTime_[kLevelQ]{};
  uint8_t levelQActive_[kLevelQ]{};
  uint16_t levelHead_ = 0;
  uint16_t levelTail_ = 0;
  int64_t confQ_[kConfQ]{};
  uint16_t confHead_ = 0;
  uint16_t confTail_ = 0;
  uint32_t droppedIsr_ = 0;
  uint32_t seenDrop_ = 0;
  uint32_t droppedConf_ = 0;
  bool activeLow_ = true;
  bool begun_ = false;
};
