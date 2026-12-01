import Foundation
import AVFoundation
import ScreenCaptureKit
import CoreMedia
import AppKit
import Accelerate
import ImageIO
import UniformTypeIdentifiers

// MARK: - 单轨写入器（首个样本到来时按其格式建 writer）

final class TrackWriter: @unchecked Sendable {
    let url: URL
    let kind: Kind
    enum Kind { case video(fps: Int, bitrateFactor: Double), audio(channels: Int?, bitrate: Int) }

    private let q: DispatchQueue
    private var writer: AVAssetWriter?
    private var input: AVAssetWriterInput?
    private(set) var firstPTS: Double?
    private(set) var lastPTS: Double = 0
    private var lastPTSCM: CMTime = .invalid
    private(set) var count = 0
    private(set) var width = 0, height = 0
    private var finished = false
    private let label: String
    var onFirst: ((Double) -> Void)?

    init(url: URL, kind: Kind, label: String) {
        self.url = url; self.kind = kind; self.label = label
        self.q = DispatchQueue(label: "writer.\(label)")
        try? FileManager.default.removeItem(at: url)
    }

    private func setup(_ sb: CMSampleBuffer) -> Bool {
        guard let fmt = CMSampleBufferGetFormatDescription(sb) else { return false }
        let ft: AVFileType = url.pathExtension == "m4a" ? .m4a : .mp4
        guard let w = try? AVAssetWriter(outputURL: url, fileType: ft) else { return false }
        var settings: [String: Any]
        switch kind {
        case .video(let fps, let factor):
            let d = CMVideoFormatDescriptionGetDimensions(fmt)
            width = Int(d.width) & ~1; height = Int(d.height) & ~1
            let bitrate = max(2_000_000, Int(Double(width * height * fps) * factor))
            settings = [
                AVVideoCodecKey: AVVideoCodecType.h264,
                AVVideoWidthKey: width, AVVideoHeightKey: height,
                AVVideoCompressionPropertiesKey: [
                    AVVideoAverageBitRateKey: bitrate,
                    AVVideoExpectedSourceFrameRateKey: fps,
                    AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel,
                    AVVideoMaxKeyFrameIntervalKey: fps * 2,
                ],
            ]
        case .audio(let channels, let bitrate):
            let asbd = CMAudioFormatDescriptionGetStreamBasicDescription(fmt)?.pointee
            let ch = channels ?? Int(asbd?.mChannelsPerFrame ?? 1)
            let sr = asbd?.mSampleRate ?? 48000
            settings = [AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: sr,
                        AVNumberOfChannelsKey: min(2, max(1, ch)), AVEncoderBitRateKey: bitrate]
        }
        let inp = AVAssetWriterInput(mediaType: (kind.isVideo ? .video : .audio), outputSettings: settings,
                                     sourceFormatHint: fmt)
        inp.expectsMediaDataInRealTime = true
        guard w.canAdd(inp) else { return false }
        w.add(inp)
        guard w.startWriting() else { return false }
        let pts = CMSampleBufferGetPresentationTimeStamp(sb)
        w.startSession(atSourceTime: pts)
        writer = w; input = inp
        firstPTS = pts.seconds
        onFirst?(pts.seconds)
        return true
    }

    private func shiftSampleBuffer(_ sb: CMSampleBuffer, by shift: Double) -> CMSampleBuffer {
        guard shift > 0.0001 else { return sb }
        var count: CMItemCount = 0
        CMSampleBufferGetSampleTimingInfoArray(sb, entryCount: 0, arrayToFill: nil, entriesNeededOut: &count)
        guard count > 0 else { return sb }
        var timing = Array(repeating: CMSampleTimingInfo(), count: count)
        CMSampleBufferGetSampleTimingInfoArray(sb, entryCount: count, arrayToFill: &timing, entriesNeededOut: nil)
        let delta = CMTime(seconds: shift, preferredTimescale: 1_000_000_000)
        for i in 0..<timing.count {
            if timing[i].presentationTimeStamp.isValid {
                timing[i].presentationTimeStamp = CMTimeSubtract(timing[i].presentationTimeStamp, delta)
            }
            if timing[i].decodeTimeStamp.isValid {
                timing[i].decodeTimeStamp = CMTimeSubtract(timing[i].decodeTimeStamp, delta)
            }
        }
        var out: CMSampleBuffer?
        let err = CMSampleBufferCreateCopyWithNewTiming(allocator: kCFAllocatorDefault, sampleBuffer: sb,
                                                        sampleTimingEntryCount: count, sampleTimingArray: &timing, sampleBufferOut: &out)
        return (err == noErr && out != nil) ? out! : sb
    }

