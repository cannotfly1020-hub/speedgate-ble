#pragma once

#include <stddef.h>
#include <stdint.h>

// 計測の状態機械。Arduino や Wi-Fi には依存しない。
// ピン・Wi-Fi・デバウンス時間は include/config.h。
// ビームの安定判定は include/beam_debounce.h。
//
// ループでは tick(now) より先に onGateBreak(edge) を渡す。
// フライングかどうかは、エッジ時刻と合図時刻の比較で決める。

enum class RunMode : uint8_t {
  DashCue = 0,  // 合図音の時刻から通過まで
  Shuttle = 1,  // 1本目の通過で開始、2本目で停止
};

enum class RunPhase : uint8_t {
  Idle = 0,
  Countdown,
  Armed,
  Running,
  Finished,
};

enum class FinishReason : uint8_t {
  None = 0,
  Passage,
  Foul,
  Timeout,
  Abort,
};

enum class SoundCue : uint8_t {
  None = 0,
  Tick,
  Go,
  Passage,
  Stop,
  Foul,
  Cancel,
  Arm,
};

enum class GateResult : uint8_t {
  Ignored = 0,
  Started,
  Finished,
  FalseStart,
};

constexpr uint8_t kLocalGateId = 0;
constexpr uint8_t kRemoteGateId = 1;
constexpr uint8_t kMaxRecords = 30;

struct TimingConfig {
  // 「3」「2」「1」の間隔。この回数のあと、次の拍で合図を出して計測を始める。
  int64_t countdownStepUs = 1000000;
  int countdownTicks = 3;
  // 合図のあと、通過がないままここを超えたダッシュはタイムアウト。
  int64_t dashTimeoutUs = 60LL * 1000000LL;
  // 1本目のあと、2本目がないままここを超えたシャトルはタイムアウト。
  int64_t shuttleTimeoutUs = 120LL * 1000000LL;
  // アームしたまま最初の通過がないとき。
  int64_t armTimeoutUs = 180LL * 1000000LL;
  // 体の二度切りを捨てる最短間隔。シャトルの1本目と2本目の最短でもある。
  int64_t minSplitUs = 200LL * 1000LL;
};

// NVS にこの並びで書く。フィールドを変えたら storage の版番号を上げる。
struct StoredRecord {
  int64_t elapsedUs;
  uint16_t id;
  uint8_t mode;
  uint8_t reason;
};

class TimingEngine {
 public:
  explicit TimingEngine(TimingConfig cfg = {});

  bool setMode(RunMode mode);
  bool start(int64_t nowUs);
  void abort(int64_t nowUs);
  void clearRecords();

  // デバウンス済みの遮光。edgeUs はアクティブになり始めた時刻。
  // gateId 0 がこの基板。1 以上は将来のもう1台で、今は受け付けない。
  // 別基板の esp_timer はそのまま比べられない。連携時は経過時間か、
  // 起動時に揃えた時計で渡す。
  GateResult onGateBreak(uint8_t gateId, int64_t edgeUs);

  void tick(int64_t nowUs);
  SoundCue consumeSound();

  void restore(uint8_t mode, uint16_t nextId, const StoredRecord *items, uint8_t count);
  bool takePersistDirty();

  RunMode mode() const { return mode_; }
  RunPhase phase() const { return phase_; }
  FinishReason reason() const { return reason_; }
  int64_t elapsedUs(int64_t nowUs) const;
  int countdownNumber(int64_t nowUs) const;
  bool busy() const;
  uint32_t generation() const { return gen_; }
  uint8_t recordCount() const { return count_; }
  uint16_t peekNextId() const { return nextId_; }
  const StoredRecord &record(uint8_t index) const;

  const char *modeName() const;
  const char *phaseName() const;
  const char *reasonName() const;

  size_t writeStateJson(char *dst, size_t cap, int64_t nowUs, bool beam, const char *ssid,
                        const char *version) const;

 private:
  void clampConfig();
  void touch();
  void enqueue(SoundCue cue);
  void clearSounds();
  void advanceCountdown(int64_t nowUs);
  void latchGo();
  void beginShuttle(int64_t edgeUs);
  GateResult finishPassage(int64_t edgeUs);
  GateResult finishFoul(int64_t edgeUs);
  void finishTimeout();
  void pushRecord(int64_t elapsed, FinishReason why);
  static const char *reasonNameOf(uint8_t reason);
  static const char *modeNameOf(uint8_t mode);

  TimingConfig cfg_{};
  RunMode mode_ = RunMode::DashCue;
  RunPhase phase_ = RunPhase::Idle;
  FinishReason reason_ = FinishReason::None;
  int64_t countStartUs_ = 0;
  int64_t goUs_ = 0;
  int64_t startUs_ = 0;
  int64_t runDeadlineUs_ = 0;
  int64_t armUs_ = 0;
  int64_t elapsed_ = 0;
  int64_t lastAcceptedUs_ = -1;
  int nextCue_ = 0;
  bool goLatched_ = false;
  bool persistDirty_ = false;
  uint32_t gen_ = 0;
  uint16_t nextId_ = 1;
  uint8_t count_ = 0;
  StoredRecord records_[kMaxRecords]{};

  static constexpr int kSoundQ = 8;
  SoundCue soundQ_[kSoundQ]{};
  uint8_t soundHead_ = 0;
  uint8_t soundTail_ = 0;
  uint8_t soundCount_ = 0;
};
