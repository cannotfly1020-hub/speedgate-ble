#pragma once

#include "timing_engine.h"

// パッシブブザーを PWM で鳴らす。play は待たずに戻り、update を loop から呼ぶ。
class Buzzer {
 public:
  struct Note {
    uint16_t hz;
    uint16_t ms;
  };

  void begin(int pin);
  void play(SoundCue cue);
  void update();

 private:

  void writeFreq(uint32_t hz);
  void resetPlayback();
  void load(SoundCue cue);
  void startNote(int64_t nowUs);
  static bool preemptive(SoundCue cue);

  const Note *cur_ = nullptr;
  uint8_t curLen_ = 0;
  uint8_t curIndex_ = 0;
  int64_t noteEndUs_ = 0;
  bool playing_ = false;
  bool ready_ = false;
  int pin_ = -1;

  static constexpr int kQueue = 8;
  SoundCue queue_[kQueue]{};
  uint8_t qHead_ = 0;
  uint8_t qTail_ = 0;
  uint8_t qCount_ = 0;
};
