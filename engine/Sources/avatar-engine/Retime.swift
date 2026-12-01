import Foundation
import AVFoundation
import CoreMedia

/// retime --in avatar.mp4 --ref camera.mp4 --out FILE [--segments JSON]
///
/// GPU 服务按帧序号逐帧生成形象画面，并以固定帧率写出（第 i 帧放在 i/fps 秒）。
/// 摄像头轨是按真实采集时间写的可变帧率，掉帧时两者会越跑越偏，口型对不上。
/// 这里把形象画面第 i 帧重新放到摄像头第 i 帧的真实时间上（重新编码），
/// 同时把服务器给的“无人脸片段”（按 i/fps 计的秒数）换算到真实时间。
func cmdRetime(_ args: Args) {
    guard let input = args.str("in"), let ref = args.str("ref"), let outPath = args.str("out") else {
        fail("用法：retime --in FILE --ref FILE --out FILE [--segments JSON]")
    }
    do {
        // 1. 摄像头轨每一帧的真实时间（按显示顺序）
        let refAsset = AVURLAsset(url: URL(fileURLWithPath: ref))
        guard let refTrack = try runBlocking({ try await refAsset.loadTracks(withMediaType: .video) }).first else { fail("摄像头轨没有画面") }
        let refReader = try AVAssetReader(asset: refAsset)
        let refOut = AVAssetReaderTrackOutput(track: refTrack, outputSettings: nil)
        refOut.alwaysCopiesSampleData = false
        refReader.add(refOut)
        guard refReader.startReading() else { fail("读不到摄像头轨：\(refReader.error?.localizedDescription ?? "")") }
        var refPTS: [Double] = []
        while let sb = refOut.copyNextSampleBuffer() {
            if CMSampleBufferGetNumSamples(sb) > 0 { refPTS.append(CMSampleBufferGetPresentationTimeStamp(sb).seconds) }
        }
        refPTS.sort()
        guard let t0 = refPTS.first else { fail("摄像头轨没有画面") }
        refPTS = refPTS.map { $0 - t0 }

        // 2. 形象轨
        let inAsset = AVURLAsset(url: URL(fileURLWithPath: input))
        guard let inTrack = try runBlocking({ try await inAsset.loadTracks(withMediaType: .video) }).first else { fail("形象画面没有视频") }
        let size = try runBlocking { try await inTrack.load(.naturalSize) }
        let nominal = Double(try runBlocking { try await inTrack.load(.nominalFrameRate) })
        let inDur = try runBlocking { try await inAsset.load(.duration) }.seconds
        let fps = nominal > 1 ? nominal : 30
        let n = Int((inDur * fps).rounded())
        let m = refPTS.count
        // 帧数应当一致；差得多说明不是同一条摄像头轨生成的，不能硬对
        guard abs(n - m) <= max(3, m / 100) else { fail("形象画面（约 \(n) 帧）和摄像头轨（\(m) 帧）帧数对不上") }

        let reader = try AVAssetReader(asset: inAsset)
        let out = AVAssetReaderTrackOutput(track: inTrack, outputSettings: [
            kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
        ])
        out.alwaysCopiesSampleData = false
        reader.add(out)

        let outURL = URL(fileURLWithPath: outPath)
        try? FileManager.default.removeItem(at: outURL)
        let writer = try AVAssetWriter(outputURL: outURL, fileType: .mp4)
        let w = Int(size.width) & ~1, h = Int(size.height) & ~1
        let inp = AVAssetWriterInput(mediaType: .video, outputSettings: [
            AVVideoCodecKey: AVVideoCodecType.h264,
            AVVideoWidthKey: w, AVVideoHeightKey: h,
            AVVideoCompressionPropertiesKey: [
                AVVideoAverageBitRateKey: max(4_000_000, Int(Double(w * h) * 30 * 0.2)),
                AVVideoExpectedSourceFrameRateKey: 30,
                AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel,
                AVVideoMaxKeyFrameIntervalKey: 60,
            ],
        ])
        inp.expectsMediaDataInRealTime = false
        guard writer.canAdd(inp) else { fail("无法创建形象画面写入器") }
        writer.add(inp)
        guard reader.startReading() else { fail("读不到形象画面：\(reader.error?.localizedDescription ?? "")") }
        guard writer.startWriting() else { fail("写不了形象画面：\(writer.error?.localizedDescription ?? "")") }
        writer.startSession(atSourceTime: .zero)

        // 相邻帧间隔的中位数，用作最后一帧的时长
        let gaps = zip(refPTS.dropFirst(), refPTS).map { $0 - $1 }.sorted()
        let frameDur = gaps.isEmpty ? 1.0 / 30 : max(1.0 / 120, gaps[gaps.count / 2])
        func ct(_ s: Double) -> CMTime { CMTime(seconds: s, preferredTimescale: 90000) }

        var i = 0, maxDrift = 0.0, lastPTS = 0.0
        while i < m, let sb = out.copyNextSampleBuffer() {
            guard CMSampleBufferGetNumSamples(sb) > 0 else { continue }
            let next = i + 1 < m ? refPTS[i + 1] : refPTS[i] + frameDur
            var timing = CMSampleTimingInfo(duration: ct(next - refPTS[i]), presentationTimeStamp: ct(refPTS[i]), decodeTimeStamp: .invalid)
            var copy: CMSampleBuffer?
            guard CMSampleBufferCreateCopyWithNewTiming(allocator: nil, sampleBuffer: sb, sampleTimingEntryCount: 1,
                                                        sampleTimingArray: &timing, sampleBufferOut: &copy) == noErr, let c = copy else {
                fail("处理形象画面第 \(i) 帧失败")
            }
            while !inp.isReadyForMoreMediaData { usleep(2000) }
            guard inp.append(c) else { fail("写入形象画面失败：\(writer.error?.localizedDescription ?? "")") }
            maxDrift = max(maxDrift, abs(Double(i) / fps - refPTS[i]))
            lastPTS = refPTS[i]
            i += 1
            if i % 300 == 0 { emit(["event": "progress", "progress": Double(i) / Double(m)]) }
        }
        reader.cancelReading()
        inp.markAsFinished()
        writer.endSession(atSourceTime: ct(lastPTS + frameDur))
        let done = DispatchSemaphore(value: 0)
        writer.finishWriting { done.signal() }
        done.wait()
        guard writer.status == .completed else { fail("写入形象画面失败：\(writer.error?.localizedDescription ?? "未知错误")") }

        // 3. 无人脸片段：服务器按 帧序号/fps 给出秒数，换算成真实时间
        func realTime(_ s: Double) -> Double {
            let x = s * fps
            let k = Int(x.rounded(.down))
            if k < 0 { return 0 }
            if k >= refPTS.count - 1 { return (refPTS.last ?? 0) + (x - Double(refPTS.count - 1)) / fps }
            return refPTS[k] + (refPTS[k + 1] - refPTS[k]) * (x - Double(k))
        }
        var segs: [[Double]] = []
        if let js = args.str("segments"), let d = js.data(using: .utf8),
           let arr = (try? JSONSerialization.jsonObject(with: d)) as? [[Double]] {
            segs = arr.filter { $0.count == 2 }.map { [(realTime($0[0]) * 100).rounded() / 100, (realTime($0[1]) * 100).rounded() / 100] }
        }
        emit(["event": "retimed", "file": outPath, "frames": i, "refFrames": m, "srcFrames": n,
              "maxDrift": (maxDrift * 1000).rounded() / 1000, "segments": segs])
    } catch {
        fail("对齐形象画面失败：\(error.localizedDescription)")
    }
}
