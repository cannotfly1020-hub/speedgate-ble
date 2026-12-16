#pragma once

#include "timing_engine.h"

#include <stddef.h>
#include <stdint.h>

// 版を上げると、起動時に古い記録は読み捨てる。
constexpr uint16_t kStoreVersion = 1;
constexpr uint32_t kStoreMagic = 0x47415445u;  // 'GATE'

struct StoreBlob {
  uint32_t magic;
  uint16_t version;
  uint16_t nextId;
  uint8_t count;
  uint8_t mode;
  uint8_t pad[6];
  StoredRecord records[kMaxRecords];
};

static_assert(sizeof(StoredRecord) == 16, "StoredRecord の並びが変わった");
static_assert(offsetof(StoreBlob, records) == 16, "StoreBlob の位置がずれた");

class Store {
 public:
  // 保存がなければ false。エンジンは初期状態のまま。
  bool load(TimingEngine &engine);
  void save(const TimingEngine &engine);
};
