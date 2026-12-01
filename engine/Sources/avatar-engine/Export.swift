import Foundation
import AVFoundation
import CoreImage
import CoreImage.CIFilterBuiltins
import AppKit

// MARK: - 布局（与界面 renderer/layout.js 完全一致，修改时两边同步）

struct Layout {
    struct Canvas {
        var beautify = true
        var aspect = "source"; var padding = 0.06; var radius = 18.0; var shadow = 0.5
        var bg = "gradient"; var colors = ["#3b3f8f", "#c76b98"]; var image: String? = nil
        var crop = CGRect(x: 0, y: 0, width: 1, height: 1) // 归一化裁剪（左上原点）
    }
    struct Bubble {
        var visible = true; var shape = "circle"; var size = 0.24; var x = 0.13; var y = 0.8
        var mirror = true; var border = true; var beauty = false
        var face: [Double]? = nil   // 气泡画面源里的人脸 [cx, cy, h]（归一化，左上原点）；nil = 居中裁切
        var faceK = 0.55            // 人脸高度占气泡高度的比例
        var faceY = 0.55            // 人脸中心在气泡里的高度位置
    }

    /// 气泡从源画面里取的区域（左上原点像素）：有人脸时以人脸为中心，让脸占气泡高度的 k；否则居中裁切
    static func faceCrop(vw: Double, vh: Double, want: Double, face: [Double]?, k: Double, fy: Double = 0.5) -> CGRect {
        guard let f = face, f.count >= 3, f[2] > 0.02 else {
            if vw / vh > want { let w = vh * want; return CGRect(x: (vw - w) / 2, y: 0, width: w, height: vh) }
            let h = vw / want; return CGRect(x: 0, y: (vh - h) / 2, width: vw, height: h)
        }
        var h = f[2] * vh / k, w = h * want
        let s = min(1, vw / w, vh / h); w *= s; h *= s
        let x = min(max(f[0] * vw - w / 2, 0), vw - w)
        let y = min(max(f[1] * vh - h * fy, 0), vh - h)
        return CGRect(x: x, y: y, width: w, height: h)
    }

    /// 画布尺寸：横版以高度为基准，竖版以宽度为基准
    static func canvasSize(srcW: Double, srcH: Double, aspect: String, base: Double) -> CGSize {
        let a: Double
        switch aspect {
        case "16:9": a = 16.0 / 9; case "9:16": a = 9.0 / 16; case "1:1": a = 1
        case "4:3": a = 4.0 / 3; case "3:4": a = 3.0 / 4; case "4:5": a = 4.0 / 5
        default: a = srcW / max(srcH, 1)
        }
        var w: Double, h: Double
        if a >= 1 { h = base; w = h * a } else { w = base; h = w / a }
        return CGSize(width: (Int(w.rounded()) & ~1), height: (Int(h.rounded()) & ~1))
    }

    /// 屏幕画面矩形（左上原点）
    static func contentRect(canvas: CGSize, srcW: Double, srcH: Double, padding: Double) -> CGRect {
        let W = Double(canvas.width), H = Double(canvas.height)
        let pad = padding * min(W, H)
        let s = min((W - 2 * pad) / srcW, (H - 2 * pad) / srcH)
        let cw = srcW * s, ch = srcH * s
        return CGRect(x: (W - cw) / 2, y: (H - ch) / 2, width: cw, height: ch)
    }

    /// 气泡矩形（左上原点）与圆角半径
    static func bubbleRect(canvas: CGSize, b: Bubble, camAspect: Double) -> (CGRect, Double) {
        let W = Double(canvas.width), H = Double(canvas.height)
        let base = min(W, H)
        var bh = b.size * base, bw = bh
        if b.shape == "source" { bw = bh * camAspect }
        let m = 0.02 * base
        let cx = min(max(b.x * W, bw / 2 + m), W - bw / 2 - m)
        let cy = min(max(b.y * H, bh / 2 + m), H - bh / 2 - m)
        let r: Double = b.shape == "circle" ? bw / 2 : (b.shape == "rounded" ? 0.22 * bw : 0.08 * bh)
        return (CGRect(x: cx - bw / 2, y: cy - bh / 2, width: bw, height: bh), r)
    }
}

// MARK: - 光标与运镜（数据由编辑器 renderer/motion.js 算好写进 motion.json，这里只做插值与绘制）

struct MotionData {
    var hz = 60.0, n = 0
    var cur: [Double] = [], cam: [Double] = []
    var clicks: [[Double]] = []
    var rippleDur = 0.5
    var showCursor = false, showRipple = false, size = 1.3
    var blur = 0.0

    init?(path: String?) {
        guard let path, let d = FileManager.default.contents(atPath: path),
              let j = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any] else { return nil }
        hz = j["hz"] as? Double ?? 60; n = j["n"] as? Int ?? 0
        cur = (j["cur"] as? [NSNumber])?.map(\.doubleValue) ?? []
        cam = (j["cam"] as? [NSNumber])?.map(\.doubleValue) ?? []
        clicks = (j["clicks"] as? [[NSNumber]])?.map { $0.map(\.doubleValue) } ?? []
        rippleDur = j["ripple"] as? Double ?? 0.5
        blur = min(0.3, max(0, j["blur"] as? Double ?? 0))
        let c = j["cursor"] as? [String: Any] ?? [:]
        showCursor = c["show"] as? Bool ?? false; showRipple = c["ripple"] as? Bool ?? false; size = c["size"] as? Double ?? 1.3
        guard n > 1, cur.count >= n * 2, cam.count >= n * 3 else { return nil }
    }
    private func at(_ arr: [Double], _ stride: Int, _ t: Double) -> [Double] {
        let f = min(Double(n - 1), max(0, t * hz)), i = Int(f), k = f - Double(i), i2 = min(n - 1, i + 1)
        return (0..<stride).map { c in arr[i * stride + c] + (arr[i2 * stride + c] - arr[i * stride + c]) * k }
    }
    func cursor(_ t: Double) -> CGPoint { let v = at(cur, 2, t); return CGPoint(x: v[0], y: v[1]) }
    /// 视口（归一化，左上原点）
    func view(_ t: Double) -> CGRect { let v = at(cam, 3, t); let w = 1 / v[2]; return CGRect(x: v[0] - w / 2, y: v[1] - w / 2, width: w, height: w) }
    func ripples(_ t: Double) -> [(CGPoint, Double)] {
        clicks.compactMap { c in t >= c[0] && t < c[0] + rippleDur ? (CGPoint(x: c[1], y: c[2]), (t - c[0]) / rippleDur) : nil }
    }
}

// MARK: - 打码（与 editor.js 的 drawMasks 一致：实色 / 马赛克 / 模糊，矩形 / 椭圆）

struct MaskRegion {
    let a, b, x, y, w, h: Double      // 素材时间区间；画面区域（归一化，左上原点）
    let kind: String                  // solid / mosaic / blur
    let shape: String                 // rect / ellipse
    let strength: Double              // 马赛克块比例或模糊 sigma（默认 0.025 / 0.02）
    let color: String                 // 实色填充十六进制（默认 #1c1c1e）
    static func parse(_ v: Any?) -> [MaskRegion] {
        ((v as? [[String: Any]]) ?? []).compactMap { d in
            func n(_ k: String) -> Double? { (d[k] as? NSNumber)?.doubleValue }
            guard let a = n("a"), let b = n("b"), let x = n("x"), let y = n("y"), let w = n("w"), let h = n("h"), b > a, w > 0, h > 0 else { return nil }
            let kind = (d["kind"] as? String) ?? (d["style"] as? String) ?? "mosaic"
            let shape = d["shape"] as? String ?? "rect"
            let defStr = kind == "blur" ? MASK_BLUR : MOSAIC_BLOCK
            let strength = max(0.006, min(0.12, n("strength") ?? defStr))
            let color = (d["color"] as? String) ?? (d["colorHex"] as? String) ?? "#1c1c1e"
            return MaskRegion(a: a, b: b, x: x, y: y, w: w, h: h, kind: kind, shape: shape, strength: strength, color: color)
        }
    }
}
let MOSAIC_BLOCK = 0.025, MASK_BLUR = 0.02

// MARK: - 分段布局（250ms 交叉淡化：both / screen / cam）

