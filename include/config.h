#pragma once

#include <stdint.h>

// ハードウェアとネットワークの定数。
// 計測の秒数や最小間隔は include/timing_engine.h の TimingConfig。
//
// Freenove の ESP32 ブレイクアウトは ESP32-WROOM-32 相当。
// ストラップピン（GPIO 0, 2, 5, 12, 15）はセンサーやブザーに使わない。
// GPIO 34-39 は入力専用で、内部プルアップがない。

namespace cfg {

// E3F-5DN1 の黒線を、ダイオード経由で受ける。詳細は README の配線。
// true: NPN が導通して GPIO が LOW のときを「検知」（遮光）とする。
// 入光で導通する機種は false にする。
constexpr int kPinSensorA = 25;
constexpr bool kSensorActiveLow = true;
constexpr int64_t kDebounceUs = 5000;

// 2台目のセンサーを同じ基板に足すとき用。今は未接続。
constexpr int kPinSensorB = 26;

// パッシブブザー。PWM でトーンを出す。
constexpr int kPinBuzzer = 27;

// MAX7219 を足すとき用（ソフトウェア SPI）。今は未接続。
constexpr int kPinMaxDin = 23;
constexpr int kPinMaxClk = 18;
constexpr int kPinMaxCs = 17;

constexpr char kApSsid[] = "SpeedGate";
constexpr char kApPass[] = "speedgate";
constexpr int kApChannel = 6;
constexpr int kApMaxClients = 4;
constexpr char kHostname[] = "speedgate";

// ここを埋えると、AP と同時に自宅 Wi-Fi へも接続する。空なら AP のみ。
constexpr char kStaSsid[] = "";
constexpr char kStaPass[] = "";

constexpr char kFirmwareVersion[] = "1.0.0";
constexpr unsigned long kSerialBaud = 115200;

}  // namespace cfg
