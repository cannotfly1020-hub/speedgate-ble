#include <Arduino.h>
#include <BLE.h>
#include <driver/gpio.h>
#include <esp_timer.h>
#include <string.h>

// SpeedGate BLE ファーム。
// GPIO25 の遮光をデバウンスし、開始時刻を JSON Notify で送る。
// 計測の解釈（ラップ / スプリント）はブラウザ側。
//
// GATT
//   Service 7a1e0001-5b3c-4d8e-9f21-6c0a4b8d2e10
//   TX Notify 7a1e0002-5b3c-4d8e-9f21-6c0a4b8d2e10  {"t":ms,"seq":n,"lane":"A"} / {"ev":"beam","clear":bool,"t":ms,"lane":"A"}
//   RX Write  7a1e0003-5b3c-4d8e-9f21-6c0a4b8d2e10  BEEP / PING / SPRINT / STOP

#ifndef LANE_ID
#define LANE_ID "A"
#endif

static const char *laneId() {
  const char *raw = LANE_ID;
  if (raw && raw[0] != '\0' && raw[1] == '\0' && (raw[0] == 'B' || raw[0] == 'b')) return "B";
  return "A";
}

static const char *deviceName() {
  return laneId()[0] == 'B' ? "SpeedGate-B" : "SpeedGate-A";
}
static const BLEUUID kServiceUuid("7a1e0001-5b3c-4d8e-9f21-6c0a4b8d2e10");
static const BLEUUID kTxUuid("7a1e0002-5b3c-4d8e-9f21-6c0a4b8d2e10");
static const BLEUUID kRxUuid("7a1e0003-5b3c-4d8e-9f21-6c0a4b8d2e10");

// true: 遮光で GPIO が LOW（NPN + INPUT_PULLUP）。入光で導通する機種は false。
static const int kPinSensor = 25;
static const bool kSensorActiveLow = true;
static const int kPinBuzzer = 27;
static const uint32_t kDebounceMs = 50;
static const uint32_t kRearmMs = 50;
static const uint32_t kMinGapMs = 200;
static const uint32_t kCountdownStepMs = 1000;

static BLEServer gServer;
static BLECharacteristic gTx;
static BLECharacteristic gRx;

static portMUX_TYPE gMux = portMUX_INITIALIZER_UNLOCKED;
static volatile bool gLevelActive = false;
static volatile bool gEdgeArmed = false;
static volatile int64_t gEdgeUs = 0;

static bool gConnected = false;
static bool gSubscribed = false;
static uint16_t gMtu = 23;
static uint32_t gSeq = 0;
static uint32_t gLastAcceptMs = 0;
static bool gHaveAccept = false;
static bool gWaitingRelease = false;
static int64_t gReleaseStartUs = 0;
static bool gNeedBeamStatus = false;
static bool gBeamStatusValid = false;
static bool gLastBeamClear = true;
static bool gBeamCandPending = false;
static bool gBeamCandActive = false;
static int64_t gBeamCandUs = 0;

static char gCmd[24];
static volatile bool gCmdReady = false;

static bool gToneOn = false;
static int64_t gToneEndUs = 0;

enum SprintPhase : uint8_t { SprintIdle = 0, SprintCount, SprintGo };
static SprintPhase gSprint = SprintIdle;
static int64_t gSprintStartUs = 0;
static int gSprintCue = 0;

static uint32_t nowMs() { return static_cast<uint32_t>(esp_timer_get_time() / 1000); }

static bool IRAM_ATTR levelActive() {
  const int level = gpio_get_level(static_cast<gpio_num_t>(kPinSensor));
  return kSensorActiveLow ? level == 0 : level != 0;
}

static void IRAM_ATTR onSensorChange() {
  const bool active = levelActive();
  const int64_t now = esp_timer_get_time();
  portENTER_CRITICAL_ISR(&gMux);
  gLevelActive = active;
  if (active) {
    gEdgeUs = now;
    gEdgeArmed = true;
  }
  portEXIT_CRITICAL_ISR(&gMux);
}

static void toneOff() {
  ledcWriteTone(static_cast<uint8_t>(kPinBuzzer), 0);
  gToneOn = false;
}