struct LayoutSeg {
    let a, b: Double
    let mode: String   // both / screen / cam
    static func parse(_ v: Any?) -> [LayoutSeg] {
        ((v as? [[String: Any]]) ?? []).compactMap { d in
            guard let a = (d["a"] as? NSNumber)?.doubleValue,
                  let b = (d["b"] as? NSNumber)?.doubleValue, b > a else { return nil }
            return LayoutSeg(a: a, b: b, mode: d["mode"] as? String ?? "both")
        }
    }
    static func weights(at t: Double, segs: [LayoutSeg], hasBubble: Bool) -> (screen: Double, cam: Double, hero: Double) {
        func target(_ mode: String) -> (Double, Double, Double) {
            if !hasBubble { return (1, 0, 0) }
            switch mode {
            case "screen": return (1, 0, 0)
            case "cam": return (0, 0, 1)
            default: return (1, 1, 0)
            }
        }
        guard !segs.isEmpty else { return target("both") }
        let fade = 0.25
        // 找到覆盖 t 的段或最近的边界，做 250ms 线性交叉淡化
        func modeAt(_ x: Double) -> String {
            for s in segs where x >= s.a && x < s.b { return s.mode }
            return "both"
        }
        let cur = modeAt(t)
        // 检查距离任何切点是否在 fade/2 内
        var bestDist = fade
        var edgeT: Double? = nil
        for s in segs {
            for e in [s.a, s.b] {
                let d = abs(t - e)
                if d < fade / 2 && d < bestDist { bestDist = d; edgeT = e }
            }
        }
        guard let et = edgeT else { return target(cur) }
        let m0 = modeAt(et - 0.001), m1 = modeAt(et + 0.001)
        if m0 == m1 { return target(cur) }
        let k = max(0, min(1, (t - (et - fade / 2)) / fade))
        let w0 = target(m0), w1 = target(m1)
        return (w0.0 + (w1.0 - w0.0) * k, w0.1 + (w1.1 - w0.1) * k, w0.2 + (w1.2 - w0.2) * k)
    }
}

// MARK: - 分段音频（源时间区间，mic / sys 为 nil 表示跟随全局）

struct AudioSeg {
    let a, b: Double
    let mic: Double?
    let sys: Double?
    static func parse(_ v: Any?) -> [AudioSeg] {
        ((v as? [[String: Any]]) ?? []).compactMap { d in
            guard let a = (d["a"] as? NSNumber)?.doubleValue,
                  let b = (d["b"] as? NSNumber)?.doubleValue, b > a else { return nil }
            let mic = (d["mic"] as? NSNumber)?.doubleValue
            let sys = (d["sys"] as? NSNumber)?.doubleValue
            return AudioSeg(a: a, b: b, mic: mic, sys: sys)
        }
    }
}

// MARK: - 烧录字幕（成片时间轴）

struct SubtitleCue {
    let start, end: Double
    let text: String
}

struct SubtitleConfig {
    let burnIn: Bool
    let position: String   // top / center / bottom
    let size: String       // small / medium / large
    let bg: Bool
    let cues: [SubtitleCue]

    static func parse(_ v: Any?) -> SubtitleConfig? {
        guard let d = v as? [String: Any], (d["burnIn"] as? Bool) == true else { return nil }
        let cues: [SubtitleCue] = ((d["cues"] as? [[String: Any]]) ?? []).compactMap { c in
            guard let s = (c["start"] as? NSNumber)?.doubleValue,
                  let e = (c["end"] as? NSNumber)?.doubleValue,
                  let text = c["text"] as? String, !text.isEmpty, e > s else { return nil }
            return SubtitleCue(start: s, end: e, text: text)
        }
        guard !cues.isEmpty else { return nil }
        return SubtitleConfig(
            burnIn: true,
            position: d["position"] as? String ?? "bottom",
            size: d["size"] as? String ?? "medium",
            bg: d["bg"] as? Bool ?? true,
            cues: cues
        )
    }

    func text(at t: Double) -> String? {
        for c in cues where t >= c.start && t < c.end { return c.text }
        return nil
    }
}

/// 光标箭头（单位高度 1，尖端在原点，左上原点）——与 renderer/motion.js 的 ARROW 一致
let ARROW: [CGPoint] = [[0, 0], [0, 0.83], [0.21, 0.65], [0.35, 0.97], [0.48, 0.91], [0.35, 0.6], [0.62, 0.6]].map { CGPoint(x: $0[0], y: $0[1]) }

// MARK: - 自定义合成指令

final class StudioInstruction: NSObject, AVVideoCompositionInstructionProtocol {
    let timeRange: CMTimeRange
    let enablePostProcessing = false
    let containsTweening = true
    let requiredSourceTrackIDs: [NSValue]?
    let passthroughTrackID: CMPersistentTrackID = kCMPersistentTrackID_Invalid
    let screenID: CMPersistentTrackID
    let bubbleID: CMPersistentTrackID
    let canvas: Layout.Canvas
    let bubble: Layout.Bubble
    let srcSize: CGSize
    let camAspect: Double
    let bgImage: CIImage?
    let motion: MotionData?
    let keep: [[Double]]      // 保留片段 [素材起, 素材止, 倍速]，用来把合成时间换算回素材时间
    let masks: [MaskRegion]
    let layoutSegs: [LayoutSeg]
    let subtitle: SubtitleConfig?
    var frameDur = 1.0 / 30   // 输出帧间隔，运动模糊按一帧内镜头移动的距离算

    init(range: CMTimeRange, screenID: CMPersistentTrackID, bubbleID: CMPersistentTrackID,
         canvas: Layout.Canvas, bubble: Layout.Bubble, srcSize: CGSize, camAspect: Double,
         motion: MotionData? = nil, keep: [[Double]] = [], masks: [MaskRegion] = [],
         layoutSegs: [LayoutSeg] = [], subtitle: SubtitleConfig? = nil) {
        self.motion = motion; self.keep = keep; self.masks = masks
        self.layoutSegs = layoutSegs; self.subtitle = subtitle
        timeRange = range
        self.screenID = screenID; self.bubbleID = bubbleID
        self.canvas = canvas; self.bubble = bubble; self.srcSize = srcSize; self.camAspect = camAspect
        var ids = [NSNumber(value: screenID)]
        if bubbleID != kCMPersistentTrackID_Invalid { ids.append(NSNumber(value: bubbleID)) }
        requiredSourceTrackIDs = ids
        if canvas.bg == "image", let p = canvas.image { bgImage = CIImage(contentsOf: URL(fileURLWithPath: p)) } else { bgImage = nil }
    }

    /// 合成时间 → 屏幕轨素材时间
    func sourceTime(_ t: Double) -> Double {
        var acc = 0.0
        for k in keep {
            let r = k.count > 2 ? k[2] : 1, len = (k[1] - k[0]) / r
            if t < acc + len { return k[0] + (t - acc) * r }
            acc += len
        }
        return keep.last?[1] ?? t
    }
    /// 合成时间处的倍速
    func rate(_ t: Double) -> Double {
        var acc = 0.0
        for k in keep {
            let r = k.count > 2 ? k[2] : 1, len = (k[1] - k[0]) / r
            if t < acc + len { return r }
            acc += len
        }
        return 1
    }
}

// MARK: - 合成器（Core Image）

final class StudioCompositor: NSObject, AVVideoCompositing {
    let ci = CIContext(options: [.cacheIntermediates: false])
    let sourcePixelBufferAttributes: [String: Any]? = [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA]
    let requiredPixelBufferAttributesForRenderContext: [String: Any] = [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA]
    var renderSize = CGSize.zero
    let q = DispatchQueue(label: "compositor", attributes: .concurrent)
    // 静态层缓存：壁纸 + 屏幕阴影 + 气泡阴影/描边，整段导出只渲染一次（模糊很贵）
    private let cacheLock = NSLock()
    private var staticKey: ObjectIdentifier?
    private var staticLayer: CIImage?

    func renderContextChanged(_ ctx: AVVideoCompositionRenderContext) {
        cacheLock.lock(); renderSize = ctx.size; staticKey = nil; staticLayer = nil; cacheLock.unlock()
    }

    func staticBackground(_ ins: StudioInstruction) -> CIImage {
        cacheLock.lock(); defer { cacheLock.unlock() }
        if staticKey == ObjectIdentifier(ins), let s = staticLayer { return s }
        let img = composeStatic(ins)
        let full = CGRect(origin: .zero, size: renderSize)
        let s: CIImage
        if let cg = ci.createCGImage(img, from: full) { s = CIImage(cgImage: cg) } else { s = img }
        staticKey = ObjectIdentifier(ins); staticLayer = s
        return s
    }

    func startRequest(_ req: AVAsynchronousVideoCompositionRequest) {
        q.async { [self] in
            guard let ins = req.videoCompositionInstruction as? StudioInstruction,
                  let out = req.renderContext.newPixelBuffer() else {
                req.finish(with: NSError(domain: "compositor", code: 1)); return
            }
            let img = compose(ins, time: req.compositionTime.seconds, screen: req.sourceFrame(byTrackID: ins.screenID),
                              bubble: ins.bubbleID == kCMPersistentTrackID_Invalid ? nil : req.sourceFrame(byTrackID: ins.bubbleID))
            ci.render(img, to: out, bounds: CGRect(origin: .zero, size: renderSize), colorSpace: CGColorSpaceCreateDeviceRGB())
            req.finish(withComposedVideoFrame: out)
        }
    }

