#include "storage.h"

#include <Arduino.h>
#include <Preferences.h>

bool Store::load(TimingEngine &engine) {
  Preferences prefs;
  if (!prefs.begin("speedgate", true)) return false;
  StoreBlob blob{};
  const size_t n = prefs.getBytes("blob", &blob, sizeof(blob));
  prefs.end();
  if (n != sizeof(blob) || blob.magic != kStoreMagic || blob.version != kStoreVersion) return false;
  if (blob.count > kMaxRecords) return false;
  engine.restore(blob.mode, blob.nextId, blob.records, blob.count);
  Serial.printf("records restored: %u\n", static_cast<unsigned>(blob.count));
  return true;
}

void Store::save(const TimingEngine &engine) {
  StoreBlob blob{};
  blob.magic = kStoreMagic;
  blob.version = kStoreVersion;
  blob.nextId = engine.peekNextId();
  blob.count = engine.recordCount();
  blob.mode = static_cast<uint8_t>(engine.mode());
  for (uint8_t i = 0; i < blob.count; ++i) blob.records[i] = engine.record(i);
  Preferences prefs;
  if (!prefs.begin("speedgate", false)) {
    Serial.println("NVSを開けませんでした");
    return;
  }
  const size_t n = prefs.putBytes("blob", &blob, sizeof(blob));
  prefs.end();
  if (n != sizeof(blob)) Serial.println("記録の保存に失敗しました");
}
