#pragma once

#include <stddef.h>

// tools/embed_web.py が web/index.html から src/web_page.cpp を生成する。
extern const char WEB_PAGE[];
extern const size_t WEB_PAGE_LEN;
