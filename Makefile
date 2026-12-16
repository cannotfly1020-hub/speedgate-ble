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
	grep -q 'スピードゲート' web/index.html
	grep -q 'もう一度で消去' web/index.html
	node --check tools/preview_server.mjs

cli: $(BUILD)/engine_cli

preview: cli web
	node tools/preview_server.mjs

clean:
	rm -rf $(BUILD)
