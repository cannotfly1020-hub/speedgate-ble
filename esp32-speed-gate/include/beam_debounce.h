#pragma once

#include <stdint.h>

// 光電センサーのチャタリングを時間で落とす。
// アクティブになり始めた時刻を覚え、debounceUs のあいだ同じ状態が続いたときだけ
// その「始まりの時刻」をエッジとして返す。短い瞬断は捨てる。
class BeamDebounce {
 public:
  explicit BeamDebounce(int64_t debounceUs = 5000) : debounceUs_(debounceUs) {}

  void reset(bool active) {
    raw_ = active;
    have_ = true;
    tracking_ = false;
    emitted_ = false;
    changeUs_ = 0;
    trackUs_ = 0;
  }

  // レベルが変わったときに呼ぶ。同じレベルの繰り返しは無視する。
  // 立ち下がり時点で、すでに debounce 以上アクティブだったパルスもここで確定する
  // （確認用の poll が遅れても、短い通過を取りこぼさないため）。
  bool onLevel(bool active, int64_t nowUs, int64_t &edgeUs) {
    if (!have_) {
      reset(active);
      return false;
    }
    if (active == raw_) return false;

    bool fire = false;
    if (raw_ && !active) {
      if (tracking_ && !emitted_ && (nowUs - trackUs_) >= debounceUs_) {
        edgeUs = trackUs_;
        fire = true;
      }
      tracking_ = false;
      emitted_ = false;
    } else if (!raw_ && active) {
      tracking_ = true;
      trackUs_ = nowUs;
      emitted_ = false;
    }
    raw_ = active;
    changeUs_ = nowUs;
    return fire;
  }

  // まだアクティブなまま debounce を超えたら、始まりの時刻で確定する。
  bool poll(int64_t nowUs, int64_t &edgeUs) {
    if (!tracking_ || emitted_ || !raw_) return false;
    if ((nowUs - trackUs_) < debounceUs_) return false;
    edgeUs = trackUs_;
    emitted_ = true;
    return true;
  }

 private:
  int64_t debounceUs_;
  int64_t changeUs_ = 0;
  int64_t trackUs_ = 0;
  bool raw_ = false;
  bool have_ = false;
  bool tracking_ = false;
  bool emitted_ = false;
};