static void toneOn(uint32_t hz, uint32_t ms) {
  ledcWriteTone(static_cast<uint8_t>(kPinBuzzer), hz);
  gToneOn = true;
  gToneEndUs = esp_timer_get_time() + static_cast<int64_t>(ms) * 1000;
}

static void serviceTone() {
  if (gToneOn && esp_timer_get_time() >= gToneEndUs) toneOff();
}

static bool withLane(const char *json, char *out, size_t outSize) {
  if (!json || !out || outSize == 0) return false;
  const size_t len = strlen(json);
  if (len < 2 || json[0] != '{' || json[len - 1] != '}') return false;
  const int written = snprintf(out, outSize, "%.*s,\"lane\":\"%s\"}", static_cast<int>(len - 1), json, laneId());
  return written > 0 && static_cast<size_t>(written) < outSize;
}

static void notifyJson(const char *json) {
  char payload[128];
  if (!withLane(json, payload, sizeof(payload))) {
    Serial.printf("[ble %s] drop: payload too long\n", laneId());
    return;
  }
  Serial.printf("[ble %s] tx %s\n", laneId(), payload);
  if (!gConnected) {
    Serial.printf("[ble %s] drop: not connected\n", laneId());
    return;
  }
  if (!gSubscribed || gTx.getSubscribedCount() == 0) {
    Serial.printf("[ble %s] drop: TX notify is not subscribed\n", laneId());
    return;
  }
  const size_t len = strlen(payload);
  if (gMtu > 3 && len > static_cast<size_t>(gMtu - 3)) {
    Serial.printf("[ble %s] warn: payload %u bytes exceeds MTU-3 (%u)\n", laneId(), static_cast<unsigned>(len),
                  static_cast<unsigned>(gMtu - 3));
  }
  gTx.setValue(payload);
  const BTStatus status = gTx.notify(reinterpret_cast<const uint8_t *>(payload), len);
  if (!status) Serial.printf("[ble %s] notify failed: %s\n", laneId(), status.toString());
}

static void notifyEvent(const char *ev, uint32_t tMs) {
  char buf[96];
  snprintf(buf, sizeof(buf), "{\"ev\":\"%s\",\"t\":%lu}", ev, static_cast<unsigned long>(tMs));
  notifyJson(buf);
}

static bool currentBeamClear() {
  bool active = false;
  portENTER_CRITICAL(&gMux);
  active = gLevelActive;
  portEXIT_CRITICAL(&gMux);
  return !active;
}

static void notifyBeamStatus(bool clear) {
  char buf[80];
  snprintf(buf, sizeof(buf), "{\"ev\":\"beam\",\"clear\":%s,\"t\":%lu}", clear ? "true" : "false",
           static_cast<unsigned long>(nowMs()));
  notifyJson(buf);
  gLastBeamClear = clear;
  gBeamStatusValid = true;
  gBeamCandPending = false;
}

static void serviceBeamStatus() {
  if (gNeedBeamStatus) {
    gNeedBeamStatus = false;
    if (gSubscribed) notifyBeamStatus(currentBeamClear());
  }

  bool active = false;
  portENTER_CRITICAL(&gMux);
  active = gLevelActive;
  portEXIT_CRITICAL(&gMux);

  const int64_t now = esp_timer_get_time();
  if (!gBeamCandPending) {
    const bool clear = !active;
    if (gBeamStatusValid && clear != gLastBeamClear) {
      gBeamCandPending = true;
      gBeamCandActive = active;
      gBeamCandUs = now;
    }
    return;
  }
  if (active != gBeamCandActive) {
    gBeamCandPending = false;
    return;
  }
  if ((now - gBeamCandUs) < static_cast<int64_t>(kDebounceMs) * 1000) return;

  gBeamCandPending = false;
  const bool clear = !gBeamCandActive;
  if (!gBeamStatusValid || clear != gLastBeamClear) {
    if (gSubscribed) notifyBeamStatus(clear);
    else {
      gLastBeamClear = clear;
      gBeamStatusValid = true;
    }
  }
}

