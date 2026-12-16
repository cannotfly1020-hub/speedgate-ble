#!/usr/bin/env python3
"""web/index.html を src/web_page.cpp に埋め込む。内容が同じなら書き換えない。"""

from pathlib import Path

# python3 tools/embed_web.py では __file__ がある。
# PlatformIO はスクリプトを exec するので __file__ が無く、Import("env") で PROJECT_DIR を取る。
try:
    Import("env")  # type: ignore[name-defined]
    ROOT = Path(env["PROJECT_DIR"])  # type: ignore[name-defined]
except NameError:
    ROOT = Path(__file__).resolve().parent.parent

HTML = ROOT / "web" / "index.html"
OUT = ROOT / "src" / "web_page.cpp"


def generate() -> None:
    data = HTML.read_bytes()
    if not data:
        raise SystemExit(f"empty html: {HTML}")
    lines = ["// Generated from web/index.html by tools/embed_web.py. Edit the HTML, not this file.",
             "#include <stddef.h>",
             "",
             "// const のファイルスコープは既定で内部リンケージになる。extern で他の .cpp から見えるようにする。",
             "extern const char WEB_PAGE[];",
             "extern const size_t WEB_PAGE_LEN;",
             "",
             "const char WEB_PAGE[] = {"]
    for i in range(0, len(data), 20):
        chunk = data[i : i + 20]
        lines.append("  " + ",".join(str(b) for b in chunk) + ",")
    lines.append("  0")
    lines.append("};")
    lines.append("")
    lines.append("const size_t WEB_PAGE_LEN = sizeof(WEB_PAGE) - 1;")
    lines.append("")
    text = "\n".join(lines).encode("utf-8")
    if OUT.exists() and OUT.read_bytes() == text:
        return
    OUT.write_bytes(text)


generate()