    // 左上原点矩形 → Core Image 左下原点
    func flip(_ r: CGRect) -> CGRect { CGRect(x: r.minX, y: renderSize.height - r.maxY, width: r.width, height: r.height) }

    func roundedMask(_ r: CGRect, _ radius: Double) -> CIImage {
        let f = CIFilter.roundedRectangleGenerator()
        f.extent = r; f.radius = Float(radius); f.color = .white
        return f.outputImage ?? CIImage.empty()
    }

    func background(_ ins: StudioInstruction) -> CIImage {
        let full = CGRect(origin: .zero, size: renderSize)
        if let bg = ins.bgImage {
            let s = max(full.width / bg.extent.width, full.height / bg.extent.height)
            let scaled = bg.transformed(by: CGAffineTransform(scaleX: s, y: s))
            let dx = (full.width - scaled.extent.width) / 2 - scaled.extent.minX
            let dy = (full.height - scaled.extent.height) / 2 - scaled.extent.minY
            return scaled.transformed(by: CGAffineTransform(translationX: dx, y: dy)).cropped(to: full)
        }
        let c0 = CIColor(cgColor: NSColor(hex: ins.canvas.colors.first ?? "#333").cgColor)
        let c1 = CIColor(cgColor: NSColor(hex: ins.canvas.colors.last ?? "#555").cgColor)
        let g = CIFilter.linearGradient()
        g.point0 = CGPoint(x: 0, y: full.height); g.point1 = CGPoint(x: full.width, y: 0)
        g.color0 = c0; g.color1 = c1
        return (g.outputImage ?? CIImage(color: c0)).cropped(to: full)
    }

    func shadowOf(_ r: CGRect, _ radius: Double, alpha: Double, sigma: Double) -> CIImage {
        roundedMask(r, radius)
            .applyingFilter("CIColorMatrix", parameters: ["inputRVector": CIVector(x: 0, y: 0, z: 0, w: 0),
                                                          "inputGVector": CIVector(x: 0, y: 0, z: 0, w: 0),
                                                          "inputBVector": CIVector(x: 0, y: 0, z: 0, w: 0),
                                                          "inputAVector": CIVector(x: 0, y: 0, z: 0, w: CGFloat(alpha))])
            .applyingGaussianBlur(sigma: sigma)
    }

    /// 不随时间变化的部分
    func composeStatic(_ ins: StudioInstruction) -> CIImage {
        let full = CGRect(origin: .zero, size: renderSize)
        if !ins.canvas.beautify {
            return CIImage(color: .black).cropped(to: full)
        }
        let k = min(renderSize.width, renderSize.height) / 1080
        var img = background(ins)
        let cr = Layout.contentRect(canvas: renderSize, srcW: ins.srcSize.width, srcH: ins.srcSize.height, padding: ins.canvas.padding)
        if ins.canvas.shadow > 0.01 && ins.layoutSegs.isEmpty {
            let s = ins.canvas.shadow
            img = shadowOf(flip(cr).offsetBy(dx: 0, dy: -18 * k * s), ins.canvas.radius * k, alpha: 0.55 * s, sigma: 22 * k * s).composited(over: img)
        }
        if ins.bubble.visible, ins.bubbleID != kCMPersistentTrackID_Invalid, ins.layoutSegs.isEmpty {
            let (br, rad) = Layout.bubbleRect(canvas: renderSize, b: ins.bubble, camAspect: ins.camAspect)
            let bw = ins.bubble.border ? max(2, 0.018 * br.height) : 0
            let ring = flip(br).insetBy(dx: -bw, dy: -bw)
            img = shadowOf(ring.offsetBy(dx: 0, dy: -6 * k), rad + bw, alpha: 0.35, sigma: 10 * k).composited(over: img)
            if bw > 0 { img = roundedMask(ring, rad + bw).composited(over: img) }
        }
        return img.cropped(to: full)
    }

    // 字幕贴图缓存
    private var subtitleCache: [String: CIImage] = [:]

    func subtitleImage(_ text: String, cfg: SubtitleConfig) -> CIImage {
        let key = "\(Int(renderSize.width))x\(Int(renderSize.height))|\(cfg.position)|\(cfg.size)|\(cfg.bg)|\(text)"
        cacheLock.lock()
        if let c = subtitleCache[key] { cacheLock.unlock(); return c }
        cacheLock.unlock()

        let W = Int(renderSize.width), H = Int(renderSize.height)
        let baseScale: Double = cfg.size == "small" ? 0.032 : (cfg.size == "large" ? 0.056 : 0.043)
        let fontSize = max(16.0, Double(min(W, H)) * baseScale)
        let font = NSFont.systemFont(ofSize: fontSize, weight: .bold)
        let para = NSMutableParagraphStyle()
        para.alignment = .center
        para.lineBreakMode = .byWordWrapping

        let strokeAttrs: [NSAttributedString.Key: Any] = [
            .font: font, .paragraphStyle: para,
            .foregroundColor: NSColor.white,
            .strokeColor: NSColor.black.withAlphaComponent(0.75),
            .strokeWidth: -3.5,
        ]
        let attrStr = NSAttributedString(string: text, attributes: strokeAttrs)
        let maxW = Double(W) * 0.86
        let bounds = attrStr.boundingRect(with: CGSize(width: maxW, height: Double(H) * 0.35),
                                          options: [.usesLineFragmentOrigin, .usesFontLeading])
        let padX = fontSize * 0.55, padY = fontSize * 0.28
        let bw = ceil(bounds.width + padX * 2), bh = ceil(bounds.height + padY * 2)
        let cs = CGColorSpaceCreateDeviceRGB()
        guard let ctx = CGContext(data: nil, width: max(2, Int(bw)), height: max(2, Int(bh)),
                                  bitsPerComponent: 8, bytesPerRow: 0, space: cs,
                                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return CIImage.empty() }
        let nsCtx = NSGraphicsContext(cgContext: ctx, flipped: false)
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = nsCtx
        if cfg.bg {
            let bgPath = NSBezierPath(roundedRect: NSRect(x: 0, y: 0, width: bw, height: bh),
                                      xRadius: fontSize * 0.32, yRadius: fontSize * 0.32)
            NSColor.black.withAlphaComponent(0.62).setFill()
            bgPath.fill()
        }
        attrStr.draw(with: NSRect(x: padX, y: padY, width: bw - padX * 2, height: bh - padY * 2),
                     options: [.usesLineFragmentOrigin, .usesFontLeading])
        NSGraphicsContext.restoreGraphicsState()

        guard let cg = ctx.makeImage() else { return CIImage.empty() }
        let x = (Double(W) - bw) / 2
        let margin = Double(H) * 0.06
        let y: Double
        switch cfg.position {
        case "top": y = Double(H) - margin - bh
        case "center": y = (Double(H) - bh) / 2
        default: y = margin
        }
        let img = CIImage(cgImage: cg).transformed(by: CGAffineTransform(translationX: x, y: y))
        cacheLock.lock()
        if subtitleCache.count > 64 { subtitleCache.removeAll() }
        subtitleCache[key] = img
        cacheLock.unlock()
        return img
    }

    func applyNaturalBeauty(_ img: CIImage) -> CIImage {
        let e = img.extent
        let soft = img.clampedToExtent().applyingGaussianBlur(sigma: max(1.5, min(e.width, e.height) * 0.004)).cropped(to: e)
        let blended = withAlpha(soft, 0.28).composited(over: img)
        return blended.applyingFilter("CIColorControls", parameters: [
            kCIInputBrightnessKey: 0.035,
            kCIInputContrastKey: 1.03,
            kCIInputSaturationKey: 1.06,
        ]).cropped(to: e)
    }

    func ellipseMask(_ r: CGRect) -> CIImage {
        let W = max(2, Int(ceil(r.width))), H = max(2, Int(ceil(r.height)))
        let cs = CGColorSpaceCreateDeviceRGB()
        guard let ctx = CGContext(data: nil, width: W, height: H, bitsPerComponent: 8, bytesPerRow: 0, space: cs,
                                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return CIImage.empty() }
        ctx.setFillColor(CGColor(gray: 1, alpha: 1))
        ctx.fillEllipse(in: CGRect(x: 0, y: 0, width: Double(W), height: Double(H)))
        guard let cg = ctx.makeImage() else { return CIImage.empty() }
        return CIImage(cgImage: cg).transformed(by: CGAffineTransform(translationX: r.minX, y: r.minY))
    }