static void acceptBeam(int64_t edgeUs) {
  const uint32_t tMs = static_cast<uint32_t>(edgeUs / 1000);
  if (gHaveAccept && (tMs - gLastAcceptMs) < kMinGapMs) {
    Serial.printf("[beam] ignore double-cut dt=%lu ms\n", static_cast<unsigned long>(tMs - gLastAcceptMs));
    return;
  }
  gHaveAccept = true;
  gLastAcceptMs = tMs;
  gSeq++;
  char buf[80];
  snprintf(buf, sizeof(buf), "{\"t\":%lu,\"seq\":%lu}", static_cast<unsigned long>(tMs),
           static_cast<unsigned long>(gSeq));
  Serial.printf("[beam] seq=%lu t=%lu ms edge_us=%lld\n", static_cast<unsigned long>(gSeq),
                static_cast<unsigned long>(tMs), static_cast<long long>(edgeUs));

  if (gSprint == SprintCount) {
    gSprint = SprintIdle;
    toneOn(1397, 220);
    Serial.println("[sprint] false start");
    notifyEvent("foul", tMs);
  } else {
    toneOn(2349, 90);
  }
  notifyJson(buf);
}

static void serviceSensor() {
  serviceBeamStatus();

  bool active = false;
  bool armed = false;
  int64_t edgeUs = 0;
  portENTER_CRITICAL(&gMux);
  active = gLevelActive;
  armed = gEdgeArmed;
  edgeUs = gEdgeUs;
  portEXIT_CRITICAL(&gMux);

  const int64_t now = esp_timer_get_time();
  if (gWaitingRelease) {
    if (active) {
      gReleaseStartUs = 0;
      return;
    }
    if (gReleaseStartUs == 0) gReleaseStartUs = now;
    if ((now - gReleaseStartUs) >= static_cast<int64_t>(kRearmMs) * 1000) {
      gWaitingRelease = false;
      gReleaseStartUs = 0;
      portENTER_CRITICAL(&gMux);
      gEdgeArmed = false;
      portEXIT_CRITICAL(&gMux);
      Serial.println("[beam] rearmed");
    }
    return;
  }

  if (!armed) return;
  if (!active) {
    if ((now - edgeUs) < static_cast<int64_t>(kDebounceMs) * 1000) {
      portENTER_CRITICAL(&gMux);
      if (gEdgeUs == edgeUs) gEdgeArmed = false;
      portEXIT_CRITICAL(&gMux);
      Serial.println("[beam] drop: shorter than debounce");
    }
    return;
  }
  if ((now - edgeUs) < static_cast<int64_t>(kDebounceMs) * 1000) return;

  portENTER_CRITICAL(&gMux);
  gEdgeArmed = false;
  portEXIT_CRITICAL(&gMux);
  gWaitingRelease = true;
  gReleaseStartUs = 0;
  acceptBeam(edgeUs);
}

static void startSprint() {
  gSprint = SprintCount;
  gSprintStartUs = esp_timer_get_time();
  gSprintCue = 0;
  Serial.println("[sprint] countdown");
}

static void stopSprint(const char *why) {
  if (gSprint == SprintIdle) return;
  gSprint = SprintIdle;
  toneOff();
  Serial.printf("[sprint] stop (%s)\n", why);
  notifyEvent("stop", nowMs());
}

static void serviceSprint() {
  if (gSprint != SprintCount) return;
  const int64_t elapsedMs = (esp_timer_get_time() - gSprintStartUs) / 1000;
  while (gSprintCue < 3 && elapsedMs >= static_cast<int64_t>(gSprintCue) * kCountdownStepMs) {
    const int number = 3 - gSprintCue;
    toneOn(2093, 70);
    char buf[80];
    snprintf(buf, sizeof(buf), "{\"ev\":\"tick\",\"n\":%d,\"t\":%lu}", number, static_cast<unsigned long>(nowMs()));
    Serial.printf("[sprint] %d\n", number);
    notifyJson(buf);
    gSprintCue++;
  }
  if (gSprintCue >= 3 && elapsedMs >= 3 * static_cast<int64_t>(kCountdownStepMs)) {
    gSprint = SprintGo;
    toneOn(2637, 280);
    const uint32_t tMs = static_cast<uint32_t>((gSprintStartUs + 3000LL * 1000LL) / 1000);
    char buf[80];
    snprintf(buf, sizeof(buf), "{\"ev\":\"go\",\"t\":%lu}", static_cast<unsigned long>(tMs));
    Serial.printf("[sprint] go t=%lu\n", static_cast<unsigned long>(tMs));
    notifyJson(buf);
  }
}