    func append(_ sb: CMSampleBuffer, ptsShift: Double = 0) {
        q.async { [self] in
            if finished { return }
            let adjusted = shiftSampleBuffer(sb, by: ptsShift)
            let pts = CMSampleBufferGetPresentationTimeStamp(adjusted)
            guard pts.isValid && pts.isNumeric else { return }
            if lastPTSCM.isValid && CMTimeCompare(pts, lastPTSCM) <= 0 { return }
            if writer == nil, !setup(adjusted) { return }
            guard let inp = input, inp.isReadyForMoreMediaData, writer?.status == .writing else { return }
            if inp.append(adjusted) {
                count += 1
                lastPTSCM = pts
                lastPTS = pts.seconds
            } else if let err = writer?.error {
                FileHandle.standardError.write("[\(label)] append failed: \(err.localizedDescription)\n".data(using: .utf8)!)
            }
        }
    }

    func finish() async {
        await withCheckedContinuation { (c: CheckedContinuation<Void, Never>) in
            q.async { [self] in
                finished = true
                guard let w = writer, w.status == .writing else { c.resume(); return }
                input?.markAsFinished()
                w.finishWriting { c.resume() }
            }
        }
    }

    var info: [String: Any]? {
        guard let f = firstPTS, writer?.status == .completed || writer?.status == .writing else { return nil }
        var d: [String: Any] = ["file": url.lastPathComponent, "start": f, "end": lastPTS, "samples": count]
        if case .video(let fps, _) = kind { d["width"] = width; d["height"] = height; d["fps"] = fps }
        return d
    }
}

extension TrackWriter.Kind { var isVideo: Bool { if case .video = self { return true }; return false } }

// MARK: - 录制会话

