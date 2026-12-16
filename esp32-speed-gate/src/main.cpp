#include "buzzer.h"
#include "config.h"
#include "gate_link.h"
#include "led_display.h"
#include "sensor_input.h"
#include "storage.h"
#include "timing_engine.h"
#include "web_server.h"

#include <Arduino.h>
#include <DNSServer.h>
#include <ESPmDNS.h>
#include <WiFi.h>
#include <esp_timer.h>
#include <esp_wifi.h>
#include <string.h>

static TimingEngine gEngine;
static SensorInput gSensor;
static Buzzer gBuzzer;
static LedDisplay gDisplay;
static GateLink gLink;
static Store gStore;
static DNSServer gDns;

static const char *gateResultName(GateResult result) {
  switch (result) {
    case GateResult::Started:
      return "start";
    case GateResult::Finished:
      return "finish";
    case GateResult::FalseStart:
      return "foul";
    case GateResult::Ignored:
      return "ignore";
  }
  return "ignore";
}

static void serviceSounds() {
  for (;;) {
    const SoundCue cue = gEngine.consumeSound();
    if (cue == SoundCue::None) break;
    gBuzzer.play(cue);
  }
  gBuzzer.update();
}

// センサーの確定エッジを tick より先に渡す。合図前かどうかはエッジ時刻で判定する。
static void serviceSensor(int64_t nowUs) {
  int64_t edge = 0;
  while (gSensor.poll(edge)) {
    const GateResult result = gEngine.onGateBreak(kLocalGateId, edge);
    if (result == GateResult::Ignored) continue;
    Serial.printf("beam result=%s edge_us=%lld\n", gateResultName(result), static_cast<long long>(edge));
    gLink.notifyLocalBreak(edge);
  }

  GateEvent remote{};
  if (gLink.poll(remote)) gEngine.onGateBreak(remote.gateId, remote.edgeUs);

  gEngine.tick(nowUs);
  serviceSounds();
}

static void logTransition() {
  static RunPhase lastPhase = RunPhase::Idle;
  static FinishReason lastReason = FinishReason::None;
  if (gEngine.phase() == lastPhase && gEngine.reason() == lastReason) return;
  lastPhase = gEngine.phase();
  lastReason = gEngine.reason();
  const int64_t now = esp_timer_get_time();
  Serial.printf("state phase=%s reason=%s elapsed_us=%lld records=%u\n", gEngine.phaseName(), gEngine.reasonName(),
                static_cast<long long>(gEngine.elapsedUs(now)), gEngine.recordCount());
}

static void printHelp() {
  Serial.println("commands: start | reset | dash | shuttle | clear | beam | status | help");
}

static void printStatus() {
  const int64_t now = esp_timer_get_time();
  Serial.printf("mode=%s phase=%s reason=%s elapsed_us=%lld beam=%d dropped=%lu records=%u\n", gEngine.modeName(),
                gEngine.phaseName(), gEngine.reasonName(), static_cast<long long>(gEngine.elapsedUs(now)),
                gSensor.broken() ? 1 : 0, static_cast<unsigned long>(gSensor.dropped()), gEngine.recordCount());
  Serial.print("AP http://");
  Serial.println(WiFi.softAPIP());
  if (WiFi.status() == WL_CONNECTED) {
    Serial.print("STA http://");
    Serial.println(WiFi.localIP());
  }
}

static void handleCommand(char *line) {
  const int64_t now = esp_timer_get_time();
  if (strcmp(line, "help") == 0) {
    printHelp();
  } else if (strcmp(line, "start") == 0) {
    if (!gEngine.start(now)) Serial.println("busy");
  } else if (strcmp(line, "reset") == 0) {
    gEngine.abort(now);
  } else if (strcmp(line, "dash") == 0) {
    if (!gEngine.setMode(RunMode::DashCue)) Serial.println("busy");
  } else if (strcmp(line, "shuttle") == 0) {
    if (!gEngine.setMode(RunMode::Shuttle)) Serial.println("busy");
  } else if (strcmp(line, "clear") == 0) {
    gEngine.clearRecords();
  } else if (strcmp(line, "beam") == 0) {
    const GateResult result = gEngine.onGateBreak(kLocalGateId, now);
    Serial.println(gateResultName(result));
    if (result != GateResult::Ignored) gLink.notifyLocalBreak(now);
  } else if (strcmp(line, "status") == 0) {
    printStatus();
  } else {
    Serial.println("unknown");
    printHelp();
  }
  serviceSounds();
}

static void serviceSerial() {
  static char line[48];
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

static void startNetwork() {
  WiFi.persistent(false);
  WiFi.setHostname(cfg::kHostname);
  const bool useSta = cfg::kStaSsid[0] != '\0';
  WiFi.mode(useSta ? WIFI_AP_STA : WIFI_AP);
  WiFi.setSleep(false);
  if (!WiFi.softAP(cfg::kApSsid, cfg::kApPass, cfg::kApChannel, 0, cfg::kApMaxClients)) {
    Serial.println("APの起動に失敗しました");
  }
  esp_wifi_set_ps(WIFI_PS_NONE);
  delay(100);
  Serial.printf("AP: %s  pass: %s\n", cfg::kApSsid, cfg::kApPass);
  Serial.print("URL: http://");
  Serial.println(WiFi.softAPIP());

  if (useSta) {
    WiFi.begin(cfg::kStaSsid, cfg::kStaPass);
    Serial.print("STA接続中");
    for (int i = 0; i < 30 && WiFi.status() != WL_CONNECTED; ++i) {
      delay(200);
      Serial.print('.');
    }
    Serial.println();
    if (WiFi.status() == WL_CONNECTED) {
      Serial.print("STA: http://");
      Serial.println(WiFi.localIP());
    } else {
      Serial.println("STAには繋がりませんでした。APはそのまま使えます");
    }
  }

  if (gDns.start(53, "*", WiFi.softAPIP())) Serial.println("captive portal on");
  if (MDNS.begin(cfg::kHostname)) {
    MDNS.addService("http", "tcp", 80);
    Serial.printf("mDNS: http://%s.local/\n", cfg::kHostname);
  }
}

void setup() {
  Serial.begin(cfg::kSerialBaud);
  delay(200);
  Serial.println();
  Serial.println("スピードゲート");

  gBuzzer.begin(cfg::kPinBuzzer);
  if (!gStore.load(gEngine)) Serial.println("保存された記録はありません");
  if (!gSensor.begin(cfg::kPinSensorA, cfg::kSensorActiveLow, cfg::kDebounceUs)) {
    Serial.println("センサーを初期化できませんでした");
  }
  gDisplay.begin();
  gLink.begin();
  startNetwork();
  webBegin(gEngine, gSensor);
  printHelp();
  Serial.println("ready");
}

void loop() {
  serviceSensor(esp_timer_get_time());
  webHandle();
  serviceSounds();
  gDisplay.render(gEngine, esp_timer_get_time());
  logTransition();
  if (gEngine.takePersistDirty()) gStore.save(gEngine);
  gDns.processNextRequest();
  serviceSerial();
}
