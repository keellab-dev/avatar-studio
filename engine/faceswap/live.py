#!/usr/bin/env python3
"""
影分身 Avatar Studio — Deep-Live-Cam 录制时实时换脸服务（stdin/stdout 二进制帧流）
协议：
  - 启动加载完模型后向 stderr 输出 JSON 行 {"event":"ready"}
  - stdin 每帧格式：[8 字节 float64 LE: timestamp t][4 字节 uint32 LE: jpeg_len][jpeg_len 字节 JPEG]
  - stdout 每帧格式：[8 字节 float64 LE: timestamp t][4 字节 uint32 LE: jpeg_len][jpeg_len 字节换脸后 JPEG]
  - 遇到异常或人脸检测不到时原样返回输入帧，保证画面永不卡死。
"""
import argparse, json, os, struct, sys
import cv2
import numpy as np


def log(obj):
    sys.stderr.write(json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stderr.flush()


def sharpen_face(img, bbox):
    """轻量级人脸细节锐化（<1ms），让 128x128 换脸输出在气泡里更通透清晰"""
    h, w = img.shape[:2]
    x1, y1, x2, y2 = [int(v) for v in bbox]
    x1, y1 = max(0, x1), max(0, y1)
    x2, y2 = min(w, x2), min(h, y2)
    if x2 - x1 < 16 or y2 - y1 < 16:
        return img
    roi = img[y1:y2, x1:x2]
    blur = cv2.GaussianBlur(roi, (0, 0), 1.4)
    sharp = cv2.addWeighted(roi, 1.38, blur, -0.38, 0)
    out = img.copy()
    out[y1:y2, x1:x2] = sharp
    return out


def read_exact(stream, n):
    buf = bytearray()
    while len(buf) < n:
        chunk = stream.read(n - len(buf))
        if not chunk:
            return None
        buf.extend(chunk)
    return bytes(buf)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--source", required=True)
    ap.add_argument("--model", default=os.path.expanduser("~/.avatar-studio/models/inswapper_128.onnx"))
    ap.add_argument("--no-occluder", action="store_true", help="关闭 XSeg 防遮挡以换取 ~20fps 极速模式")
    args = ap.parse_args()

    try:
        import onnxruntime as ort
        import insightface
        from insightface.app import FaceAnalysis
        from insightface.app.common import Face
    except ImportError as e:
        log({"event": "error", "message": f"缺少依赖 {e.name}"})
        sys.exit(1)

    if not os.path.exists(args.source) or not os.path.exists(args.model):
        log({"event": "error", "message": "缺少目标人脸图或换脸模型"})
        sys.exit(1)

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
        prov_name = "CoreML-MLProgram"
    else:
        providers = ["CPUExecutionProvider"]
        prov_name = "CPU"

    app = FaceAnalysis(name="buffalo_l", allowed_modules=["detection", "recognition"], providers=providers)
    app.prepare(ctx_id=0, det_size=(224, 224))
    swapper = insightface.model_zoo.get_model(args.model, providers=providers)
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    from occluder import load_occluder
    occluder = None if args.no_occluder else load_occluder(providers)

    src_img = cv2.imread(args.source)
    if src_img is None:
        log({"event": "error", "message": "无法读取目标人脸图片"})
        sys.exit(1)
    src_faces = app.get(src_img)
    if not src_faces:
        app.prepare(ctx_id=0, det_size=(640, 640))
        src_faces = app.get(src_img)
        app.prepare(ctx_id=0, det_size=(224, 224))
    if not src_faces:
        log({"event": "error", "message": "目标图片里没有检测到清晰正面人脸"})
        sys.exit(1)
    src_face = sorted(src_faces, key=lambda f: (f.bbox[2] - f.bbox[0]) * (f.bbox[3] - f.bbox[1]), reverse=True)[0]

    # 预热一次推理管线，避免首帧编译卡顿
    try:
        swapper.get(src_img, src_face, src_face, paste_back=False)
    except Exception:
        pass

    log({"event": "ready", "provider": prov_name})

    stdin = sys.stdin.buffer
    stdout = sys.stdout.buffer
    while True:
        hdr = read_exact(stdin, 12)
        if not hdr:
            break
        t, length = struct.unpack("<dI", hdr)
        if length == 0 or length > 20_000_000:
            break
        jpg = read_exact(stdin, length)
        if not jpg:
            break
        out_jpg = jpg
        try:
            arr = np.frombuffer(jpg, dtype=np.uint8)
            frame = cv2.imdecode(arr, cv2.IMREAD_COLOR)
            if frame is not None:
                # 仅运行人脸检测（跳过每帧无用的 ArcFace 特征提取），配合 CoreML MLProgram 可达 ~20fps
                bboxes, kpss = app.det_model.detect(frame, max_num=1, metric="default")
                if bboxes is not None and len(bboxes) > 0:
                    target = Face(bbox=bboxes[0, :4], kps=kpss[0], det_score=float(bboxes[0, 4]))
                    swapped = swapper.get(frame, target, src_face, paste_back=True)
                    if occluder is not None:
                        swapped = occluder.apply(frame, swapped, target.bbox, stride=1)
                    swapped = sharpen_face(swapped, target.bbox)
                    ok, enc = cv2.imencode(".jpg", swapped, [int(cv2.IMWRITE_JPEG_QUALITY), 85])
                    if ok:
                        out_jpg = enc.tobytes()
        except Exception:
            out_jpg = jpg
        stdout.write(struct.pack("<dI", t, len(out_jpg)))
        stdout.write(out_jpg)
        stdout.flush()


if __name__ == "__main__":
    main()
