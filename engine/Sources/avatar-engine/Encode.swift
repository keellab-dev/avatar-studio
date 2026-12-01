import Foundation
import AVFoundation
import CoreImage
import ImageIO
import UniformTypeIdentifiers

// 导出编码：MP4（H.264 / HEVC）、ProRes（.mov）、GIF。
// 画面由 StudioCompositor 合成，经 AVAssetReaderVideoCompositionOutput 读出后自行编码，码率可控。

struct EncodeOptions {
    var format: String      // mp4 | prores | gif
    var codec: String       // h264 | hevc（仅 mp4）
    var quality: String     // high | standard | small
    var fps: Double
    var size: CGSize

    /// 每像素每帧的码率系数；HEVC 同画质约省一半
    var bitrate: Int {
        let factor: Double = ["high": 0.22, "small": 0.05][quality] ?? 0.11
        let px = Double(size.width * size.height) * fps * factor * (codec == "hevc" ? 0.55 : 1)
        return max(1_500_000, Int(px))
    }
}

private func makeReader(comp: AVMutableComposition, vc: AVMutableVideoComposition, mix: AVMutableAudioMix?,
                        range: CMTimeRange) throws -> (AVAssetReader, AVAssetReaderVideoCompositionOutput, AVAssetReaderAudioMixOutput?) {
    let reader = try AVAssetReader(asset: comp)
    reader.timeRange = range
    let vTracks = comp.tracks(withMediaType: .video)
    let vOut = AVAssetReaderVideoCompositionOutput(videoTracks: vTracks, videoSettings: [
        kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
    ])
    vOut.videoComposition = vc
    vOut.alwaysCopiesSampleData = false
    guard reader.canAdd(vOut) else { throw ExportError("无法读取合成画面") }
    reader.add(vOut)
    var aOut: AVAssetReaderAudioMixOutput? = nil
    let aTracks = comp.tracks(withMediaType: .audio)
    if let mix, !aTracks.isEmpty {
        let o = AVAssetReaderAudioMixOutput(audioTracks: aTracks, audioSettings: [
            AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: 48000, AVNumberOfChannelsKey: 2,
            AVLinearPCMBitDepthKey: 16, AVLinearPCMIsFloatKey: false, AVLinearPCMIsBigEndianKey: false,
            AVLinearPCMIsNonInterleaved: false,
        ])
        o.audioMix = mix
        o.audioTimePitchAlgorithm = .spectral   // 变速片段保持音高
        if reader.canAdd(o) { reader.add(o); aOut = o }
    }
    return (reader, vOut, aOut)
}

struct ExportError: LocalizedError { let msg: String; init(_ m: String) { msg = m }; var errorDescription: String? { msg } }

