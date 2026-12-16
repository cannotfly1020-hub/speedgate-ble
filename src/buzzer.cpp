#include "buzzer.h"

#include <Arduino.h>
#include <esp_timer.h>

namespace {

// 小型の圧電ブザーは 2〜4kHz 付近がよく鳴る。低い周波数はほとんど聞こえない。
const Buzzer::Note kTick[] = {{2093, 70}};
const Buzzer::Note kGo[] = {{2637, 280}};
const Buzzer::Note kPassage[] = {{2349, 120}};
const Buzzer::Note kStop[] = {{2349, 90}, {0, 50}, {3136, 160}};
const Buzzer::Note kFoul[] = {{1760, 70}, {0, 40}, {1760, 70}, {0, 40}, {1397, 180}};
const Buzzer::Note kCancel[] = {{1568, 50}, {0, 30}, {1047, 120}};
const Buzzer::Note kArm[] = {{1976, 45}};

template <size_t N>
uint8_t noteCount(const Buzzer::Note (&)[N]) {
  return static_cast<uint8_t>(N);
}

}  // namespace

bool Buzzer::preemptive(SoundCue cue) {
  return cue == SoundCue::Go || cue == SoundCue::Stop || cue == SoundCue::Foul || cue == SoundCue::Cancel;
}

void Buzzer::begin(int pin) {
  pin_ = pin;
  if (pin < 0) return;
  pinMode(pin_, OUTPUT);
  digitalWrite(pin_, LOW);
#if defined(ESP_ARDUINO_VERSION_MAJOR) && ESP_ARDUINO_VERSION_MAJOR >= 3
  ledcAttach(static_cast<uint8_t>(pin_), 2000, 10);
  ledcWriteTone(static_cast<uint8_t>(pin_), 0);
#else
  ledcSetup(0, 2000, 10);
  ledcAttachPin(static_cast<uint8_t>(pin_), 0);
  ledcWriteTone(0, 0);
#endif
  ready_ = true;
}

void Buzzer::writeFreq(uint32_t hz) {
  if (!ready_) return;
#if defined(ESP_ARDUINO_VERSION_MAJOR) && ESP_ARDUINO_VERSION_MAJOR >= 3
  ledcWriteTone(static_cast<uint8_t>(pin_), hz);
#else
  ledcWriteTone(0, static_cast<double>(hz));
#endif
}

void Buzzer::resetPlayback() {
  qHead_ = 0;
  qTail_ = 0;
  qCount_ = 0;
  playing_ = false;
  cur_ = nullptr;
  curLen_ = 0;
  curIndex_ = 0;
  writeFreq(0);
}

void Buzzer::load(SoundCue cue) {
  switch (cue) {
    case SoundCue::Tick:
      cur_ = kTick;
      curLen_ = noteCount(kTick);
      break;
    case SoundCue::Go:
      cur_ = kGo;
      curLen_ = noteCount(kGo);
      break;
    case SoundCue::Passage:
      cur_ = kPassage;
      curLen_ = noteCount(kPassage);
      break;
    case SoundCue::Stop:
      cur_ = kStop;
      curLen_ = noteCount(kStop);
      break;
    case SoundCue::Foul:
      cur_ = kFoul;
      curLen_ = noteCount(kFoul);
      break;
    case SoundCue::Cancel:
      cur_ = kCancel;
      curLen_ = noteCount(kCancel);
      break;
    case SoundCue::Arm:
      cur_ = kArm;
      curLen_ = noteCount(kArm);
      break;
    case SoundCue::None:
      cur_ = nullptr;
      curLen_ = 0;
      break;
  }
}

void Buzzer::startNote(int64_t nowUs) {
  const Note &note = cur_[curIndex_];
  writeFreq(note.hz);
  noteEndUs_ = nowUs + static_cast<int64_t>(note.ms) * 1000;
}

void Buzzer::play(SoundCue cue) {
  if (!ready_ || cue == SoundCue::None) return;
  if (preemptive(cue)) resetPlayback();
  if (qCount_ >= kQueue) return;
  queue_[qTail_] = cue;
  qTail_ = static_cast<uint8_t>((qTail_ + 1) % kQueue);
  qCount_++;
  update();
}

void Buzzer::update() {
  if (!ready_) return;
  const int64_t now = esp_timer_get_time();
  if (playing_) {
    if (now < noteEndUs_) return;
    curIndex_++;
    if (curIndex_ < curLen_) {
      startNote(now);
      return;
    }
    playing_ = false;
    writeFreq(0);
  }
  if (qCount_ == 0) return;
  const SoundCue cue = queue_[qHead_];
  qHead_ = static_cast<uint8_t>((qHead_ + 1) % kQueue);
  qCount_--;
  load(cue);
  if (curLen_ == 0 || cur_ == nullptr) return;
  curIndex_ = 0;
  playing_ = true;
  startNote(now);
}
