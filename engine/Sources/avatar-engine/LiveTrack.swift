import Foundation
import AVFoundation
import CoreMedia
import ImageIO

/// livetrack --frames DIR --ref camera.mp4 --start HOST_T --out avatar.mp4
///
/// 录制时开了实时形象：气泡收到的每一帧形象画面都存成 DIR/fNNNNNN.jpg，DIR/index.json 记着
/// [[驱动它的那帧摄像头画面的采集时间（宿主时钟）, 文件名], …]。
/// 这里按摄像头轨每一帧的真实时间挑对应的形象帧（取采集时间不晚于它的最近一帧，实时链路丢的帧用上一帧补），
/// 写成和摄像头轨逐帧对齐的形象画面，录完马上就能用，不用再上传生成。
/// HOST_T = session.json 里摄像头轨的 start（第一帧的宿主时间）。
func cmdLiveTrack(_ args: Args) {
    guard let dir = args.str("frames"), let outPath = args.str("out"), let start = args.str("start").flatMap(Double.init) else {
        fail("用法：livetrack --frames DIR [--ref FILE] --start HOST_T --out FILE")
    }
    let ref = args.str("ref")
    let base = URL(fileURLWithPath: dir)
    guard let idxData = FileManager.default.contents(atPath: base.appendingPathComponent("index.json").path),
          let idx = (try? JSONSerialization.jsonObject(with: idxData)) as? [[Any]] else { fail("没有实时形象画面") }
    let frames: [(Double, String)] = idx.compactMap { e in
        guard e.count >= 2, let t = (e[0] as? NSNumber)?.doubleValue, let f = e[1] as? String else { return nil }
        return (t, f)
    }.sorted { $0.0 < $1.0 }
    guard !frames.isEmpty else { fail("没有实时形象画面") }

    do {
        var refPTS: [Double] = []
        if let ref = ref, FileManager.default.fileExists(atPath: ref) {
            // 摄像头轨每一帧的时间（相对第一帧）→ 宿主时间
            let refAsset = AVURLAsset(url: URL(fileURLWithPath: ref))
            if let refTrack = try? runBlocking({ try await refAsset.loadTracks(withMediaType: .video) }).first,
               let rr = try? AVAssetReader(asset: refAsset) {
                let ro = AVAssetReaderTrackOutput(track: refTrack, outputSettings: nil)
                ro.alwaysCopiesSampleData = false
                rr.add(ro)
                if rr.startReading() {
                    while let sb = ro.copyNextSampleBuffer() {
                        if CMSampleBufferGetNumSamples(sb) > 0 { refPTS.append(CMSampleBufferGetPresentationTimeStamp(sb).seconds) }
                    }
                }
            }
        }
        if !refPTS.isEmpty {
            refPTS.sort()
            let p0 = refPTS[0]
            // 严格递增去重：AVAssetWriter 遇到相同或倒退的 PTS 会直接报「这项操作无法完成」
            var cleanPTS: [Double] = []
            var prevT = -1.0
            for raw in refPTS {
                let t = max(0, raw - p0)
                if t > prevT + 0.0005 {
                    cleanPTS.append(t)
                    prevT = t
                }
            }
            refPTS = cleanPTS
        } else {
            // 兜底：当摄像头轨缺失或不可读时，直接按实时形象帧自己的采集时间戳生成对齐视频
            var cleanPTS: [Double] = []
            var prevT = -1.0
            for (ft, _) in frames {
                let t = max(0, ft - start)
                if t > prevT + 0.0005 {
                    cleanPTS.append(t)
                    prevT = t
                }
            }
            refPTS = cleanPTS
        }
        guard !refPTS.isEmpty else { fail("没有有效的形象画面时间戳") }

        // 画面尺寸取第一帧
        func load(_ name: String) -> CGImage? {
            guard let src = CGImageSourceCreateWithURL(base.appendingPathComponent(name) as CFURL, nil) else { return nil }
            return CGImageSourceCreateImageAtIndex(src, 0, nil)
        }
        guard let first = load(frames[0].1) else { fail("读不到实时形象画面") }
        let W = first.width & ~1, H = first.height & ~1

        let outURL = URL(fileURLWithPath: outPath)
        try? FileManager.default.removeItem(at: outURL)
        let writer = try AVAssetWriter(outputURL: outURL, fileType: .mp4)
        let inp = AVAssetWriterInput(mediaType: .video, outputSettings: [
            AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: W, AVVideoHeightKey: H,
            AVVideoCompressionPropertiesKey: [AVVideoAverageBitRateKey: max(2_000_000, W * H * 30 / 5),
                                              AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel,
                                              AVVideoMaxKeyFrameIntervalKey: 60],
        ])
        inp.expectsMediaDataInRealTime = false
        let ad = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: inp, sourcePixelBufferAttributes: [
            kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA, kCVPixelBufferWidthKey as String: W, kCVPixelBufferHeightKey as String: H,
        ])
        guard writer.canAdd(inp) else { fail("无法创建形象画面写入器") }
        writer.add(inp)
        guard writer.startWriting() else { fail("写不了形象画面：\(writer.error?.localizedDescription ?? "")") }
        writer.startSession(atSourceTime: .zero)
        func ct(_ s: Double) -> CMTime { CMTime(seconds: s, preferredTimescale: 90000) }

        func pixelBuffer(_ img: CGImage) -> CVPixelBuffer? {
            var pb: CVPixelBuffer?
            guard let pool = ad.pixelBufferPool, CVPixelBufferPoolCreatePixelBuffer(nil, pool, &pb) == kCVReturnSuccess, let b = pb else { return nil }
            CVPixelBufferLockBaseAddress(b, []); defer { CVPixelBufferUnlockBaseAddress(b, []) }
            guard let ctx = CGContext(data: CVPixelBufferGetBaseAddress(b), width: W, height: H, bitsPerComponent: 8,
                                      bytesPerRow: CVPixelBufferGetBytesPerRow(b), space: CGColorSpaceCreateDeviceRGB(),
                                      bitmapInfo: CGImageAlphaInfo.noneSkipFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue) else { return nil }
            ctx.draw(img, in: CGRect(x: 0, y: 0, width: W, height: H))
            return b
        }

        var k = 0, cachedK = -1, cachedImg: CGImage? = nil, close = 0
        var lastAppended = CMTime.invalid
        let m = refPTS.count
        for i in 0..<m {
            let host = start + refPTS[i]
            while k + 1 < frames.count && frames[k + 1].0 <= host + 0.005 { k += 1 }
            if abs(frames[k].0 - host) < 0.1 { close += 1 }
            if k != cachedK, let img = load(frames[k].1) { cachedImg = img; cachedK = k }
            guard let img = cachedImg, let pb = pixelBuffer(img) else { continue }
            let pts = ct(refPTS[i])
            if lastAppended.isValid && pts <= lastAppended { continue }
            while !inp.isReadyForMoreMediaData { usleep(2000) }
            guard ad.append(pb, withPresentationTime: pts) else {
                let errDesc = writer.error.map { "\($0.localizedDescription) (\(($0 as NSError).domain) \(($0 as NSError).code))" } ?? "未知错误"
                fail("写入形象画面失败：\(errDesc)")
            }
            lastAppended = pts
            if i % 300 == 0 { emit(["event": "progress", "progress": Double(i) / Double(m)]) }
        }
        inp.markAsFinished()
        let gaps = zip(refPTS.dropFirst(), refPTS).map { $0 - $1 }.sorted()
        writer.endSession(atSourceTime: ct((refPTS.last ?? 0) + (gaps.isEmpty ? 1.0 / 30 : gaps[gaps.count / 2])))
        let done = DispatchSemaphore(value: 0)
        writer.finishWriting { done.signal() }
        done.wait()
        guard writer.status == .completed else { fail("写入形象画面失败：\(writer.error?.localizedDescription ?? "未知错误")") }
        // coverage：摄像头帧里有 0.1 秒内对应形象帧的比例（实时链路断掉的时间越长越低）
        emit(["event": "livetrack", "file": outPath, "frames": m, "liveFrames": frames.count,
              "coverage": (Double(close) / Double(max(m, 1)) * 1000).rounded() / 1000])
    } catch {
        fail("生成实时形象画面失败：\(error.localizedDescription)")
    }
}