    // 光标 / 波纹贴图缓存（按像素高度）
    private var arrowCache: [Int: CIImage] = [:]
    private var ringImage: CIImage?
    static let R0 = 256.0
    static let ZOOM_K = 60.0

    /// 光标箭头贴图：白色描边 + 黑色填充 + 投影；返回贴图与尖端在贴图里的位置（左下原点）
    func arrowImage(_ h: Double) -> (CIImage, CGPoint) {
        let key = max(4, Int(h.rounded()))
        let ch = Double(key), pad = ch * 0.3
        let W = Int((0.62 * ch + 2 * pad).rounded(.up)), H = Int((ch + 2 * pad).rounded(.up))
        let tip = CGPoint(x: pad, y: Double(H) - pad)
        cacheLock.lock(); defer { cacheLock.unlock() }
        if let c = arrowCache[key] { return (c, tip) }
        let cs = CGColorSpaceCreateDeviceRGB()
        guard let ctx = CGContext(data: nil, width: W, height: H, bitsPerComponent: 8, bytesPerRow: 0, space: cs,
                                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return (CIImage.empty(), tip) }
        let path = CGMutablePath()
        for (i, p) in ARROW.enumerated() {
            let q = CGPoint(x: pad + p.x * ch, y: Double(H) - (pad + p.y * ch))
            if i == 0 { path.move(to: q) } else { path.addLine(to: q) }
        }
        path.closeSubpath()
        ctx.setLineJoin(.round)
        ctx.saveGState()
        ctx.setShadow(offset: CGSize(width: 0, height: -0.05 * ch), blur: 0.12 * ch, color: CGColor(gray: 0, alpha: 0.35))
        ctx.addPath(path); ctx.setLineWidth(0.14 * ch); ctx.setStrokeColor(CGColor(gray: 1, alpha: 1)); ctx.strokePath()
        ctx.restoreGState()
        ctx.addPath(path); ctx.setFillColor(CGColor(gray: 0, alpha: 1)); ctx.fillPath()
        let img = ctx.makeImage().map { CIImage(cgImage: $0) } ?? CIImage.empty()
        arrowCache[key] = img
        return (img, tip)
    }

    /// 波纹贴图（半径 R0，中心在贴图中心）：半透明白底 + 深色外圈 + 白色内圈
    func ring() -> CIImage {
        cacheLock.lock(); defer { cacheLock.unlock() }
        if let r = ringImage { return r }
        let R = Self.R0, S = Int(R * 2.4)
        let cs = CGColorSpaceCreateDeviceRGB()
        guard let ctx = CGContext(data: nil, width: S, height: S, bitsPerComponent: 8, bytesPerRow: 0, space: cs,
                                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return CIImage.empty() }
        let c = CGRect(x: Double(S) / 2 - R, y: Double(S) / 2 - R, width: 2 * R, height: 2 * R)
        ctx.setFillColor(CGColor(gray: 1, alpha: 0.22)); ctx.fillEllipse(in: c)
        ctx.setLineWidth(0.14 * R); ctx.setStrokeColor(CGColor(gray: 0, alpha: 0.35)); ctx.strokeEllipse(in: c)
        ctx.setLineWidth(0.06 * R); ctx.setStrokeColor(CGColor(gray: 1, alpha: 0.95)); ctx.strokeEllipse(in: c)
        let img = ctx.makeImage().map { CIImage(cgImage: $0) } ?? CIImage.empty()
        ringImage = img
        return img
    }

    func withAlpha(_ img: CIImage, _ a: Double) -> CIImage {
        img.applyingFilter("CIColorMatrix", parameters: [
            "inputRVector": CIVector(x: CGFloat(a), y: 0, z: 0, w: 0), "inputGVector": CIVector(x: 0, y: CGFloat(a), z: 0, w: 0),
            "inputBVector": CIVector(x: 0, y: 0, z: CGFloat(a), w: 0), "inputAVector": CIVector(x: 0, y: 0, z: 0, w: CGFloat(a))])
    }

    /// 在屏幕画面上叠加波纹和光标（cr 为画面矩形，左上原点；view 为运镜视口；crop 为屏幕裁剪区）
    func pointerLayer(_ m: MotionData, t: Double, cr: CGRect, view: CGRect, crop: CGRect = CGRect(x: 0, y: 0, width: 1, height: 1)) -> CIImage? {
        var out: CIImage? = nil
        let ch = m.size * 0.022 * cr.height / view.height
        func map(_ p: CGPoint) -> CGPoint {   // 全屏归一化 → 裁剪区归一化 → Core Image 坐标（左下原点）
            let cx = (p.x - crop.minX) / max(crop.width, 0.001)
            let cy = (p.y - crop.minY) / max(crop.height, 0.001)
            let x = cr.minX + (cx - view.minX) / view.width * cr.width
            let y = cr.minY + (cy - view.minY) / view.height * cr.height
            return CGPoint(x: x, y: renderSize.height - y)
        }
        if m.showRipple {
            let base = ring()
            for (p, prog) in m.ripples(t) {
                let rad = (0.35 + 0.65 * prog) * 1.6 * ch, a = 1 - prog
                let k = rad / Self.R0, c = map(p)
                let img = withAlpha(base, a)
                    .transformed(by: CGAffineTransform(translationX: -base.extent.midX, y: -base.extent.midY))
                    .transformed(by: CGAffineTransform(scaleX: k, y: k))
                    .transformed(by: CGAffineTransform(translationX: c.x, y: c.y))
                out = out.map { img.composited(over: $0) } ?? img
            }
        }
        if m.showCursor {
            let (img, tip) = arrowImage(ch)
            let c = map(m.cursor(t))
            let placed = img.transformed(by: CGAffineTransform(translationX: c.x - tip.x, y: c.y - tip.y))
            out = out.map { placed.composited(over: $0) } ?? placed
        }
        return out
    }

    /// 运动模糊：按这一帧里镜头的平移和缩放速度，给屏幕画面加方向模糊和放射模糊（光标在之后叠加，保持清晰）。
    /// 快门比例 = blur × 5（8% ≈ 0.4 帧），模糊长度 = 快门 × 一帧内画面移动的像素。
    func motionBlurred(_ img: CIImage, _ m: MotionData, t: Double, dt: Double, cr: CGRect, crCI: CGRect) -> CIImage {
        let v0 = m.view(t - dt), v1 = m.view(t)
        let shutter = min(1, m.blur * 5)
        var out = img
        // 平移：画面朝镜头移动的反方向走
        let dx = -(v1.midX - v0.midX) / v1.width * cr.width
        let dy = -(v1.midY - v0.midY) / v1.height * cr.height        // 左上原点，向下为正
        let pan = shutter * hypot(dx, dy)
        if pan > 0.6 {
            out = out.clampedToExtent()
                .applyingFilter("CIMotionBlur", parameters: [kCIInputRadiusKey: min(pan, 120), kCIInputAngleKey: atan2(-dy, dx)])
                .cropped(to: crCI)
        }
        // 缩放：以画面中心做放射模糊。CIZoomBlur 的拖影长度随离中心的距离增长，amount 是比例而不是像素，
        // 所以按「一帧内的相对缩放 × 快门 × 系数」取一个小值（ZOOM_K 由实测导出帧定）
        let rel = abs(v0.width - v1.width) / max(v1.width, 0.001)       // 视口宽度的相对变化 = 缩放速度
        let zoom = shutter * rel * Self.ZOOM_K * Double(min(cr.width, cr.height)) / 1080
        if zoom > 0.15 {
            out = out.clampedToExtent()
                .applyingFilter("CIZoomBlur", parameters: [kCIInputCenterKey: CIVector(x: crCI.midX, y: crCI.midY), kCIInputAmountKey: min(zoom, 6)])
                .cropped(to: crCI)
        }
        return out
    }

    /// 在原始屏幕画面上打码（在裁剪和运镜之前，所以推近时码跟着画面走）
    func applyMasks(_ img: CIImage, _ masks: [MaskRegion], t: Double) -> CIImage {
        var out = img
        let E = img.extent, unit = min(E.width, E.height)
        for m in masks where t >= m.a && t < m.b {
            let r = CGRect(x: E.minX + m.x * E.width, y: E.minY + (1 - m.y - m.h) * E.height,
                           width: m.w * E.width, height: m.h * E.height).intersection(E)
            guard r.width >= 2, r.height >= 2 else { continue }
            let fx: CIImage
            if m.kind == "solid" {
                let c = CIColor(cgColor: NSColor(hex: m.color).cgColor)
                fx = CIImage(color: c).cropped(to: r)
            } else if m.kind == "blur" {
                fx = img.clampedToExtent().applyingGaussianBlur(sigma: m.strength * unit).cropped(to: r)
            } else {
                // 网格从区域左上角开始，和预览一致
                fx = img.clampedToExtent().applyingFilter("CIPixellate", parameters: [
                    kCIInputScaleKey: max(4, m.strength * unit), kCIInputCenterKey: CIVector(x: r.minX, y: r.maxY)]).cropped(to: r)
            }
            if m.shape == "ellipse" {
                let masked = fx.applyingFilter("CIBlendWithMask", parameters: [
                    kCIInputBackgroundImageKey: CIImage.empty(), kCIInputMaskImageKey: ellipseMask(r)])
                out = masked.composited(over: out)
            } else {
                out = fx.composited(over: out)
            }
        }
        return out
    }

