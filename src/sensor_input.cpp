#include "sensor_input.h"

#include <Arduino.h>
#include <driver/gpio.h>
#include <esp_timer.h>

namespace {

portMUX_TYPE kMux[2] = {portMUX_INITIALIZER_UNLOCKED, portMUX_INITIALIZER_UNLOCKED};

}  // namespace

SensorInput *SensorInput::slot0_ = nullptr;
SensorInput *SensorInput::slot1_ = nullptr;

bool SensorInput::begin(int pin, bool activeLow, int64_t debounceUs) {
  if (begun_) return false;
  if (pin < 0 || pin > 39) return false;

  int slot = -1;
  if (slot0_ == nullptr) {
    slot0_ = this;
    slot = 0;
  } else if (slot1_ == nullptr) {
    slot1_ = this;
    slot = 1;
  } else {
    return false;
  }

  pin_ = pin;
  slot_ = slot;
  activeLow_ = activeLow;
  debounce_ = BeamDebounce(debounceUs > 0 ? debounceUs : 1000);

  pinMode(pin_, activeLow_ ? INPUT_PULLUP : INPUT_PULLDOWN);
  if (pin_ >= 34) {
    Serial.println("GPIO34-39 には内部プルアップがありません。外部プルアップが必要です");
  }
  delay(2);
  debounce_.reset(levelActive());

  esp_timer_handle_t handle = nullptr;
  const esp_timer_create_args_t args = {
      .callback = &SensorInput::timerThunk,
      .arg = this,
      .dispatch_method = ESP_TIMER_TASK,
      .name = slot == 0 ? "beam0" : "beam1",
      .skip_unhandled_events = true,
  };
  if (esp_timer_create(&args, &handle) != ESP_OK) {
    releaseSlot();
    return false;
  }
  timer_ = handle;
  attachInterrupt(digitalPinToInterrupt(pin_), slot == 0 ? isr0 : isr1, CHANGE);
  if (esp_timer_start_periodic(handle, 1000) != ESP_OK) {
    detachInterrupt(digitalPinToInterrupt(pin_));
    esp_timer_delete(handle);
    timer_ = nullptr;
    releaseSlot();
    return false;
  }
  begun_ = true;
  return true;
}

void SensorInput::releaseSlot() {
  if (slot_ == 0 && slot0_ == this) slot0_ = nullptr;
  if (slot_ == 1 && slot1_ == this) slot1_ = nullptr;
  slot_ = -1;
  pin_ = -1;
  begun_ = false;
}

bool IRAM_ATTR SensorInput::levelActive() const {
  if (pin_ < 0) return false;
  const int level = gpio_get_level(static_cast<gpio_num_t>(pin_));
  return activeLow_ ? level == 0 : level != 0;
}

bool SensorInput::broken() const {
  if (!begun_) return false;
  return levelActive();
}

uint32_t SensorInput::dropped() const {
  if (slot_ < 0) return 0;
  portENTER_CRITICAL(&kMux[slot_]);
  const uint32_t n = droppedIsr_ + droppedConf_;
  portEXIT_CRITICAL(&kMux[slot_]);
  return n;
}

void IRAM_ATTR SensorInput::isr0() {
  if (slot0_ != nullptr) slot0_->onEdge();
}

void IRAM_ATTR SensorInput::isr1() {
  if (slot1_ != nullptr) slot1_->onEdge();
}

void IRAM_ATTR SensorInput::onEdge() {
  if (slot_ < 0) return;
  const bool active = levelActive();
  const int64_t now = esp_timer_get_time();
  portENTER_CRITICAL_ISR(&kMux[slot_]);
  const uint16_t next = static_cast<uint16_t>((levelTail_ + 1) % kLevelQ);
  if (next == levelHead_) {
    droppedIsr_++;
  } else {
    levelQTime_[levelTail_] = now;
    levelQActive_[levelTail_] = active ? 1 : 0;
    levelTail_ = next;
  }
  portEXIT_CRITICAL_ISR(&kMux[slot_]);
}

void SensorInput::timerThunk(void *arg) { static_cast<SensorInput *>(arg)->onTimer(); }

void SensorInput::onTimer() {
  if (slot_ < 0) return;
  int64_t times[kLevelQ];
  uint8_t active[kLevelQ];
  int n = 0;
  bool overflow = false;

  portENTER_CRITICAL(&kMux[slot_]);
  if (droppedIsr_ != seenDrop_) {
    overflow = true;
    seenDrop_ = droppedIsr_;
    levelHead_ = levelTail_;
  } else {
    while (levelHead_ != levelTail_ && n < kLevelQ) {
      times[n] = levelQTime_[levelHead_];
      active[n] = levelQActive_[levelHead_];
      levelHead_ = static_cast<uint16_t>((levelHead_ + 1) % kLevelQ);
      n++;
    }
  }
  portEXIT_CRITICAL(&kMux[slot_]);

  if (overflow) {
    debounce_.reset(levelActive());
    return;
  }

  int64_t edge = 0;
  for (int i = 0; i < n; ++i) {
    if (debounce_.onLevel(active[i] != 0, times[i], edge)) pushConfirmed(edge);
  }
  if (debounce_.poll(esp_timer_get_time(), edge)) pushConfirmed(edge);
}

void SensorInput::pushConfirmed(int64_t edgeUs) {
  if (slot_ < 0) return;
  portENTER_CRITICAL(&kMux[slot_]);
  const uint16_t next = static_cast<uint16_t>((confTail_ + 1) % kConfQ);
  if (next == confHead_) {
    droppedConf_++;
  } else {
    confQ_[confTail_] = edgeUs;
    confTail_ = next;
  }
  portEXIT_CRITICAL(&kMux[slot_]);
}

bool SensorInput::poll(int64_t &edgeUs) {
  if (!begun_ || slot_ < 0) return false;
  portENTER_CRITICAL(&kMux[slot_]);
  if (confHead_ == confTail_) {
    portEXIT_CRITICAL(&kMux[slot_]);
    return false;
  }
  edgeUs = confQ_[confHead_];
  confHead_ = static_cast<uint16_t>((confHead_ + 1) % kConfQ);
  portEXIT_CRITICAL(&kMux[slot_]);
  return true;
}