static void handleCommand(const char *raw) {
  char cmd[24];
  size_t w = 0;
  for (size_t i = 0; raw[i] != '\0' && w + 1 < sizeof(cmd); ++i) {
    const char c = raw[i];
    if (c == '\r' || c == '\n' || c == ' ' || c == '\t') continue;
    cmd[w++] = (c >= 'a' && c <= 'z') ? static_cast<char>(c - 'a' + 'A') : c;
  }
  cmd[w] = '\0';

  Serial.printf("[rx] %s\n", cmd);
  if (strcmp(cmd, "BEEP") == 0) {
    toneOn(2349, 120);
    notifyEvent("beep", nowMs());
  } else if (strcmp(cmd, "PING") == 0) {
    notifyEvent("pong", nowMs());
  } else if (strcmp(cmd, "SPRINT") == 0) {
    startSprint();
  } else if (strcmp(cmd, "STOP") == 0) {
    stopSprint("command");
  } else if (strcmp(cmd, "BEAM") == 0) {
    acceptBeam(esp_timer_get_time());
  } else {
    Serial.printf("[rx] unknown command: %s\n", cmd);
    notifyEvent("err", nowMs());
  }
}

static void serviceCommand() {
  if (!gCmdReady) return;
  char local[24];
  noInterrupts();
  memcpy(local, gCmd, sizeof(local));
  gCmdReady = false;
  interrupts();
  local[sizeof(local) - 1] = '\0';
  handleCommand(local);
}

static void serviceSerial() {
  static char line[32];
  static size_t len = 0;
  while (Serial.available() > 0) {
    const char c = static_cast<char>(Serial.read());
    if (c == '\n' || c == '\r') {
      line[len] = '\0';
      if (len > 0) handleCommand(line);
      len = 0;
    } else if (len + 1 < sizeof(line)) {
      line[len++] = c;
    }
  }
}

static void queueCommand(const String &value) {
  if (value.length() == 0) return;
  if (gCmdReady) {
    Serial.println("[rx] drop: previous command still pending");
    return;
  }
  const size_t n = value.length() < sizeof(gCmd) - 1 ? value.length() : sizeof(gCmd) - 1;
  memcpy(gCmd, value.c_str(), n);
  gCmd[n] = '\0';
  gCmdReady = true;
}

