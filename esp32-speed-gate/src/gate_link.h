#pragma once

#include <stdint.h>

struct GateEvent {
  uint8_t gateId;
  int64_t edgeUs;
};

// 2台目との ESP-NOW を後から足す場所。今は送受信しない。
// main は毎ループ poll と、ローカル確定時に notifyLocalBreak を呼ぶ。
//
// 足すとき:
// 1. begin で esp_now_init し、相手の MAC を登録する。
// 2. 受信コールバックではキューに積むだけにする。計測処理は poll 側（loop）で行う。
// 3. 送る値は esp_timer の生値ではなく、計測開始からの経過マイクロ秒。
//    基板ごとに esp_timer の原点が違うので、生の時刻を比べない。
class GateLink {
 public:
  void begin();
  bool poll(GateEvent &event);
  void notifyLocalBreak(int64_t edgeUs);
};
