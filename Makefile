CXX := g++
CXXFLAGS := -std=c++17 -Wall -Wextra -Werror -Iinclude -Isrc
BUILD := build

.PHONY: test web cli preview clean

$(BUILD):
	mkdir -p $(BUILD)

web:
	python3 tools/embed_web.py

$(BUILD)/test_engine: src/timing_engine.cpp tools/test_engine.cpp include/timing_engine.h include/beam_debounce.h src/storage.h | $(BUILD)
	$(CXX) $(CXXFLAGS) -o $@ src/timing_engine.cpp tools/test_engine.cpp

$(BUILD)/engine_cli: src/timing_engine.cpp tools/engine_cli.cpp include/timing_engine.h include/config.h | $(BUILD)
	$(CXX) $(CXXFLAGS) -o $@ src/timing_engine.cpp tools/engine_cli.cpp

test: $(BUILD)/test_engine $(BUILD)/engine_cli web
	$(BUILD)/test_engine
	printf 'state 0\n' | $(BUILD)/engine_cli | grep -q '"phase":"idle"'
	grep -q 'BLE接続' index.html
	grep -q 'CSV出力' index.html
	grep -q 'スタート合図' index.html
	node --check js/audio.js
	node --check js/cue.js
	node --check js/app.js
	node --check js/ble.js
	node --check js/lane-seq.js
	node --check js/queue.js
	node --check js/split-gate.js
	node --check tools/preview_server.mjs
	node --check tools/test_queue.mjs
	node --check tools/test_split_gate.mjs
	node tools/test_audio.mjs
	node tools/test_ble.mjs
	node tools/test_queue.mjs
	node tools/test_split_gate.mjs
	grep -q 'speedgate-ble-20261225-queue-v11' sw.js
	grep -q 'Aスタート→' index.html
	grep -q 'Bゴール' index.html

cli: $(BUILD)/engine_cli

preview: cli web
	node tools/preview_server.mjs

clean:
	rm -rf $(BUILD)