    func compose(_ ins: StudioInstruction, time: Double, screen: CVPixelBuffer?, bubble: CVPixelBuffer?) -> CIImage {
        let k = min(renderSize.width, renderSize.height) / 1080
        var img = staticBackground(ins)
        let srcT = ins.sourceTime(time)
        let hasBubble = ins.canvas.beautify && ins.bubble.visible && bubble != nil
        let w = LayoutSeg.weights(at: srcT, segs: ins.layoutSegs, hasBubble: hasBubble)

        // 屏幕画面
        let pad = ins.canvas.beautify ? ins.canvas.padding : 0
        let cr = Layout.contentRect(canvas: renderSize, srcW: ins.srcSize.width, srcH: ins.srcSize.height, padding: pad)
        let r = ins.canvas.beautify ? ins.canvas.radius * k : 0
        let crCI = flip(cr)
        if w.screen > 0.005, let sp = screen {
            if ins.canvas.beautify && !ins.layoutSegs.isEmpty && ins.canvas.shadow > 0.01 {
                let s = ins.canvas.shadow
                let sh = shadowOf(crCI.offsetBy(dx: 0, dy: -18 * k * s), r, alpha: 0.55 * s * w.screen, sigma: 22 * k * s)
                img = sh.composited(over: img)
            }
            var s = CIImage(cvPixelBuffer: sp)
            if !ins.masks.isEmpty { s = applyMasks(s, ins.masks, t: srcT) }
            let crop = ins.canvas.crop
            if crop.width < 0.999 || crop.height < 0.999 || crop.minX > 0.001 || crop.minY > 0.001 {
                let E0 = s.extent
                let cRect = CGRect(x: E0.minX + crop.minX * E0.width,
                                   y: E0.minY + (1 - crop.maxY) * E0.height,
                                   width: crop.width * E0.width, height: crop.height * E0.height).intersection(E0)
                if cRect.width >= 2, cRect.height >= 2 {
                    s = s.cropped(to: cRect).transformed(by: CGAffineTransform(translationX: -cRect.minX, y: -cRect.minY))
                }
            }
            let view = ins.motion?.view(srcT) ?? CGRect(x: 0, y: 0, width: 1, height: 1)
            let E = s.extent
            let vr = CGRect(x: E.minX + view.minX * E.width, y: E.minY + (1 - view.maxY) * E.height,
                            width: view.width * E.width, height: view.height * E.height)
            s = s.clampedToExtent().cropped(to: vr)
                .transformed(by: CGAffineTransform(translationX: -vr.minX, y: -vr.minY))
            let sx = cr.width / vr.width, sy = cr.height / vr.height
            s = s.transformed(by: CGAffineTransform(scaleX: sx, y: sy))
                .transformed(by: CGAffineTransform(translationX: crCI.minX, y: crCI.minY))
            if let m = ins.motion, m.blur > 0.001 { s = motionBlurred(s, m, t: srcT, dt: ins.frameDur * ins.rate(time), cr: cr, crCI: crCI) }
            if let m = ins.motion, let over = pointerLayer(m, t: srcT, cr: cr, view: view, crop: crop) { s = over.composited(over: s) }
            var masked = r > 0.5 ? s.applyingFilter("CIBlendWithMask", parameters: [
                kCIInputBackgroundImageKey: CIImage.empty(), kCIInputMaskImageKey: roundedMask(crCI, r)]) : s
            if w.screen < 0.999 { masked = withAlpha(masked, w.screen) }
            img = masked.composited(over: img)
        }

        // 全屏人像模式（layoutSegs mode == "cam"）
        if w.hero > 0.005, let bp = bubble {
            var cam = CIImage(cvPixelBuffer: bp)
            if ins.bubble.beauty { cam = applyNaturalBeauty(cam) }
            if ins.bubble.mirror {
                cam = cam.transformed(by: CGAffineTransform(scaleX: -1, y: 1).translatedBy(x: -cam.extent.width, y: 0))
            }
            let hr = ins.canvas.beautify ? Layout.contentRect(canvas: renderSize, srcW: renderSize.width, srcH: renderSize.height, padding: ins.canvas.padding) : CGRect(origin: .zero, size: renderSize)
            let hrCI = flip(hr)
            let e = cam.extent
            let sc = max(hr.width / e.width, hr.height / e.height)
            cam = cam.transformed(by: CGAffineTransform(scaleX: sc, y: sc))
            let dx = hrCI.midX - cam.extent.midX, dy = hrCI.midY - cam.extent.midY
            cam = cam.transformed(by: CGAffineTransform(translationX: dx, y: dy)).cropped(to: hrCI)
            var masked = r > 0.5 ? cam.applyingFilter("CIBlendWithMask", parameters: [
                kCIInputBackgroundImageKey: CIImage.empty(), kCIInputMaskImageKey: roundedMask(hrCI, r)]) : cam
            if w.hero < 0.999 { masked = withAlpha(masked, w.hero) }
            img = masked.composited(over: img)
        }

        // 摄像头 / 形象气泡
        if w.cam > 0.005, hasBubble, let bp = bubble {
            var cam = CIImage(cvPixelBuffer: bp)
            if ins.bubble.beauty { cam = applyNaturalBeauty(cam) }
            let (br, rad) = Layout.bubbleRect(canvas: renderSize, b: ins.bubble, camAspect: ins.camAspect)
            let brCI = flip(br)
            if !ins.layoutSegs.isEmpty {
                let bw = ins.bubble.border ? max(2, 0.018 * br.height) : 0
                let ring = brCI.insetBy(dx: -bw, dy: -bw)
                img = shadowOf(ring.offsetBy(dx: 0, dy: -6 * k), rad + bw, alpha: 0.35 * w.cam, sigma: 10 * k).composited(over: img)
                if bw > 0 { img = withAlpha(roundedMask(ring, rad + bw), w.cam).composited(over: img) }
            }
            let e = cam.extent
            let want = br.width / br.height
            let fc = Layout.faceCrop(vw: e.width, vh: e.height, want: want, face: ins.bubble.face, k: ins.bubble.faceK, fy: ins.bubble.faceY)
            let crop = CGRect(x: e.minX + fc.minX, y: e.minY + e.height - fc.maxY, width: fc.width, height: fc.height)
            cam = cam.cropped(to: crop).transformed(by: CGAffineTransform(translationX: -crop.minX, y: -crop.minY))
            if ins.bubble.mirror {
                cam = cam.transformed(by: CGAffineTransform(scaleX: -1, y: 1).translatedBy(x: -crop.width, y: 0))
            }
            let s = br.width / crop.width
            cam = cam.transformed(by: CGAffineTransform(scaleX: s, y: s))
                .transformed(by: CGAffineTransform(translationX: brCI.minX, y: brCI.minY))
            var masked = cam.applyingFilter("CIBlendWithMask", parameters: [
                kCIInputBackgroundImageKey: CIImage.empty(), kCIInputMaskImageKey: roundedMask(brCI, rad)])
            if w.cam < 0.999 { masked = withAlpha(masked, w.cam) }
            img = masked.composited(over: img)
        }

        // 烧录字幕
        if let sub = ins.subtitle, let text = sub.text(at: time) {
            img = subtitleImage(text, cfg: sub).composited(over: img)
        }
        return img.cropped(to: CGRect(origin: .zero, size: renderSize))
    }
}

extension NSColor {
    convenience init(hex: String) {
        var s = hex.trimmingCharacters(in: .whitespaces); if s.hasPrefix("#") { s.removeFirst() }
        var v: UInt64 = 0; Scanner(string: s).scanHexInt64(&v)
        self.init(srgbRed: CGFloat((v >> 16) & 0xff) / 255, green: CGFloat((v >> 8) & 0xff) / 255,
                  blue: CGFloat(v & 0xff) / 255, alpha: 1)
    }
}

// MARK: - export 命令

