#!/usr/bin/env python3
"""
影分身 Avatar Studio — 高速人脸遮挡分割器
优先使用 occluder.onnx（CoreML-MLProgram 仅 2.3ms/帧，几乎零帧率损耗），自动兼容 xseg_1.onnx。
自动识别手部、手指、话筒、水杯、镜框等遮挡物，把被遮挡区域还原为原画面像素。
"""
import os
import cv2
import numpy as np


class FaceOccluder:
    def __init__(self, model_path, providers):
        import onnxruntime as ort
        try:
            self.sess = ort.InferenceSession(model_path, providers=providers)
        except Exception:
            self.sess = ort.InferenceSession(model_path, providers=["CPUExecutionProvider"])
        inp0 = self.sess.get_inputs()[0]
        self.inp_name = inp0.name
        self.out_name = self.sess.get_outputs()[0].name
        # 自动识别模型布局：occluder.onnx 为 NCHW [1,3,256,256]（输出 logits）；xseg_1.onnx 为 NHWC [1,256,256,3]（输出 0..1）
        self.is_nchw = (len(inp0.shape) == 4 and inp0.shape[1] == 3)
        self._erode_k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
        self._frame_idx = 0
        self._last_mask = None

    def apply(self, orig_frame, swapped_frame, bbox, stride=1):
        """只保留未被遮挡的换脸区域，遮挡物（手指/下巴手势/话筒）还原为 orig_frame"""
        h, w = orig_frame.shape[:2]
        x1, y1, x2, y2 = [float(v) for v in bbox]
        cx, cy = (x1 + x2) * 0.5, (y1 + y2) * 0.5
        side = max(x2 - x1, y2 - y1) * 1.4
        if side < 32:
            return swapped_frame
        half = side * 0.5
        rx1, ry1 = int(round(cx - half)), int(round(cy - half))
        rx2, ry2 = int(round(cx + half)), int(round(cy + half))
        pl, pt = max(0, -rx1), max(0, -ry1)
        pr, pb = max(0, rx2 - w), max(0, ry2 - h)
        cx1, cy1 = max(0, rx1), max(0, ry1)
        cx2, cy2 = min(w, rx2), min(h, ry2)

        orig_crop = orig_frame[cy1:cy2, cx1:cx2]
        swap_crop = swapped_frame[cy1:cy2, cx1:cx2]
        if orig_crop.size == 0:
            return swapped_frame
        if pl or pt or pr or pb:
            orig_pad = cv2.copyMakeBorder(orig_crop, pt, pb, pl, pr, cv2.BORDER_REFLECT_101)
        else:
            orig_pad = orig_crop
        ph, pw = orig_pad.shape[:2]

        run_net = (stride <= 1) or (self._last_mask is None) or (self._frame_idx % stride == 0)
        self._frame_idx += 1
        if run_net:
            inp = cv2.resize(orig_pad, (256, 256), interpolation=cv2.INTER_LINEAR)
            rgb = cv2.cvtColor(inp, cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
            if self.is_nchw:
                tensor = np.transpose(rgb, (2, 0, 1))[None, ...]
                logits = self.sess.run([self.out_name], {self.inp_name: tensor})[0][0, 0]
                mask = 1.0 / (1.0 + np.exp(-np.clip(logits, -20.0, 20.0)))
            else:
                mask = self.sess.run([self.out_name], {self.inp_name: rgb[None, ...]})[0][0, :, :, 0]
                mask = np.clip(mask, 0.0, 1.0)
            mask = cv2.erode(mask.astype(np.float32), self._erode_k, iterations=1)
            mask = cv2.GaussianBlur(mask, (9, 9), 3.0)
            self._last_mask = np.clip(mask, 0.0, 1.0)

        mask_full = cv2.resize(self._last_mask, (pw, ph), interpolation=cv2.INTER_LINEAR)
        valid_mask = mask_full[pt:ph - pb if pb else ph, pl:pw - pr if pr else pw][:, :, None]

        blended = (swap_crop.astype(np.float32) * valid_mask + orig_crop.astype(np.float32) * (1.0 - valid_mask)).astype(np.uint8)
        out = orig_frame.copy()
        out[cy1:cy2, cx1:cx2] = blended
        return out


def load_occluder(providers, model_path=None):
    cands = [
        model_path,
        os.path.expanduser("~/.avatar-studio/models/occluder.onnx"),
        os.path.expanduser("~/.avatar-studio/models/xseg_1.onnx"),
    ]
    for p in cands:
        if p and os.path.exists(p) and os.path.getsize(p) >= 1_000_000:
            try:
                return FaceOccluder(p, providers)
            except Exception:
                continue
    return None
