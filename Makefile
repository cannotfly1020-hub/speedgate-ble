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
	node --check tools/preview_server.mjs
	node tools/test_audio.mjs

cli: $(BUILD)/engine_cli

preview: cli web
	node tools/preview_server.mjs

clean:
	rm -rf $(BUILD)
