#!/usr/bin/env bash
# 用本机固定的自签名证书「影分身 Local Signing」给打包好的 App 签名。
# 签名固定后，macOS 的屏幕录制 / 摄像头 / 麦克风授权在重新打包后依然有效。
# 证书不存在时退回 ad-hoc 签名（每次打包都要重新授权）。
set -euo pipefail
cd "$(dirname "$0")/.."
APP="dist/mac-arm64/影分身.app"
[[ -d "$APP" ]] || { echo "找不到 $APP"; exit 1; }
ID=$(security find-identity -v -p codesigning 2>/dev/null | awk '/影分身 Local Signing/{print $2; exit}')
[[ -z "$ID" ]] && ID=$(security find-identity -v -p codesigning 2>/dev/null | awk '/Developer ID Application/{print $2; exit}')
[[ -z "$ID" ]] && ID=$(security find-identity -v -p codesigning 2>/dev/null | awk '/Apple Development/{print $2; exit}')
ENGINE="$APP/Contents/Resources/avatar-engine"
if [[ -n "$ID" ]]; then
  # 原生引擎在 Resources 里，--deep 不会给它签名，先单独用同一张证书签上。
  [[ -f "$ENGINE" ]] && codesign --force --sign "$ID" --identifier dev.keellab.avatarstudio.engine "$ENGINE"
  codesign --force --deep --sign "$ID" "$APP"
  echo "已用证书 $ID 签名（含原生引擎）"
else
  [[ -f "$ENGINE" ]] && codesign --force --sign - --identifier dev.keellab.avatarstudio.engine "$ENGINE"
  codesign --force --deep --sign - "$APP"
  echo "⚠ 没找到可用代码签名证书，使用 ad-hoc 签名（重新打包后需要重新授权）"
fi
codesign --verify --deep "$APP" && codesign -d -r- "$APP" 2>&1 | tail -1
