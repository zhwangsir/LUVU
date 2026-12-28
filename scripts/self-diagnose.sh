#!/usr/bin/env bash
# LUVU 自检脚本（Electron 版，v0.23 校正：移除 Tauri / 1420 / Rust 遗留文案）
# 用法：bash scripts/self-diagnose.sh
# 输出：/tmp/luvu-diag/ 含 screen.png + 日志/状态摘要

set -e

DIAG=/tmp/luvu-diag
mkdir -p "$DIAG"

echo "=== [1] 截屏（macOS screencapture）==="
/usr/sbin/screencapture -x -t png "$DIAG/screen.png" 2>&1 || true
ls -la "$DIAG/screen.png" 2>&1 || true

echo ""
echo "=== [2] 进程状态 ==="
ps aux | grep -i "luvu" | grep -v grep | head -10 || echo "(no process)"

echo ""
echo "=== [3] 开发端口（electron-vite renderer 5173 / TTS sidecar 5050）==="
lsof -ti:5173 >/dev/null 2>&1 && echo "5173 (electron-vite renderer): open" || echo "5173: closed"
lsof -ti:5050 >/dev/null 2>&1 && echo "5050 (TTS sidecar): open" || echo "5050: closed"

echo ""
echo "=== [4] LLM / ComfyUI / sidecar 探活 ==="
for ep in "http://127.0.0.1:1234/v1/models" "http://127.0.0.1:11434/v1/models" "http://127.0.0.1:8188/system_stats" "http://127.0.0.1:5050/healthz"; do
  code=$(/usr/bin/curl -s -o /dev/null -m 2 -w "%{http_code}" "$ep" 2>/dev/null || echo "000")
  echo "  $code  $ep"
done

echo ""
echo "=== [5] 数据目录 ~/.luvu ==="
if [ -d "$HOME/.luvu" ]; then
  du -sh "$HOME/.luvu" 2>/dev/null || true
  ls -la "$HOME/.luvu" 2>&1 | head -20 || true
  echo "--- chars ---"
  ls -la "$HOME/.luvu/chars" 2>&1 | head -20 || true
else
  echo "  (~/.luvu 不存在 — 可能还在用 Electron 默认 userData 目录)"
  echo "  $HOME/Library/Application Support/LUVU"
fi

echo ""
echo "=== [6] 最近主进程日志（~/.luvu/logs/main.log）==="
if [ -f "$HOME/.luvu/logs/main.log" ]; then
  tail -40 "$HOME/.luvu/logs/main.log"
else
  echo "  (no ~/.luvu/logs/main.log)"
fi

echo ""
echo "=== [7] config.json 摘要（隐藏密钥） ==="
if [ -f "$HOME/.luvu/config.json" ]; then
  python3 - "$HOME/.luvu/config.json" <<'PY' 2>/dev/null || sed -E 's/("llm_api_key"[[:space:]]*:[[:space:]]*")[^"]*"/\1<redacted>"/' "$HOME/.luvu/config.json" | head -40
import json, sys
cfg = json.load(open(sys.argv[1], encoding="utf-8"))
if cfg.get("llm_api_key"):
    cfg["llm_api_key"] = "<redacted>"
print(json.dumps(cfg, ensure_ascii=False, indent=2)[:2000])
PY
else
  echo "  (no ~/.luvu/config.json)"
fi

echo ""
echo "诊断结果已写到 $DIAG/，日志在 ~/.luvu/logs/main.log"