final class RecordSession: NSObject, SCStreamOutput, SCStreamDelegate,
                           AVCaptureVideoDataOutputSampleBufferDelegate,
                           AVCaptureAudioDataOutputSampleBufferDelegate, @unchecked Sendable {
    let dir: URL
    let args: Args
    var stream: SCStream?
    var screenW: TrackWriter!
    var systemW: TrackWriter?
    var cameraW: TrackWriter?
    var micW: TrackWriter?
    var camSession: AVCaptureSession?
    var micSession: AVCaptureSession?
    var source: [String: Any] = [:]
    var eventsFile: FileHandle?
    var mouseTimer: DispatchSourceTimer?
    var lastDown = false
    var startedAt: Double?
    var stopping = false
    var isPaused = false
    var pauseBeganHost: Double?
    var pausedTotal: Double = 0
    private let pauseLock = NSLock()
    let sampleQ = DispatchQueue(label: "capture.samples")
    let camQ = DispatchQueue(label: "capture.camera")
    // 摄像头预览帧（--camera-preview）：录制引擎是摄像头唯一的使用者，把缩小的画面转给界面的气泡窗口。
    // 气泡自己再开摄像头的话，这台 USB 摄像头同时供两个程序时会有一方拿不到新画面。
    let previewQ = DispatchQueue(label: "camera.preview")
    var previewOn = false, previewBusy = false, lastPreview = 0.0
    let micQ = DispatchQueue(label: "capture.mic")
    var lastLevelEmit = 0.0

    init(dir: URL, args: Args) {
        self.dir = dir; self.args = args
        super.init()
    }

    // ---------------- 启动
    func start() async throws {
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let fps = args.int("fps", 60)
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)

        // 排除本软件自己的窗口（控制条、摄像头气泡、提词器）
        let excludePids = Set((args.str("exclude-pids") ?? "").split(separator: ",").compactMap { Int32($0) })
        let excludedApps = content.applications.filter { excludePids.contains($0.processID) }

        let filter: SCContentFilter
        let cfg = SCStreamConfiguration()
        if let wid = args.str("window").flatMap(UInt32.init) {
            guard let win = content.windows.first(where: { $0.windowID == wid }) else { throw Fail("找不到要录制的窗口") }
            filter = SCContentFilter(desktopIndependentWindow: win)
            source = ["type": "window", "windowID": wid, "app": win.owningApplication?.applicationName ?? "",
                      "frame": [win.frame.origin.x, win.frame.origin.y, win.frame.width, win.frame.height]]
        } else {
            let did = args.str("display").flatMap(UInt32.init) ?? CGMainDisplayID()
            guard let disp = content.displays.first(where: { $0.displayID == did }) else { throw Fail("找不到要录制的显示器") }
            filter = SCContentFilter(display: disp, excludingApplications: excludedApps, exceptingWindows: [])
            source = ["type": "display", "displayID": did,
                      "frame": [disp.frame.origin.x, disp.frame.origin.y, disp.frame.width, disp.frame.height]]
            if let r = args.str("region")?.split(separator: ",").compactMap({ Double($0) }), r.count == 4 {
                let rect = CGRect(x: r[0], y: r[1], width: r[2], height: r[3])  // 显示器内坐标（点，左上原点）
                cfg.sourceRect = rect
                source["type"] = "region"
                source["region"] = r
            }
        }
        if args.has("no-menubar"), source["type"] as? String == "display" {
            // 不含菜单栏：从顶部裁掉菜单栏高度
            let f = source["frame"] as! [CGFloat]
            let mb = NSStatusBar.system.thickness
            cfg.sourceRect = CGRect(x: 0, y: mb, width: f[2], height: f[3] - mb)
            source["region"] = [0, Double(mb), Double(f[2]), Double(f[3] - mb)]
        }
        let scale = Double(filter.pointPixelScale)
        let rect = cfg.sourceRect.isEmpty ? filter.contentRect : cfg.sourceRect
        cfg.width = Int(rect.width * scale) & ~1
        cfg.height = Int(rect.height * scale) & ~1
        cfg.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(fps))
        cfg.pixelFormat = kCVPixelFormatType_32BGRA
        cfg.showsCursor = !args.has("hide-cursor")
        cfg.queueDepth = 6
        source["scale"] = scale
        source["pixelSize"] = [cfg.width, cfg.height]

        screenW = TrackWriter(url: dir.appendingPathComponent("screen.mp4"), kind: .video(fps: fps, bitrateFactor: 0.07), label: "screen")
        screenW.onFirst = { [weak self] t in
            self?.startedAt = t
            emit(["event": "started", "t": t])
        }
        if args.has("system-audio") {
            cfg.capturesAudio = true
            cfg.sampleRate = 48000
            cfg.channelCount = 2
            cfg.excludesCurrentProcessAudio = true
            systemW = TrackWriter(url: dir.appendingPathComponent("system.m4a"), kind: .audio(channels: 2, bitrate: 192_000), label: "system")
        }

        let s = SCStream(filter: filter, configuration: cfg, delegate: self)
        try s.addStreamOutput(self, type: .screen, sampleHandlerQueue: sampleQ)
        if systemW != nil { try s.addStreamOutput(self, type: .audio, sampleHandlerQueue: sampleQ) }
        stream = s

        try warm()
        // 预热时摄像头 / 麦克风已经在跑，到这里才开始写文件
        if args.str("camera") != nil {
            let w = TrackWriter(url: dir.appendingPathComponent("camera.mp4"), kind: .video(fps: 30, bitrateFactor: 0.12), label: "camera")
            camQ.sync { cameraW = w }
        }
        if args.str("mic") != nil {
            let w = TrackWriter(url: dir.appendingPathComponent("mic.m4a"), kind: .audio(channels: 1, bitrate: 128_000), label: "mic")
            micQ.sync { micW = w }
        }

        try await s.startCapture()
        startMouse()
    }

    /// 预热：先打开摄像头和麦克风（摄像头开始出预览帧），还不写文件。
    /// 倒计时期间调用，USB 摄像头启动要两三秒，等倒计时结束再开就会错过开头。可重复调用。
    func warm() throws {
        previewOn = args.has("camera-preview")
        if camSession == nil, let camID = args.str("camera") { try startCamera(camID) }
        if micSession == nil, let micID = args.str("mic") { try startMic(micID) }
    }

    struct Fail: LocalizedError { let msg: String; init(_ m: String) { msg = m }; var errorDescription: String? { msg } }

    private func startCamera(_ id: String) throws {
        guard let dev = AVCaptureDevice(uniqueID: id) ?? AVCaptureDevice.default(for: .video) else { throw Fail("找不到摄像头") }
        let sess = AVCaptureSession()
        sess.beginConfiguration()
        sess.sessionPreset = sess.canSetSessionPreset(.hd1920x1080) ? .hd1920x1080 : .high
        let inp = try AVCaptureDeviceInput(device: dev)
        guard sess.canAddInput(inp) else { throw Fail("无法使用摄像头") }
        sess.addInput(inp)
        let out = AVCaptureVideoDataOutput()
        out.videoSettings = [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA]
        out.alwaysDiscardsLateVideoFrames = true
        out.setSampleBufferDelegate(self, queue: camQ)
        guard sess.canAddOutput(out) else { throw Fail("无法读取摄像头画面") }
        sess.addOutput(out)
        sess.commitConfiguration()
        camSession = sess
        sess.startRunning()
    }

    private func startMic(_ id: String) throws {
        guard let dev = AVCaptureDevice(uniqueID: id) ?? AVCaptureDevice.default(for: .audio) else { throw Fail("找不到麦克风") }
        let sess = AVCaptureSession()
        let inp = try AVCaptureDeviceInput(device: dev)
        guard sess.canAddInput(inp) else { throw Fail("无法使用麦克风") }
        sess.addInput(inp)
        let out = AVCaptureAudioDataOutput()
        out.setSampleBufferDelegate(self, queue: micQ)
        guard sess.canAddOutput(out) else { throw Fail("无法读取麦克风") }
        sess.addOutput(out)
        micSession = sess
        sess.startRunning()
    }

    func pause() {
        pauseLock.lock()
        if !isPaused && !stopping {
            isPaused = true
            pauseBeganHost = hostNow()
            pauseLock.unlock()
            emit(["event": "paused"])
        } else {
            pauseLock.unlock()
        }
    }

    func resume() {
        pauseLock.lock()
        if isPaused && !stopping {
            if let began = pauseBeganHost {
                pausedTotal += max(0, hostNow() - began)
            }
            pauseBeganHost = nil
            isPaused = false
            pauseLock.unlock()
            emit(["event": "resumed"])
        } else {
            pauseLock.unlock()
        }
    }

    private func pauseSnapshot() -> (paused: Bool, shift: Double) {
        pauseLock.lock()
        let p = isPaused
        let s = pausedTotal
        pauseLock.unlock()
        return (p, s)
    }

    // ---------------- 鼠标轨迹（60Hz 采样位置与按键状态；不需要辅助功能权限）
    private func startMouse() {
        let url = dir.appendingPathComponent("events.jsonl")
        FileManager.default.createFile(atPath: url.path, contents: nil)
        eventsFile = try? FileHandle(forWritingTo: url)
        let t = DispatchSource.makeTimerSource(queue: DispatchQueue(label: "mouse"))
        t.schedule(deadline: .now(), repeating: .milliseconds(16))
        t.setEventHandler { [weak self] in
            guard let self, let fh = self.eventsFile else { return }
            let ps = self.pauseSnapshot()
            if ps.paused { return }
            let p = NSEvent.mouseLocation               // 全局坐标，左下原点（点）
            let down = NSEvent.pressedMouseButtons & 1 == 1
            var line = String(format: "{\"t\":%.4f,\"x\":%.1f,\"y\":%.1f", hostNow() - ps.shift, p.x, p.y)
            if down != self.lastDown { line += down ? ",\"down\":1" : ",\"up\":1"; self.lastDown = down }
            line += "}\n"
            fh.write(line.data(using: .utf8)!)
        }
        t.resume()
        mouseTimer = t
    }

    // ---------------- 样本回调
    func stream(_ stream: SCStream, didOutputSampleBuffer sb: CMSampleBuffer, of type: SCStreamOutputType) {
        guard sb.isValid, !stopping else { return }
        let ps = pauseSnapshot()
        if ps.paused { return }
        switch type {
        case .screen:
            guard let atts = CMSampleBufferGetSampleAttachmentsArray(sb, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
                  let raw = atts.first?[.status] as? Int, let st = SCFrameStatus(rawValue: raw), st == .complete else { return }
            screenW.append(sb, ptsShift: ps.shift)
        case .audio:
            systemW?.append(sb, ptsShift: ps.shift)
        default: break
        }
    }

    /// 每秒最多 30 帧，缩到 640 宽编成 JPEG 发给界面；上一帧还没编完就跳过，不拖慢录制
    func sendPreview(_ sb: CMSampleBuffer, ptsShift: Double = 0) {
        guard previewOn, let pb = CMSampleBufferGetImageBuffer(sb) else { return }
        let now = hostNow()
        if previewBusy || now - lastPreview < 1.0 / 31 { return }
        previewBusy = true; lastPreview = now
        let t = CMSampleBufferGetPresentationTimeStamp(sb).seconds - ptsShift   // 宿主时钟，和 session.json 里各轨的 start 同源
        previewQ.async { [self] in
            defer { camQ.async { self.previewBusy = false } }
            guard let jpg = previewJPEG(pb, width: 640) else { return }
            emit(["event": "camframe", "t": t, "jpg": jpg.base64EncodedString()])
        }
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        if !stopping { emit(["event": "error", "message": "屏幕录制中断：\(error.localizedDescription)"]) }
    }

    func captureOutput(_ output: AVCaptureOutput, didOutput sb: CMSampleBuffer, from connection: AVCaptureConnection) {
        guard !stopping else { return }
        let ps = pauseSnapshot()
        if output is AVCaptureVideoDataOutput {
            if !ps.paused { cameraW?.append(sb, ptsShift: ps.shift) }
            sendPreview(sb, ptsShift: ps.shift)
            return
        }
        if !ps.paused { micW?.append(sb, ptsShift: ps.shift) }
        // 麦克风音量（给界面电平表）
        let now = hostNow()
        if now - lastLevelEmit > 0.1, let ch = connection.audioChannels.first {
            lastLevelEmit = now
            let db = Double(ch.averagePowerLevel)
            emit(["event": "level", "mic": max(0, min(1, (db + 50) / 50))])
        }
    }

    // ---------------- 停止
    func stop() async {
        stopping = true
        mouseTimer?.cancel()
        try? await stream?.stopCapture()
        camSession?.stopRunning()
        micSession?.stopRunning()
        await screenW?.finish()
        await systemW?.finish()
        await cameraW?.finish()
        await micW?.finish()
        try? eventsFile?.close()

        var tracks: [String: Any] = [:]
        if let i = screenW?.info { tracks["screen"] = i }
        if let i = systemW?.info { tracks["system"] = i }
        if let i = cameraW?.info { tracks["camera"] = i }
        if let i = micW?.info { tracks["mic"] = i }
        let session: [String: Any] = [
            "version": 1, "created": Date().timeIntervalSince1970, "source": source, "tracks": tracks,
            "events": "events.jsonl", "mainScreenHeight": NSScreen.screens.first?.frame.height ?? 0,
            "cursorHidden": args.has("hide-cursor"),
        ]
        try? writeJSON(session, to: dir.appendingPathComponent("session.json"))
        let dur = (screenW?.info?["end"] as? Double ?? 0) - (screenW?.info?["start"] as? Double ?? 0)
        emit(["event": "stopped", "dir": dir.path, "duration": dur, "tracks": Array(tracks.keys)])
    }
}