/// export --project project.json --out out.mp4
/// project.json 由界面写入，字段见 studio/app/renderer/project.js
func cmdExport(_ args: Args) {
    guard let pPath = args.str("project"), let outPath = args.str("out") else { fail("用法：export --project FILE --out FILE") }
    guard let data = FileManager.default.contents(atPath: pPath),
          let p = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { fail("读不到工程文件") }
    let dir = URL(fileURLWithPath: (p["dir"] as? String) ?? (pPath as NSString).deletingLastPathComponent)
    let tracks = p["tracks"] as? [String: Any] ?? [:]
    let offsets = p["offsets"] as? [String: Double] ?? [:]
    // pieces = 保留片段按变速区间切开后的 [素材起, 素材止, 倍速]；旧工程只有 segments（全部 1×）
    let segs = ((p["pieces"] as? [[Double]]) ?? (p["segments"] as? [[Double]]) ?? []).map { $0.count > 2 ? $0 : [$0[0], $0[1], 1] }
    let masks = MaskRegion.parse(p["masks"])
    let layoutSegs = LayoutSeg.parse(p["layoutSegs"])
    let audioSegs = AudioSeg.parse(p["audioSegs"])
    let subtitle = SubtitleConfig.parse(p["subtitle"])
    let cv = p["canvas"] as? [String: Any] ?? [:]
    let cb = p["camera"] as? [String: Any] ?? [:]
    let au = p["audio"] as? [String: Double] ?? [:]
    let ex = p["export"] as? [String: Any] ?? [:]

    var canvas = Layout.Canvas()
    canvas.beautify = cv["beautify"] as? Bool ?? true
    canvas.aspect = cv["aspect"] as? String ?? canvas.aspect
    canvas.padding = cv["padding"] as? Double ?? canvas.padding
    canvas.radius = cv["radius"] as? Double ?? canvas.radius
    canvas.shadow = cv["shadow"] as? Double ?? canvas.shadow
    canvas.bg = cv["bg"] as? String ?? canvas.bg
    canvas.colors = cv["colors"] as? [String] ?? canvas.colors
    canvas.image = cv["image"] as? String
    if let cr = cv["crop"] as? [String: Any],
       let cx = (cr["x"] as? NSNumber)?.doubleValue, let cy = (cr["y"] as? NSNumber)?.doubleValue,
       let cw = (cr["w"] as? NSNumber)?.doubleValue, let ch = (cr["h"] as? NSNumber)?.doubleValue,
       cw > 0.05, ch > 0.05 {
        canvas.crop = CGRect(x: max(0, min(1 - cw, cx)), y: max(0, min(1 - ch, cy)), width: min(1, cw), height: min(1, ch))
    }
    var bubble = Layout.Bubble()
    bubble.visible = cb["visible"] as? Bool ?? true
    bubble.shape = cb["shape"] as? String ?? bubble.shape
    bubble.size = cb["size"] as? Double ?? bubble.size
    bubble.x = cb["x"] as? Double ?? bubble.x
    bubble.y = cb["y"] as? Double ?? bubble.y
    bubble.mirror = cb["mirror"] as? Bool ?? bubble.mirror
    bubble.border = cb["border"] as? Bool ?? bubble.border
    let useAvatar = cb["useAvatar"] as? Bool ?? false
    bubble.beauty = !useAvatar && ((cb["beauty"] as? Bool) ?? false)
    // 按人脸取景：faces = {camera: {cx, cy, h}, avatar: {...}}；形象的脸占比当作目标，真人画面放大到一样大
    let faces = cb["faces"] as? [String: [String: Double]] ?? [:]
    func faceOf(_ k: String) -> [Double]? { faces[k].flatMap { f in f["h"].map { [f["cx"] ?? 0.5, f["cy"] ?? 0.5, $0] } } }
    // 照着形象画面的构图裁真人画面（与 layout.js 的 faceFrame 一致）
    if cb["frameFace"] as? Bool ?? true, let av = faceOf("avatar") {
        bubble.faceK = min(0.75, max(0.4, av[2] * 0.88))
        bubble.faceY = min(0.66, max(0.42, av[1], 0.95 * bubble.faceK))   // 留出头发的位置，真人整个头都在气泡里
    }
    // 导出时可以另选比例，只影响导出文件，不改工程里的画布
    if let a = ex["aspect"] as? String, !a.isEmpty { canvas.aspect = a }

    func url(_ k: String) -> URL? { (tracks[k] as? String).map { dir.appendingPathComponent($0) }.flatMap { FileManager.default.fileExists(atPath: $0.path) ? $0 : nil } }
    guard let screenURL = url("screen") else { fail("缺少屏幕轨") }
    let bubbleURL = bubble.visible ? (useAvatar ? (url("avatar") ?? url("camera")) : url("camera")) : nil
    if cb["frameFace"] as? Bool ?? true { bubble.face = faceOf(useAvatar && url("avatar") != nil ? "avatar" : "camera") }
    let bubbleOffset = offsets["camera"] ?? 0

    do {
        let comp = AVMutableComposition()
        let screenAsset = AVURLAsset(url: screenURL)
        guard let sTrack = try runBlocking({ try await screenAsset.loadTracks(withMediaType: .video) }).first else { fail("屏幕轨没有画面") }
        let sDur = try runBlocking { try await screenAsset.load(.duration) }.seconds
        let natural = try runBlocking { try await sTrack.load(.naturalSize) }
        // 帧率：没给（或 0）= 同源，按屏幕轨的标称帧率，限制在 10~60
        let nominal = Double(try runBlocking { try await sTrack.load(.nominalFrameRate) })
        let format = ex["format"] as? String ?? "mp4"
        var fps = (ex["fps"] as? Double) ?? 0
        if fps <= 0 {
            // 同源 = 录制时的采集帧率（session.json 里记着）。录屏是可变帧率，画面不动时不出帧，
            // 平均帧率（如 44.4）比采集帧率低，不能拿来当输出帧率。旧录制没记的话按平均帧率判断 60 还是 30。
            let session = (FileManager.default.contents(atPath: dir.appendingPathComponent("session.json").path))
                .flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
            let cap = ((session?["tracks"] as? [String: Any])?["screen"] as? [String: Any])?["fps"] as? Double
            fps = cap.map { min(60, max(10, $0)) } ?? (nominal > 30.5 ? 60 : 30)
        }
        if format == "gif" { fps = 15 }
        let croppedSize = CGSize(width: natural.width * canvas.crop.width, height: natural.height * canvas.crop.height)
        let size = Layout.canvasSize(srcW: croppedSize.width, srcH: croppedSize.height, aspect: canvas.aspect,
                                     base: (ex["height"] as? Double) ?? 1080)

        let keep = segs.isEmpty ? [[0, sDur, 1]] : segs
        func ts(_ s: Double) -> CMTime { CMTime(seconds: s, preferredTimescale: 60000) }   // 变速会缩放时间，用细一点的时基免得累积误差

        // 把某条源轨按保留片段插入合成轨（offset = 该轨相对屏幕轨的起始时间差）
        // holdEdges：画面轨（摄像头 / 形象）在自身时间范围之外时，用首帧 / 尾帧拉长补齐，气泡不会突然消失
        func insert(_ asset: AVURLAsset, type: AVMediaType, offset: Double, holdEdges: Bool = false) throws -> AVMutableCompositionTrack? {
            guard let src = try runBlocking({ try await asset.loadTracks(withMediaType: type) }).first else { return nil }
            let dur = try runBlocking { try await asset.load(.duration) }.seconds
            guard let dst = comp.addMutableTrack(withMediaType: type, preferredTrackID: kCMPersistentTrackID_Invalid) else { return nil }
            let frame = 1.0 / 30
            func hold(_ srcAt: Double, at: Double, length: Double) throws {
                guard length > 0.001 else { return }
                let r = CMTimeRange(start: ts(srcAt), duration: ts(frame))
                try dst.insertTimeRange(r, of: src, at: ts(at))
                dst.scaleTimeRange(CMTimeRange(start: ts(at), duration: ts(frame)), toDuration: ts(length))
            }
            var cursor = 0.0
            for s in keep {
                let a = s[0], b = min(s[1], sDur), rate = max(0.1, s[2])
                if b <= a { continue }
                let pieceStart = cursor
                let sa = max(0, a - offset), sb = min(dur, b - offset)
                let startAt = cursor + (sa - (a - offset))      // 有画面部分在合成时间轴上的起点
                if sb > sa {
                    if holdEdges { try hold(0, at: cursor, length: startAt - cursor) }
                    try dst.insertTimeRange(CMTimeRange(start: ts(sa), end: ts(sb)), of: src, at: ts(startAt))
                    if holdEdges { let endAt = startAt + (sb - sa); try hold(max(0, dur - frame), at: endAt, length: cursor + (b - a) - endAt) }
                } else if holdEdges {
                    try hold(a - offset < 0 ? 0 : max(0, dur - frame), at: cursor, length: b - a)
                }
                // 变速：整段按倍速压缩 / 拉长（音频在读出时保持音高）
                if abs(rate - 1) > 0.001 {
                    dst.scaleTimeRange(CMTimeRange(start: ts(pieceStart), duration: ts(b - a)), toDuration: ts((b - a) / rate))
                }
                cursor = pieceStart + (b - a) / rate
            }
            return dst
        }

        guard let vScreen = try insert(screenAsset, type: .video, offset: 0) else { fail("屏幕轨插入失败") }
        var vBubble: AVMutableCompositionTrack? = nil
        var camAspect = 16.0 / 9
        if let bu = bubbleURL {
            let a = AVURLAsset(url: bu)
            vBubble = try insert(a, type: .video, offset: bubbleOffset, holdEdges: true)
            if let t = try runBlocking({ try await a.loadTracks(withMediaType: .video) }).first {
                let ns = try runBlocking { try await t.load(.naturalSize) }
                camAspect = ns.width / max(ns.height, 1)
            }
        }
        var params: [AVMutableAudioMixInputParameters] = []
        let keepClipped = keep.compactMap { s -> [Double]? in let b = min(s[1], sDur); return b > s[0] ? [s[0], b, max(0.1, s[2])] : nil }
        for (k, baseVol) in [("mic", au["mic"] ?? 1), ("system", au["system"] ?? 1)] {
            // 打开了降噪且降噪文件在：麦克风用 mic.clean.m4a（与原文件时间轴相同）
            let file = k == "mic" && (au["denoise"] ?? 0) > 0 ? (url("micClean") ?? url(k)) : url(k)
            let hasSegOverride = audioSegs.contains { (k == "mic" ? $0.mic : $0.sys).map { $0 > 0.001 } ?? false }
            guard (baseVol > 0.001 || hasSegOverride), let u = file else { continue }
            if let t = try insert(AVURLAsset(url: u), type: .audio, offset: offsets[k] ?? 0) {
                let pr = AVMutableAudioMixInputParameters(track: t)
                pr.setVolume(Float(max(0, min(1.5, baseVol))), at: .zero)
                // 分段音频覆盖（源时间映射回合成时间）
                if !audioSegs.isEmpty {
                    var compCur = 0.0
                    for piece in keepClipped {
                        let pa = piece[0], pb = piece[1], rate = piece[2]
                        for seg in audioSegs {
                            guard let ov = (k == "mic" ? seg.mic : seg.sys) else { continue }
                            let ia = max(pa, seg.a), ib = min(pb, seg.b)
                            if ib <= ia { continue }
                            let c0 = compCur + (ia - pa) / rate
                            let c1 = compCur + (ib - pa) / rate
                            pr.setVolume(Float(max(0, min(1.5, ov))), at: ts(c0))
                            pr.setVolume(Float(max(0, min(1.5, baseVol))), at: ts(c1))
                        }
                        compCur += (pb - pa) / rate
                    }
                }
                pr.audioTimePitchAlgorithm = .spectral
                params.append(pr)
            }
        }

        let total = keep.reduce(0) { $0 + max(0, min($1[1], sDur) - $1[0]) / max(0.1, $1[2]) }
        let vc = AVMutableVideoComposition()
        vc.customVideoCompositorClass = StudioCompositor.self
        vc.renderSize = size
        vc.frameDuration = CMTime(value: 1, timescale: CMTimeScale(fps))
        let motion = MotionData(path: args.str("motion"))
        vc.instructions = [StudioInstruction(range: CMTimeRange(start: .zero, duration: ts(total)),
                                             screenID: vScreen.trackID,
                                             bubbleID: vBubble?.trackID ?? kCMPersistentTrackID_Invalid,
                                             canvas: canvas, bubble: bubble, srcSize: croppedSize, camAspect: camAspect,
                                             motion: motion, keep: keepClipped, masks: masks,
                                             layoutSegs: layoutSegs, subtitle: subtitle)]
        (vc.instructions.first as? StudioInstruction)?.frameDur = 1 / fps
        let mix = AVMutableAudioMix(); mix.inputParameters = params

        // 导出范围（剪辑时间）：GIF 只导选区
        var range = CMTimeRange(start: .zero, duration: ts(total))
        if let r = ex["range"] as? [Double], r.count == 2, r[1] > r[0] {
            let a = max(0, min(r[0], total)), b = max(a, min(r[1], total))
            range = CMTimeRange(start: ts(a), end: ts(b))
        }
        let outURL = URL(fileURLWithPath: outPath)
        try? FileManager.default.removeItem(at: outURL)
        emit(["event": "export-start", "width": Int(size.width), "height": Int(size.height), "duration": range.duration.seconds,
              "format": format, "fps": fps])
        let opts = EncodeOptions(format: format, codec: ex["codec"] as? String ?? "h264",
                                 quality: ex["quality"] as? String ?? "standard", fps: fps, size: size)
        if format == "gif" {
            try writeGIF(comp: comp, vc: vc, range: range, opts: opts, to: outURL)
        } else {
            try writeMovie(comp: comp, vc: vc, mix: mix, range: range, opts: opts, to: outURL)
        }

        // 另存分轨素材（与成片等长对齐、带同一条声音）
        var splitFiles: [String] = []
        let splitList = (ex["splitTracks"] as? [String]) ?? (args.str("split-tracks")?.split(separator: ",").map(String.init) ?? [])
        if format == "mp4" && !splitList.isEmpty {
            let stem = outURL.deletingPathExtension().path
            if splitList.contains("screen") {
                let sURL = URL(fileURLWithPath: "\(stem)-屏幕.mp4")
                try? FileManager.default.removeItem(at: sURL)
                let rawSize = CGSize(width: Int(natural.width) & ~1, height: Int(natural.height) & ~1)
                var rawCanvas = Layout.Canvas(); rawCanvas.beautify = false; rawCanvas.padding = 0; rawCanvas.radius = 0; rawCanvas.shadow = 0
                var noBubble = Layout.Bubble(); noBubble.visible = false
                let svc = AVMutableVideoComposition()
                svc.customVideoCompositorClass = StudioCompositor.self
                svc.renderSize = rawSize
                svc.frameDuration = CMTime(value: 1, timescale: CMTimeScale(fps))
                // 仅保留光标与点击波纹，不做运镜
                var curOnly = motion
                if curOnly != nil {
                    let n = curOnly!.n
                    curOnly!.cam = (0..<n).flatMap { _ in [0.5, 0.5, 1.0] }
                    curOnly!.blur = 0
                }
                svc.instructions = [StudioInstruction(range: CMTimeRange(start: .zero, duration: ts(total)),
                                                      screenID: vScreen.trackID, bubbleID: kCMPersistentTrackID_Invalid,
                                                      canvas: rawCanvas, bubble: noBubble, srcSize: natural, camAspect: camAspect,
                                                      motion: curOnly, keep: keepClipped, masks: masks)]
                let sopts = EncodeOptions(format: "mp4", codec: opts.codec, quality: opts.quality, fps: fps, size: rawSize)
                try writeMovie(comp: comp, vc: svc, mix: mix, range: range, opts: sopts, to: sURL)
                splitFiles.append(sURL.path)
            }
            if splitList.contains("camera"), let camTrack = vBubble {
                let cURL = URL(fileURLWithPath: "\(stem)-摄像头.mp4")
                try? FileManager.default.removeItem(at: cURL)
                let camNat: CGSize
                if let bu = bubbleURL, let t = try? runBlocking({ try await AVURLAsset(url: bu).loadTracks(withMediaType: .video) }).first,
                   let ns = try? runBlocking({ try await t.load(.naturalSize) }) {
                    camNat = CGSize(width: Int(ns.width) & ~1, height: Int(ns.height) & ~1)
                } else {
                    camNat = CGSize(width: 1280, height: 720)
                }
                var camCanvas = Layout.Canvas(); camCanvas.beautify = false; camCanvas.padding = 0; camCanvas.radius = 0; camCanvas.shadow = 0
                let cvc = AVMutableVideoComposition()
                cvc.customVideoCompositorClass = StudioCompositor.self
                cvc.renderSize = camNat
                cvc.frameDuration = CMTime(value: 1, timescale: CMTimeScale(fps))
                let fullCam = [LayoutSeg(a: 0, b: sDur + 10, mode: "cam")]
                cvc.instructions = [StudioInstruction(range: CMTimeRange(start: .zero, duration: ts(total)),
                                                      screenID: vScreen.trackID, bubbleID: camTrack.trackID,
                                                      canvas: camCanvas, bubble: bubble, srcSize: camNat, camAspect: camAspect,
                                                      motion: nil, keep: keepClipped, masks: [], layoutSegs: fullCam)]
                let copts = EncodeOptions(format: "mp4", codec: opts.codec, quality: opts.quality, fps: fps, size: camNat)
                try writeMovie(comp: comp, vc: cvc, mix: mix, range: range, opts: copts, to: cURL)
                splitFiles.append(cURL.path)
            }
        }

        emit(["event": "exported", "file": outPath, "duration": range.duration.seconds, "splitFiles": splitFiles])
    } catch {
        fail("导出失败：\(error.localizedDescription)")
    }
}

