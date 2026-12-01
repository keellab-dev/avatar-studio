import Foundation
import AVFoundation
import CoreImage
import AppKit
import Vision

/// thumbs：均匀抽取 N 张缩略图（时间轴胶片条用）。
func cmdThumbs(_ args: Args) {
    guard let input = args.str("in"), let outDir = args.str("out") else { fail("用法：thumbs --in FILE --out DIR [--count 40] [--height 90]") }
    let count = args.int("count", 40)
    let h = args.num("height", 90)
    let asset = AVURLAsset(url: URL(fileURLWithPath: input))
    let dur = (try? runBlocking { try await asset.load(.duration) })?.seconds ?? 0
    guard dur > 0 else { fail("读不到视频时长") }
    try? FileManager.default.createDirectory(atPath: outDir, withIntermediateDirectories: true)
    let gen = AVAssetImageGenerator(asset: asset)
    gen.appliesPreferredTrackTransform = true
    gen.maximumSize = CGSize(width: h * 4, height: h)
    gen.requestedTimeToleranceBefore = CMTime(seconds: 0.5, preferredTimescale: 600)
    gen.requestedTimeToleranceAfter = CMTime(seconds: 0.5, preferredTimescale: 600)
    var files: [String] = []
    for i in 0..<count {
        let t = CMTime(seconds: dur * (Double(i) + 0.5) / Double(count), preferredTimescale: 600)
        guard let cg = try? gen.copyCGImage(at: t, actualTime: nil) else { continue }
        let rep = NSBitmapImageRep(cgImage: cg)
        guard let jpg = rep.representation(using: .jpeg, properties: [.compressionFactor: 0.7]) else { continue }
        let name = String(format: "t%03d.jpg", i)
        try? jpg.write(to: URL(fileURLWithPath: outDir).appendingPathComponent(name))
        files.append(name)
    }
    emit(["event": "thumbs", "files": files, "duration": dur])
}

/// wave：音频峰值包络（时间轴声波用），输出 [0,1] 的数组。
func cmdWave(_ args: Args) {
    guard let input = args.str("in"), let out = args.str("out") else { fail("用法：wave --in FILE --out JSON [--buckets 2000]") }
    let buckets = args.int("buckets", 2000)
    let asset = AVURLAsset(url: URL(fileURLWithPath: input))
    guard let track = (try? runBlocking { try await asset.loadTracks(withMediaType: .audio) })?.first,
          let dur = (try? runBlocking { try await asset.load(.duration) })?.seconds, dur > 0,
          let reader = try? AVAssetReader(asset: asset) else { fail("读不到音频") }
    let sr = 8000.0
    let output = AVAssetReaderTrackOutput(track: track, outputSettings: [
        AVFormatIDKey: kAudioFormatLinearPCM, AVLinearPCMBitDepthKey: 16, AVLinearPCMIsFloatKey: false,
        AVLinearPCMIsBigEndianKey: false, AVNumberOfChannelsKey: 1, AVSampleRateKey: sr,
    ])
    reader.add(output)
    reader.startReading()
    let total = Int(dur * sr)
    let per = max(1, total / buckets)
    var peaks = [Float](repeating: 0, count: buckets)
    var idx = 0
    while let sb = output.copyNextSampleBuffer(), let bb = CMSampleBufferGetDataBuffer(sb) {
        var len = 0
        var ptr: UnsafeMutablePointer<Int8>?
        CMBlockBufferGetDataPointer(bb, atOffset: 0, lengthAtOffsetOut: nil, totalLengthOut: &len, dataPointerOut: &ptr)
        guard let p = ptr else { continue }
        let n = len / 2
        p.withMemoryRebound(to: Int16.self, capacity: n) { s in
            for i in 0..<n {
                let b = min(buckets - 1, (idx + i) / per)
                let v = Float(abs(Int(s[i]))) / 32768
                if v > peaks[b] { peaks[b] = v }
            }
        }
        idx += n
    }
    // 归一化，并做轻微的对数压缩，让小声也看得见
    let mx = max(peaks.max() ?? 1, 0.05)
    let norm = peaks.map { (log10(1 + 9 * $0 / mx) * 1000).rounded() / 1000 }
    try? writeJSON(["duration": dur, "peaks": norm], to: URL(fileURLWithPath: out))
    emit(["event": "wave", "buckets": buckets, "duration": dur])
}

/// faces：在视频里均匀抽帧做人脸检测，取人脸框的中位数（气泡按人脸取景用）。
/// 输出 {cx, cy, h}：人脸中心（归一化，左上原点）和人脸高度占画面高度的比例。
func cmdFaces(_ args: Args) {
    guard let input = args.str("in") else { fail("用法：faces --in FILE [--count 40]") }
    let count = args.int("count", 40)
    let asset = AVURLAsset(url: URL(fileURLWithPath: input))
    let dur = (try? runBlocking { try await asset.load(.duration) })?.seconds ?? 0
    guard dur > 0 else { fail("读不到视频时长") }
    let gen = AVAssetImageGenerator(asset: asset)
    gen.appliesPreferredTrackTransform = true
    gen.maximumSize = CGSize(width: 960, height: 960)
    gen.requestedTimeToleranceBefore = CMTime(seconds: 0.3, preferredTimescale: 600)
    gen.requestedTimeToleranceAfter = CMTime(seconds: 0.3, preferredTimescale: 600)
    var cx: [Double] = [], cy: [Double] = [], hs: [Double] = []
    for i in 0..<count {
        let t = CMTime(seconds: dur * (Double(i) + 0.5) / Double(count), preferredTimescale: 600)
        guard let cg = try? gen.copyCGImage(at: t, actualTime: nil) else { continue }
        let req = VNDetectFaceRectanglesRequest()
        try? VNImageRequestHandler(cgImage: cg, options: [:]).perform([req])
        // 画面里有多张脸时取最大的那张
        guard let f = req.results?.max(by: { $0.boundingBox.height < $1.boundingBox.height }) else { continue }
        let b = f.boundingBox
        cx.append(b.midX); cy.append(1 - b.midY); hs.append(b.height)
    }
    func median(_ a: [Double]) -> Double { let s = a.sorted(); return s[s.count / 2] }
    guard !hs.isEmpty else { emit(["event": "faces", "found": 0]); return }
    emit(["event": "faces", "found": hs.count, "frames": count,
          "cx": (median(cx) * 1e4).rounded() / 1e4, "cy": (median(cy) * 1e4).rounded() / 1e4, "h": (median(hs) * 1e4).rounded() / 1e4])
}
