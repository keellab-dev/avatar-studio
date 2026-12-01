#!/usr/bin/env bash
set -e
# 影分身 Avatar Studio — 一键安装 Deep-Live-Cam 本机换脸环境（Apple Silicon CoreML）
DIR="$(cd "$(dirname "$0")" && pwd)"
VENV="$HOME/.avatar-studio/faceswap-venv"
MODEL_DIR="$HOME/.avatar-studio/models"
mkdir -p "$MODEL_DIR"

# 优先选用 Python 3.11 / 3.12（onnxruntime 与 insightface 预编译轮子最稳定）
PY=""
for cand in /opt/homebrew/opt/python@3.11/bin/python3.11 /opt/homebrew/bin/python3.11 /opt/homebrew/opt/python@3.12/bin/python3.12 /opt/homebrew/bin/python3.12 python3.11 python3.12 python3.10 python3; do
  if command -v "$cand" >/dev/null 2>&1; then
    PY="$(command -v "$cand")"
    break
  elif [ -x "$cand" ]; then
    PY="$cand"
    break
  fi
done
echo "==> 使用 Python：$PY ($("$PY" --version))"

echo "==> 创建 Python 虚拟环境：$VENV"
"$PY" -m venv "$VENV"
"$VENV/bin/pip" install --upgrade pip
"$VENV/bin/pip" install "numpy<2" opencv-python insightface onnxruntime

MODEL="$MODEL_DIR/inswapper_128.onnx"
if [ ! -f "$MODEL" ] || [ "$(stat -f%z "$MODEL" 2>/dev/null || echo 0)" -lt 100000000 ]; then
  echo "==> 下载换脸模型 inswapper_128.onnx（约 554MB）..."
  curl -fL --retry 3 -o "$MODEL" "https://huggingface.co/ezioruan/inswapper_128.onnx/resolve/main/inswapper_128.onnx"
fi

GFPGAN="$MODEL_DIR/GFPGANv1.4.onnx"
if [ ! -f "$GFPGAN" ] || [ "$(stat -f%z "$GFPGAN" 2>/dev/null || echo 0)" -lt 100000000 ]; then
  echo "==> 下载超清人脸增强模型 GFPGANv1.4.onnx（约 324MB）..."
  curl -fL --retry 3 -o "$GFPGAN" "https://huggingface.co/hacksider/deep-live-cam/resolve/main/GFPGANv1.4.onnx" || \
  curl -fL --retry 3 -o "$GFPGAN" "https://huggingface.co/facefusion/models-3.0.0/resolve/main/gfpgan_1.4.onnx"
fi

OCC="$MODEL_DIR/occluder.onnx"
if [ ! -f "$OCC" ] || [ "$(stat -f%z "$OCC" 2>/dev/null || echo 0)" -lt 1000000 ]; then
  echo "==> 下载高速防遮挡穿帮模型 occluder.onnx（约 25MB，CoreML ~2.3ms）..."
  curl -fL --retry 3 -o "$OCC" "https://huggingface.co/OwlMaster/AllFilesRope/resolve/main/occluder.onnx" || \
  curl -fL --retry 3 -o "$OCC" "https://hf-mirror.com/OwlMaster/AllFilesRope/resolve/main/occluder.onnx"
fi

echo "==> 预加载 InsightFace buffalo_l 检测模型..."
"$VENV/bin/python3" -c '
import onnxruntime as ort
from insightface.app import FaceAnalysis
p = [x for x in ["CoreMLExecutionProvider","CPUExecutionProvider"] if x in ort.get_available_providers()] or ["CPUExecutionProvider"]
app = FaceAnalysis(name="buffalo_l", providers=p)
app.prepare(ctx_id=0, det_size=(640, 640))
print("InsightFace ready with providers:", p)
'
echo "✅ Deep-Live-Cam 本机换脸环境已就绪！现在可以在影分身「IP 形象 → 本机换脸」直接使用了。"
