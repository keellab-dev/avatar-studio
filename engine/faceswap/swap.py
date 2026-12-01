#!/usr/bin/env python3
"""
影分身 Avatar Studio — Deep-Live-Cam 本机换脸引擎（InsightFace inswapper_128 + GFPGANv1.4 ONNX + Apple Silicon CoreML）
用法：
  python3 swap.py --source face.jpg --in camera.mp4 --out avatar.mp4 [--no-enhance]
逐行输出 JSON 进度事件，供主进程 app/lib/faceswap.js 消费。
"""
import argparse, json, os, sys, time
import numpy as np


def emit(obj):
    print(json.dumps(obj, ensure_ascii=False), flush=True)


def fail(msg):
    emit({"event": "error", "message": msg})
    sys.exit(1)


class GFPGANEnhancer:
    """基于 GFPGANv1.4.onnx 的纯 ONNXRuntime 人脸清晰度增强器（无需 PyTorch）"""

    def __init__(self, model_path, providers):
        import onnxruntime as ort
        # GFPGAN 在 CoreML 上某些算子可能回退或较慢，优先 CoreML，失败自动回退 CPU
        try:
            self.sess = ort.InferenceSession(model_path, providers=providers)
        except Exception:
            self.sess = ort.InferenceSession(model_path, providers=["CPUExecutionProvider"])
        self.inp_name = self.sess.get_inputs()[0].name
        self.out_name = self.sess.get_outputs()[0].name
        # 预建 512x512 柔和椭圆羽化蒙版，避免贴回边缘出现方框痕
        import cv2
        mask = np.zeros((512, 512), dtype=np.float32)
        cv2.ellipse(mask, (256, 256), (205, 225), 0, 0, 360, 1.0, -1)
        mask = cv2.GaussianBlur(mask, (61, 61), 24)
        self.mask = mask[:, :, None]

    def enhance(self, frame, bbox, blend=0.78):
        import cv2
        h, w = frame.shape[:2]
        x1, y1, x2, y2 = [float(v) for v in bbox]
        cx, cy = (x1 + x2) * 0.5, (y1 + y2) * 0.5
        side = max(x2 - x1, y2 - y1) * 1.45
        if side < 32:
            return frame
        half = side * 0.5
        rx1, ry1 = int(round(cx - half)), int(round(cy - half))
        rx2, ry2 = int(round(cx + half)), int(round(cy + half))
        # 处理越界（镜像填充再裁回）
        pl, pt = max(0, -rx1), max(0, -ry1)
        pr, pb = max(0, rx2 - w), max(0, ry2 - h)
        cx1, cy1 = max(0, rx1), max(0, ry1)
        cx2, cy2 = min(w, rx2), min(h, ry2)
        crop = frame[cy1:cy2, cx1:cx2]
        if crop.size == 0:
            return frame
        if pl or pt or pr or pb:
            crop = cv2.copyMakeBorder(crop, pt, pb, pl, pr, cv2.BORDER_REFLECT_101)
        ch, cw = crop.shape[:2]
        inp = cv2.resize(crop, (512, 512), interpolation=cv2.INTER_LINEAR)
        rgb = cv2.cvtColor(inp, cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
        rgb = (rgb - 0.5) / 0.5
        tensor = np.transpose(rgb, (2, 0, 1))[None, ...]
        out = self.sess.run([self.out_name], {self.inp_name: tensor})[0][0]
        out = np.clip((np.transpose(out, (1, 2, 0)) + 1.0) * 0.5, 0.0, 1.0)
        enh = cv2.cvtColor((out * 255.0).astype(np.uint8), cv2.COLOR_RGB2BGR)
        # 按羽化蒙版柔合到 512x512 再缩回原尺寸
        m = self.mask * blend
        merged = (enh.astype(np.float32) * m + inp.astype(np.float32) * (1.0 - m)).astype(np.uint8)
        restored = cv2.resize(merged, (cw, ch), interpolation=cv2.INTER_AREA)
        # 去掉 padding 部分贴回原帧
        valid = restored[pt:ch - pb if pb else ch, pl:cw - pr if pr else cw]
        res = frame.copy()
        res[cy1:cy2, cx1:cx2] = valid
        return res


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--source", required=True, help="目标人脸图片路径")
    ap.add_argument("--in", dest="inp", required=True, help="输入摄像头视频路径")
    ap.add_argument("--out", required=True, help="输出换脸视频路径")
    ap.add_argument("--model", default=os.path.expanduser("~/.avatar-studio/models/inswapper_128.onnx"))
    ap.add_argument("--gfpgan", default=os.path.expanduser("~/.avatar-studio/models/GFPGANv1.4.onnx"))
    ap.add_argument("--no-enhance", action="store_true", help="关闭 GFPGAN 画质增强")
    ap.add_argument("--no-occluder", action="store_true", help="关闭 XSeg 防遮挡")
    args = ap.parse_args()

    try:
        import cv2
        import onnxruntime as ort
        import insightface
        from insightface.app import FaceAnalysis
        from insightface.app.common import Face
    except ImportError as e:
        fail(f"本机尚未安装 Deep-Live-Cam 依赖（缺少 {e.name}）。请在终端运行：bash engine/faceswap/setup.sh")

    if not os.path.exists(args.source):
        fail(f"找不到目标人脸图片：{args.source}")
    if not os.path.exists(args.inp):
        fail(f"找不到摄像头视频：{args.inp}")
    if not os.path.exists(args.model):
        fail(f"缺少换脸模型 {args.model}，请先运行：bash engine/faceswap/setup.sh")

    avail = ort.get_available_providers()
    cache_dir = os.path.expanduser("~/.avatar-studio/coreml-cache")
    os.makedirs(cache_dir, exist_ok=True)
    if "CoreMLExecutionProvider" in avail:
        coreml_opts = {
            "ModelFormat": "MLProgram",
            "MLComputeUnits": "CPUAndGPU",
            "EnableOnSubgraphs": "1",
            "ModelCacheDirectory": cache_dir,
        }
        providers = [("CoreMLExecutionProvider", coreml_opts), "CPUExecutionProvider"]
        prov_label = "CoreML-GPU"
    else:
        providers = ["CPUExecutionProvider"]
        prov_label = "CPU"
    use_gfpgan = (not args.no_enhance) and os.path.exists(args.gfpgan) and os.path.getsize(args.gfpgan) > 100_000_000
    emit({"event": "progress", "progress": 0.03,
          "message": f"加载换脸模型（{prov_label}{' + GFPGAN 超清增强' if use_gfpgan else ''}）"})

    app = FaceAnalysis(name="buffalo_l", allowed_modules=["detection", "recognition"], providers=providers)
    app.prepare(ctx_id=0, det_size=(640, 640))
    swapper = insightface.model_zoo.get_model(args.model, providers=providers)
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    from occluder import load_occluder
    occluder = None if args.no_occluder else load_occluder(providers)
    enhancer = None
    if use_gfpgan:
        try:
            enhancer = GFPGANEnhancer(args.gfpgan, providers)
        except Exception:
            enhancer = None

    src_img = cv2.imread(args.source)
    if src_img is None:
        fail("无法读取目标人脸图片")
    src_faces = app.get(src_img)
    if not src_faces:
        fail("目标图片里没有检测到清晰正面人脸，请换一张照片")
    src_face = sorted(src_faces, key=lambda f: (f.bbox[2] - f.bbox[0]) * (f.bbox[3] - f.bbox[1]), reverse=True)[0]

    cap = cv2.VideoCapture(args.inp)
    total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT)) or 1
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))

    fourcc = cv2.VideoWriter_fourcc(*"avc1")
    writer = cv2.VideoWriter(args.out, fourcc, fps, (w, h))
    if not writer.isOpened():
        fourcc = cv2.VideoWriter_fourcc(*"mp4v")
        writer = cv2.VideoWriter(args.out, fourcc, fps, (w, h))

    idx = 0
    swapped = 0
    last_emit = 0.0
    tag = "Deep-Live-Cam 超清换脸" if enhancer else "Deep-Live-Cam 本机换脸"
    while True:
        ok, frame = cap.read()
        if not ok:
            break
        bboxes, kpss = app.det_model.detect(frame, max_num=1, metric="default")
        if bboxes is not None and len(bboxes) > 0:
            target = Face(bbox=bboxes[0, :4], kps=kpss[0], det_score=float(bboxes[0, 4]))
            swapped_f = swapper.get(frame, target, src_face, paste_back=True)
            if enhancer is not None:
                try:
                    swapped_f = enhancer.enhance(swapped_f, target.bbox)
                except Exception:
                    pass
            if occluder is not None:
                try:
                    swapped_f = occluder.apply(frame, swapped_f, target.bbox)
                except Exception:
                    pass
            frame = swapped_f
            swapped += 1
        writer.write(frame)
        idx += 1
        now = time.time()
        if now - last_emit > 0.4:
            last_emit = now
            p = min(0.98, 0.05 + 0.93 * (idx / total))
            emit({"event": "progress", "progress": p, "message": f"{tag} {int(idx / total * 100)}%"})

    cap.release()
    writer.release()
    emit({"event": "progress", "progress": 1.0, "message": "换脸完成"})
    emit({"event": "done", "file": args.out, "frames": idx, "swapped": swapped, "enhanced": enhancer is not None})


if __name__ == "__main__":
    main()