/// frame --project project.json --ms 4500 --out frame.jpg [--width 1280] [--motion motion.json]
/// 渲染单个成片时刻的合成帧（给 CLI / AI 助手自检构图用）
func cmdFrame(_ args: Args) {
    guard let pPath = args.str("project"), let outPath = args.str("out") else {
        fail("用法：frame --project FILE --ms MS --out FILE [--width 1280]")
    }
    let ms = Double(args.str("ms") ?? "0") ?? 0
    let targetW = Double(args.str("width") ?? "1280") ?? 1280
    guard let data = FileManager.default.contents(atPath: pPath),
          let p = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { fail("读不到工程文件") }
    let dir = URL(fileURLWithPath: (p["dir"] as? String) ?? (pPath as NSString).deletingLastPathComponent)
    let tracks = p["tracks"] as? [String: Any] ?? [:]
    let offsets = p["offsets"] as? [String: Double] ?? [:]
    let segs = ((p["pieces"] as? [[Double]]) ?? (p["segments"] as? [[Double]]) ?? []).map { $0.count > 2 ? $0 : [$0[0], $0[1], 1] }
    let masks = MaskRegion.parse(p["masks"])
    let layoutSegs = LayoutSeg.parse(p["layoutSegs"])
    let subtitle = SubtitleConfig.parse(p["subtitle"])
    let cv = p["canvas"] as? [String: Any] ?? [:]
    let cb = p["camera"] as? [String: Any] ?? [:]

    var canvas = Layout.Canvas()
    canvas.beautify = cv["beautify"] as? Bool ?? true
    canvas.aspect = cv["aspect"] as? String ?? canvas.aspect
    canvas.padding = cv["padding"] as? Double ?? canvas.padding
    canvas.radius = cv["radius"] as? Double ?? canvas.radius
    canvas.shadow = cv["shadow"] as? Double ?? canvas.shadow
    canvas.bg = cv["bg"] as? String ?? canvas.bg
    canvas.colors = cv["colors"] as? [String] ?? canvas.colors
    canvas.image = cv["image"] as? String
    if let cr = cv["crop"] as? [String: Any],
       let cx = (cr["x"] as? NSNumber)?.doubleValue, let cy = (cr["y"] as? NSNumber)?.doubleValue,
       let cw = (cr["w"] as? NSNumber)?.doubleValue, let ch = (cr["h"] as? NSNumber)?.doubleValue,
       cw > 0.05, ch > 0.05 {
        canvas.crop = CGRect(x: max(0, min(1 - cw, cx)), y: max(0, min(1 - ch, cy)), width: min(1, cw), height: min(1, ch))
    }
    var bubble = Layout.Bubble()
    bubble.visible = cb["visible"] as? Bool ?? true
    bubble.shape = cb["shape"] as? String ?? bubble.shape
    bubble.size = cb["size"] as? Double ?? bubble.size
    bubble.x = cb["x"] as? Double ?? bubble.x
    bubble.y = cb["y"] as? Double ?? bubble.y
    bubble.mirror = cb["mirror"] as? Bool ?? bubble.mirror
    bubble.border = cb["border"] as? Bool ?? bubble.border
    let useAvatar = cb["useAvatar"] as? Bool ?? false
    bubble.beauty = !useAvatar && ((cb["beauty"] as? Bool) ?? false)

    func url(_ k: String) -> URL? { (tracks[k] as? String).map { dir.appendingPathComponent($0) }.flatMap { FileManager.default.fileExists(atPath: $0.path) ? $0 : nil } }
    guard let screenURL = url("screen") else { fail("缺少屏幕轨") }
    let bubbleURL = bubble.visible ? (useAvatar ? (url("avatar") ?? url("camera")) : url("camera")) : nil
    let bubbleOffset = offsets["camera"] ?? 0

    do {
        let screenAsset = AVURLAsset(url: screenURL)
        guard let sTrack = try runBlocking({ try await screenAsset.loadTracks(withMediaType: .video) }).first else { fail("屏幕轨没有画面") }
        let sDur = try runBlocking { try await screenAsset.load(.duration) }.seconds
        let natural = try runBlocking { try await sTrack.load(.naturalSize) }
        let croppedSize = CGSize(width: natural.width * canvas.crop.width, height: natural.height * canvas.crop.height)
        let baseH = max(360.0, min(1080.0, targetW * croppedSize.height / max(croppedSize.width, 1)))
        let size = Layout.canvasSize(srcW: croppedSize.width, srcH: croppedSize.height, aspect: canvas.aspect, base: baseH)
        let keep = segs.isEmpty ? [[0, sDur, 1]] : segs

        let tComp = max(0, ms / 1000.0)
        var acc = 0.0, srcT = keep.first?[0] ?? 0
        for s in keep {
            let r = s.count > 2 ? s[2] : 1, len = (s[1] - s[0]) / r
            if tComp <= acc + len { srcT = s[0] + (tComp - acc) * r; break }
            acc += len; srcT = s[1]
        }

        func grabPB(_ asset: AVURLAsset, at t: Double) -> CVPixelBuffer? {
            let gen = AVAssetImageGenerator(asset: asset)
            gen.appliesPreferredTrackTransform = true
            gen.requestedTimeToleranceBefore = CMTime(seconds: 0.1, preferredTimescale: 600)
            gen.requestedTimeToleranceAfter = CMTime(seconds: 0.1, preferredTimescale: 600)
            guard let cg = try? gen.copyCGImage(at: CMTime(seconds: max(0, t), preferredTimescale: 600), actualTime: nil) else { return nil }
            var pb: CVPixelBuffer?
            let attrs: [CFString: Any] = [kCVPixelBufferCGImageCompatibilityKey: true, kCVPixelBufferCGBitmapContextCompatibilityKey: true]
            CVPixelBufferCreate(kCFAllocatorDefault, cg.width, cg.height, kCVPixelFormatType_32BGRA, attrs as CFDictionary, &pb)
            guard let buf = pb else { return nil }
            CVPixelBufferLockBaseAddress(buf, [])
            if let ctx = CGContext(data: CVPixelBufferGetBaseAddress(buf), width: cg.width, height: cg.height,
                                   bitsPerComponent: 8, bytesPerRow: CVPixelBufferGetBytesPerRow(buf),
                                   space: CGColorSpaceCreateDeviceRGB(),
                                   bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue) {
                ctx.draw(cg, in: CGRect(x: 0, y: 0, width: cg.width, height: cg.height))
            }
            CVPixelBufferUnlockBaseAddress(buf, [])
            return buf
        }

        let sPB = grabPB(screenAsset, at: srcT)
        var bPB: CVPixelBuffer? = nil
        var camAspect = 16.0 / 9
        if let bu = bubbleURL {
            let ca = AVURLAsset(url: bu)
            if let ct = try? runBlocking({ try await ca.loadTracks(withMediaType: .video) }).first,
               let ns = try? runBlocking({ try await ct.load(.naturalSize) }) {
                camAspect = ns.width / max(ns.height, 1)
            }
            bPB = grabPB(ca, at: max(0, srcT - bubbleOffset))
        }

        let comp = StudioCompositor()
        comp.renderSize = size
        let motion = MotionData(path: args.str("motion"))
        let ins = StudioInstruction(range: CMTimeRange(start: .zero, duration: CMTime(seconds: max(1, sDur), preferredTimescale: 600)),
                                    screenID: 1, bubbleID: bPB != nil ? 2 : kCMPersistentTrackID_Invalid,
                                    canvas: canvas, bubble: bubble, srcSize: croppedSize, camAspect: camAspect,
                                    motion: motion, keep: keep, masks: masks, layoutSegs: layoutSegs, subtitle: subtitle)
        let img = comp.compose(ins, time: tComp, screen: sPB, bubble: bPB)
        guard let cg = comp.ci.createCGImage(img, from: CGRect(origin: .zero, size: size)) else { fail("渲染帧失败") }
        let rep = NSBitmapImageRep(cgImage: cg)
        guard let jpg = rep.representation(using: .jpeg, properties: [NSBitmapImageRep.PropertyKey.compressionFactor: 0.88]) else { fail("JPEG 编码失败") }
        try jpg.write(to: URL(fileURLWithPath: outPath))
        emit(["event": "frame", "file": outPath, "width": Int(size.width), "height": Int(size.height), "ms": Int(ms)])
    } catch {
        fail("渲染帧失败：\(error.localizedDescription)")
    }
}