/// record：开始录制，标准输入收到 "stop" 后结束。
func cmdRecord(_ args: Args) {
    guard let out = args.str("out") else { fail("缺少 --out 目录") }
    let sess = RecordSession(dir: URL(fileURLWithPath: out), args: args)
    let begin = {
        Task {
            do {
                try await sess.start()
                emit(["event": "recording"])
            } catch {
                fail("无法开始录制：\(error.localizedDescription)")
            }
        }
    }
    // --warmup：先打开摄像头和麦克风（倒计时期间），标准输入收到 "go" 再开始录；否则马上开始
    if args.has("warmup") {
        do { try sess.warm(); emit(["event": "warm"]) } catch { fail("无法打开摄像头或麦克风：\(error.localizedDescription)") }
    } else { _ = begin() }
    // 读取控制指令
    DispatchQueue.global().async {
        while let line = readLine() {
            let cmd = line.trimmingCharacters(in: .whitespaces)
            if cmd == "go" { _ = begin(); continue }
            if cmd == "pause" { sess.pause(); continue }
            if cmd == "resume" { sess.resume(); continue }
            if cmd == "stop" { break }
        }
        Task {
            await sess.stop()
            exit(0)
        }
    }
    // 每秒报告一次时长
    let tick = DispatchSource.makeTimerSource(queue: .main)
    tick.schedule(deadline: .now() + 1, repeating: 1)
    tick.setEventHandler {
        if let s = sess.startedAt, !sess.stopping, !sess.isPaused {
            emit(["event": "tick", "elapsed": max(0, hostNow() - s - sess.pausedTotal)])
        }
    }
    tick.resume()
    NSApplication.shared.setActivationPolicy(.prohibited)
    RunLoop.main.run()
}

