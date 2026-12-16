#include "web_server.h"

#include "config.h"
#include "sensor_input.h"
#include "timing_engine.h"
#include "web_page.h"

#include <Arduino.h>
#include <WebServer.h>
#include <WiFi.h>
#include <esp_timer.h>
#include <stdio.h>

namespace {

WebServer server(80);
TimingEngine *engine = nullptr;
SensorInput *sensor = nullptr;

const char *kHeaderKeys[] = {"Sec-Fetch-Site"};

bool writeAllowed() {
  if (!server.hasHeader("Sec-Fetch-Site")) return true;
  String site = server.header("Sec-Fetch-Site");
  site.toLowerCase();
  return site == "same-origin" || site == "none";
}

void sendJson(int code, const char *body) {
  server.sendHeader("Cache-Control", "no-store");
  server.sendHeader("Connection", "close");
  server.send(code, "application/json; charset=utf-8", body);
}

bool guardWrite() {
  if (writeAllowed()) return true;
  sendJson(403, "{\"ok\":false,\"error\":\"cross-site\"}");
  return false;
}

const char *resultName(GateResult result) {
  switch (result) {
    case GateResult::Started:
      return "started";
    case GateResult::Finished:
      return "finished";
    case GateResult::FalseStart:
      return "foul";
    case GateResult::Ignored:
      return "ignored";
  }
  return "ignored";
}

void handleIndex() {
  server.sendHeader("Cache-Control", "no-store");
  server.send(200, "text/html; charset=utf-8", WEB_PAGE);
}

void handleState() {
  static char buf[4096];
  const int64_t now = esp_timer_get_time();
  const bool beam = sensor != nullptr && sensor->broken();
  const size_t n = engine->writeStateJson(buf, sizeof(buf), now, beam, cfg::kApSsid, cfg::kFirmwareVersion);
  if (n == 0) {
    sendJson(500, "{\"ok\":false,\"error\":\"state\"}");
    return;
  }
  server.sendHeader("Cache-Control", "no-store");
  server.sendHeader("Connection", "close");
  server.send(200, "application/json; charset=utf-8", buf);
}

void handleStart() {
  if (!guardWrite()) return;
  if (!engine->start(esp_timer_get_time())) {
    sendJson(409, "{\"ok\":false,\"error\":\"busy\"}");
    return;
  }
  sendJson(200, "{\"ok\":true}");
}

void handleReset() {
  if (!guardWrite()) return;
  engine->abort(esp_timer_get_time());
  sendJson(200, "{\"ok\":true}");
}

void handleClear() {
  if (!guardWrite()) return;
  engine->clearRecords();
  sendJson(200, "{\"ok\":true}");
}

void handleModeDash() {
  if (!guardWrite()) return;
  if (!engine->setMode(RunMode::DashCue)) {
    sendJson(409, "{\"ok\":false,\"error\":\"busy\"}");
    return;
  }
  sendJson(200, "{\"ok\":true}");
}

void handleModeShuttle() {
  if (!guardWrite()) return;
  if (!engine->setMode(RunMode::Shuttle)) {
    sendJson(409, "{\"ok\":false,\"error\":\"busy\"}");
    return;
  }
  sendJson(200, "{\"ok\":true}");
}

void handleTestBreak() {
  if (!guardWrite()) return;
  const GateResult result = engine->onGateBreak(kLocalGateId, esp_timer_get_time());
  char body[64];
  snprintf(body, sizeof(body), "{\"ok\":true,\"result\":\"%s\"}", resultName(result));
  sendJson(200, body);
}

void redirectHome() {
  String host = server.hostHeader();
  if (host.length() == 0) host = WiFi.softAPIP().toString();
  server.sendHeader("Location", String("http://") + host + "/", true);
  server.sendHeader("Cache-Control", "no-store");
  server.send(302, "text/plain", "");
}

void handleNotFound() {
  if (server.method() == HTTP_GET) {
    redirectHome();
    return;
  }
  sendJson(404, "{\"ok\":false,\"error\":\"not-found\"}");
}

}  // namespace

void webBegin(TimingEngine &eng, SensorInput &sens) {
  engine = &eng;
  sensor = &sens;
  server.collectHeaders(kHeaderKeys, 1);
  server.on("/", HTTP_GET, handleIndex);
  server.on("/index.html", HTTP_GET, handleIndex);
  server.on("/favicon.ico", HTTP_GET, []() { server.send(204); });
  server.on("/api/state", HTTP_GET, handleState);
  server.on("/api/start", HTTP_POST, handleStart);
  server.on("/api/reset", HTTP_POST, handleReset);
  server.on("/api/records/clear", HTTP_POST, handleClear);
  server.on("/api/mode/dash", HTTP_POST, handleModeDash);
  server.on("/api/mode/shuttle", HTTP_POST, handleModeShuttle);
  server.on("/api/test-break", HTTP_POST, handleTestBreak);
  server.onNotFound(handleNotFound);
  server.begin();
}

void webHandle() { server.handleClient(); }