static bool startBle() {
  BTStatus status = BLE.begin(deviceName());
  if (!status) {
    Serial.printf("[ble] begin failed: %s\n", status.toString());
    return false;
  }
  status = BLE.setMTU(185);
  if (!status) Serial.printf("[ble] setMTU failed: %s\n", status.toString());

  gServer = BLE.createServer();
  if (!gServer) {
    Serial.println("[ble] createServer failed");
    return false;
  }

  gServer.onConnect([](BLEServer &server, const BLEConnInfo &conn) {
    gConnected = true;
    gMtu = conn.getMTU();
    Serial.printf("[ble %s] connected %s mtu=%u\n", laneId(), conn.getAddress().toString().c_str(), gMtu);
    (void)server;
  });
  gServer.onDisconnect([](BLEServer &server, const BLEConnInfo &conn, uint8_t reason) {
    gConnected = false;
    gSubscribed = false;
    gMtu = 23;
    Serial.printf("[ble %s] disconnected %s reason=0x%02X\n", laneId(), conn.getAddress().toString().c_str(), reason);
    const BTStatus adv = server.startAdvertising();
    if (!adv) {
      Serial.printf("[ble] re-advertise failed: %s\n", adv.toString());
      const BTStatus again = BLE.startAdvertising();
      if (!again) Serial.printf("[ble] BLE.startAdvertising failed: %s\n", again.toString());
    } else {
      Serial.printf("[ble %s] advertising restarted\n", laneId());
    }
  });
  gServer.onMtuChanged([](BLEServer &server, const BLEConnInfo &conn, uint16_t mtu) {
    gMtu = mtu;
    Serial.printf("[ble %s] mtu %u\n", laneId(), mtu);
    (void)server;
    (void)conn;
  });
  gServer.advertiseOnDisconnect(true);

  BLEService service = gServer.createService(kServiceUuid);
  if (!service) {
    Serial.println("[ble] createService failed");
    return false;
  }

  gTx = service.createCharacteristic(kTxUuid, BLEProperty::Read | BLEProperty::Notify, BLEPermission::ReadOpen);
  gRx = service.createCharacteristic(kRxUuid, BLEProperty::Write | BLEProperty::WriteNR, BLEPermission::WriteOpen);
  if (!gTx || !gRx) {
    Serial.println("[ble] createCharacteristic failed");
    return false;
  }
  char boot[128];
  if (!withLane("{\"ev\":\"boot\"}", boot, sizeof(boot))) {
    Serial.printf("[ble %s] boot payload failed\n", laneId());
    return false;
  }
  gTx.setValue(boot);
  gTx.onSubscribe([](BLECharacteristic &chr, const BLEConnInfo &conn, uint16_t subValue) {
    gSubscribed = (subValue & 0x0001) != 0;
    if (gSubscribed) gNeedBeamStatus = true;
    Serial.printf("[ble %s] subscribe %s value=0x%04X\n", laneId(), conn.getAddress().toString().c_str(), subValue);
    (void)chr;
  });
  gRx.onWrite([](BLECharacteristic &chr, const BLEConnInfo &conn) {
    const String value = chr.getStringValue();
    Serial.printf("[rx] write from %s len=%u\n", conn.getAddress().toString().c_str(),
                  static_cast<unsigned>(value.length()));
    queueCommand(value);
  });

  status = gServer.start();
  if (!status) {
    Serial.printf("[ble] server start failed: %s\n", status.toString());
    return false;
  }

  BLEAdvertising adv = BLE.getAdvertising();
  adv.setName(deviceName());
  adv.addServiceUUID(kServiceUuid);
  status = adv.start();
  if (!status) {
    Serial.printf("[ble] advertising failed: %s\n", status.toString());
    return false;
  }
  Serial.printf("[ble %s] advertising as %s\n", laneId(), BLE.getDeviceName().c_str());
  Serial.printf("[ble %s] service %s\n", laneId(), kServiceUuid.toString().c_str());
  Serial.printf("[ble %s] tx notify %s\n", laneId(), kTxUuid.toString().c_str());
  Serial.printf("[ble %s] rx write %s\n", laneId(), kRxUuid.toString().c_str());
  return true;
}

void setup() {
  Serial.begin(115200);
  delay(200);
  Serial.println();
  Serial.println(deviceName());
  Serial.printf("lane %s\n", laneId());
  Serial.printf("sensor gpio=%d activeLow=%d debounce=%lu ms\n", kPinSensor, kSensorActiveLow ? 1 : 0,
                static_cast<unsigned long>(kDebounceMs));
  Serial.println("serial: BEEP | PING | SPRINT | STOP | BEAM");

  pinMode(kPinBuzzer, OUTPUT);
  digitalWrite(kPinBuzzer, LOW);
  if (!ledcAttach(static_cast<uint8_t>(kPinBuzzer), 2000, 10)) {
    Serial.println("[buzzer] ledcAttach failed");
  }
  toneOff();

  pinMode(kPinSensor, kSensorActiveLow ? INPUT_PULLUP : INPUT_PULLDOWN);
  delay(2);
  gLevelActive = levelActive();
  attachInterrupt(digitalPinToInterrupt(kPinSensor), onSensorChange, CHANGE);
  Serial.printf("[beam] idle level=%s\n", gLevelActive ? "broken" : "clear");

  if (!startBle()) Serial.println("[ble] startup failed");
  Serial.println("ready");
}

void loop() {
  serviceSensor();
  serviceSprint();
  serviceCommand();
  serviceSerial();
  serviceTone();
  delay(1);
}