/// MP4 / ProRes
func writeMovie(comp: AVMutableComposition, vc: AVMutableVideoComposition, mix: AVMutableAudioMix,
                range: CMTimeRange, opts: EncodeOptions, to url: URL) throws {
    let (reader, vOut, aOut) = try makeReader(comp: comp, vc: vc, mix: mix, range: range)
    let prores = opts.format == "prores"
    let writer = try AVAssetWriter(outputURL: url, fileType: prores ? .mov : .mp4)
    writer.shouldOptimizeForNetworkUse = !prores
    let w = Int(opts.size.width), h = Int(opts.size.height)
    var vSettings: [String: Any] = [AVVideoWidthKey: w, AVVideoHeightKey: h]
    if prores {
        vSettings[AVVideoCodecKey] = AVVideoCodecType.proRes422
    } else if opts.codec == "hevc" {
        vSettings[AVVideoCodecKey] = AVVideoCodecType.hevc
        vSettings[AVVideoCompressionPropertiesKey] = [
            AVVideoAverageBitRateKey: opts.bitrate, AVVideoExpectedSourceFrameRateKey: Int(opts.fps.rounded()),
            AVVideoMaxKeyFrameIntervalKey: Int(opts.fps.rounded()) * 2,
        ]
    } else {
        vSettings[AVVideoCodecKey] = AVVideoCodecType.h264
        vSettings[AVVideoCompressionPropertiesKey] = [
            AVVideoAverageBitRateKey: opts.bitrate, AVVideoExpectedSourceFrameRateKey: Int(opts.fps.rounded()),
            AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel,
            AVVideoMaxKeyFrameIntervalKey: Int(opts.fps.rounded()) * 2,
        ]
    }
    let vIn = AVAssetWriterInput(mediaType: .video, outputSettings: vSettings)
    vIn.expectsMediaDataInRealTime = false
    guard writer.canAdd(vIn) else { throw ExportError("不支持这种视频编码") }
    writer.add(vIn)

    var aIn: AVAssetWriterInput? = nil
    if aOut != nil {
        let aSettings: [String: Any] = prores
            ? [AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: 48000, AVNumberOfChannelsKey: 2,
               AVLinearPCMBitDepthKey: 16, AVLinearPCMIsFloatKey: false, AVLinearPCMIsBigEndianKey: false,
               AVLinearPCMIsNonInterleaved: false]
            : [AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 48000, AVNumberOfChannelsKey: 2,
               AVEncoderBitRateKey: opts.quality == "small" ? 128_000 : 192_000]
        let a = AVAssetWriterInput(mediaType: .audio, outputSettings: aSettings)
        a.expectsMediaDataInRealTime = false
        if writer.canAdd(a) { writer.add(a); aIn = a }
    }

    guard reader.startReading() else { throw ExportError("读取合成画面失败：\(reader.error?.localizedDescription ?? "")") }
    guard writer.startWriting() else { throw ExportError("写入失败：\(writer.error?.localizedDescription ?? "")") }
    writer.startSession(atSourceTime: range.start)

    let group = DispatchGroup()
    let dur = max(range.duration.seconds, 0.001)
    let lock = NSLock()
    var lastEmit = Date.distantPast
    func pump(_ input: AVAssetWriterInput, _ output: AVAssetReaderOutput, label: String, video: Bool) {
        group.enter()
        let q = DispatchQueue(label: "export.\(label)")
        input.requestMediaDataWhenReady(on: q) {
            while input.isReadyForMoreMediaData {
                guard reader.status == .reading, let sb = output.copyNextSampleBuffer() else {
                    input.markAsFinished(); group.leave(); return
                }
                if !input.append(sb) { reader.cancelReading(); input.markAsFinished(); group.leave(); return }
                if video {
                    let t = (CMSampleBufferGetPresentationTimeStamp(sb) - range.start).seconds
                    lock.lock()
                    if Date().timeIntervalSince(lastEmit) > 0.4 { lastEmit = Date(); emit(["event": "progress", "progress": min(0.99, t / dur)]) }
                    lock.unlock()
                }
            }
        }
    }
    pump(vIn, vOut, label: "video", video: true)
    if let aIn, let aOut { pump(aIn, aOut, label: "audio", video: false) }
    group.wait()

    if reader.status == .failed || writer.status == .failed {
        writer.cancelWriting()
        throw ExportError(writer.error?.localizedDescription ?? reader.error?.localizedDescription ?? "未知错误")
    }
    writer.endSession(atSourceTime: range.end)
    let done = DispatchSemaphore(value: 0)
    writer.finishWriting { done.signal() }
    done.wait()
    guard writer.status == .completed else { throw ExportError(writer.error?.localizedDescription ?? "写入未完成") }
}

/// GIF：逐帧写入，循环播放，无声音
func writeGIF(comp: AVMutableComposition, vc: AVMutableVideoComposition, range: CMTimeRange,
              opts: EncodeOptions, to url: URL) throws {
    let (reader, vOut, _) = try makeReader(comp: comp, vc: vc, mix: nil, range: range)
    let frames = max(1, Int((range.duration.seconds * opts.fps).rounded()))
    guard let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.gif.identifier as CFString, frames, nil) else {
        throw ExportError("无法创建 GIF 文件")
    }
    CGImageDestinationSetProperties(dest, [kCGImagePropertyGIFDictionary: [kCGImagePropertyGIFLoopCount: 0]] as CFDictionary)
    // GIF 的帧间隔以 1/100 秒为单位；15fps 交替用 0.06 / 0.07 秒，总时长不走样
    func frameProps(_ i: Int) -> CFDictionary {
        let cs = (Double(i + 1) * 100 / opts.fps).rounded() - (Double(i) * 100 / opts.fps).rounded()
        let d = cs / 100
        return [kCGImagePropertyGIFDictionary: [kCGImagePropertyGIFDelayTime: d, kCGImagePropertyGIFUnclampedDelayTime: d]] as CFDictionary
    }
    let ci = CIContext()
    guard reader.startReading() else { throw ExportError("读取合成画面失败：\(reader.error?.localizedDescription ?? "")") }
    var n = 0
    while let sb = vOut.copyNextSampleBuffer() {
        guard let pb = CMSampleBufferGetImageBuffer(sb) else { continue }
        let img = CIImage(cvPixelBuffer: pb)
        guard let cg = ci.createCGImage(img, from: img.extent, format: .RGBA8, colorSpace: CGColorSpace(name: CGColorSpace.sRGB)) else { continue }
        CGImageDestinationAddImage(dest, cg, frameProps(n))
        n += 1
        if n % 5 == 0 { emit(["event": "progress", "progress": min(0.95, Double(n) / Double(frames))]) }
    }
    if reader.status == .failed { throw ExportError(reader.error?.localizedDescription ?? "读取失败") }
    guard n > 0 else { throw ExportError("选区里没有画面") }
    guard CGImageDestinationFinalize(dest) else { throw ExportError("写入 GIF 失败") }
}