/// 摄像头预览帧：纯 CPU（vImage 缩放 + ImageIO 编 JPEG），一帧约 2 毫秒。
/// 不能用 Core Image：没有显卡加速的机器（比如虚拟机）上一帧要 3 秒，还会拖住摄像头录制，录几秒就收不到新画面。
func previewJPEG(_ pb: CVPixelBuffer, width W: Int) -> Data? {
    CVPixelBufferLockBaseAddress(pb, .readOnly); defer { CVPixelBufferUnlockBaseAddress(pb, .readOnly) }
    guard CVPixelBufferGetPixelFormatType(pb) == kCVPixelFormatType_32BGRA, let base = CVPixelBufferGetBaseAddress(pb) else { return nil }
    let sw = CVPixelBufferGetWidth(pb), sh = CVPixelBufferGetHeight(pb)
    var src = vImage_Buffer(data: base, height: vImagePixelCount(sh), width: vImagePixelCount(sw), rowBytes: CVPixelBufferGetBytesPerRow(pb))
    let H = max(2, Int((Double(sh) * Double(W) / Double(max(sw, 1))).rounded()))
    var dst = vImage_Buffer()
    guard vImageBuffer_Init(&dst, vImagePixelCount(H), vImagePixelCount(W), 32, vImage_Flags(kvImageNoFlags)) == kvImageNoError else { return nil }
    defer { free(dst.data) }
    guard vImageScale_ARGB8888(&src, &dst, nil, vImage_Flags(kvImageNoFlags)) == kvImageNoError else { return nil }
    guard let ctx = CGContext(data: dst.data, width: W, height: H, bitsPerComponent: 8, bytesPerRow: dst.rowBytes,
                              space: CGColorSpaceCreateDeviceRGB(),
                              bitmapInfo: CGImageAlphaInfo.noneSkipFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue),
          let cg = ctx.makeImage() else { return nil }
    let out = NSMutableData()
    guard let d = CGImageDestinationCreateWithData(out, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
    CGImageDestinationAddImage(d, cg, [kCGImageDestinationLossyCompressionQuality: 0.78] as CFDictionary)
    return CGImageDestinationFinalize(d) ? out as Data : nil
}
