import Foundation
import AVFoundation
import CoreMedia
import Speech

/// 本机语音转文字（macOS 26+ 使用 SpeechAnalyzer + SpeechTranscriber，100% 本机离线，无时长限制，支持自定义词表与精确词级时间戳；旧系统回退 SFSpeechRecognizer）
/// 用法：avatar-engine transcribe --in audio.m4a --out transcript.json [--lang zh-CN] [--vocab 词1,词2]
func cmdTranscribe(_ args: Args) {
    guard let inPath = args.str("in"), let outPath = args.str("out") else {
        fail("用法：transcribe --in FILE --out FILE [--lang zh-CN] [--vocab 词1,词2]")
    }
    let lang = args.str("lang") ?? "zh-CN"
    let vocab = (args.str("vocab") ?? "").split(separator: ",").map { String($0).trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
    let inURL = URL(fileURLWithPath: inPath)
    guard FileManager.default.fileExists(atPath: inPath) else { fail("找不到音频文件：\(inPath)") }

    if #available(macOS 26.0, *) {
        do {
            try runBlocking {
                try await transcribeModern(inURL: inURL, outPath: outPath, lang: lang, vocab: vocab)
            }
            return
        } catch {
            fail("本机语音识别失败：\(error.localizedDescription)")
        }
    }

    transcribeLegacy(inURL: inURL, outPath: outPath, lang: lang)
}

@available(macOS 26.0, *)
private func transcribeModern(inURL: URL, outPath: String, lang: String, vocab: [String]) async throws {
    let asset = AVURLAsset(url: inURL)
    let duration = (try? await asset.load(.duration).seconds) ?? 0
    emit(["event": "progress", "progress": 0.02, "message": "准备本机语音模型"])

    let requested = Locale(identifier: lang)
    guard let locale = await SpeechTranscriber.supportedLocale(equivalentTo: requested) else {
        throw NSError(domain: "transcribe", code: 1, userInfo: [NSLocalizedDescriptionKey: "系统语音识别暂不支持「\(lang)」，请换一种语言试试"])
    }

    let transcriber = SpeechTranscriber(
        locale: locale,
        transcriptionOptions: [],
        reportingOptions: [],
        attributeOptions: [.audioTimeRange]
    )

    // 检查并自动下载本机语言资源（首次只需下载一次）
    let status = await AssetInventory.status(forModules: [transcriber])
    if status == .unsupported {
        throw NSError(domain: "transcribe", code: 2, userInfo: [NSLocalizedDescriptionKey: "当前系统不支持该语言的离线模型"])
    }
    if status != .installed {
        emit(["event": "progress", "progress": 0.05, "message": "正在下载语言资源（只需一次）"])
        if let req = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
            try await req.downloadAndInstall()
        }
    }

    let analyzer = SpeechAnalyzer(modules: [transcriber])
    if !vocab.isEmpty {
        let ctx = AnalysisContext()
        ctx.contextualStrings[.general] = vocab
        try await analyzer.setContext(ctx)
    }

    emit(["event": "progress", "progress": 0.10, "message": "本机识别语音中"])

    // 后台收集转录结果
    let collectTask = Task<[(Double, Double, String)], Error> {
        var rawRuns: [(Double, Double, String)] = []
        var lastEmit = 0.0
        for try await res in transcriber.results {
            let attr = res.text
            for run in attr.runs {
                let text = String(attr[run.range].characters)
                guard !text.isEmpty else { continue }
                if let tr = run.audioTimeRange {
                    let t0 = tr.start.seconds
                    let t1 = (tr.start + tr.duration).seconds
                    if t0.isFinite && t1.isFinite && t1 >= t0 {
                        rawRuns.append((t0, max(t1, t0 + 0.04), text))
                        if duration > 0.1 {
                            let now = Date().timeIntervalSince1970
                            if now - lastEmit > 0.35 {
                                lastEmit = now
                                emit(["event": "progress", "progress": min(0.95, 0.1 + 0.85 * (t1 / duration)), "message": "本机识别语音中"])
                            }
                        }
                    }
                }
            }
        }
        return rawRuns
    }

    // 直接通过 AVAudioFile 交给 SpeechAnalyzer（自动完成采样率/位深转换与流控，绝不丢帧）
    let audioFile = try AVAudioFile(forReading: inURL)
    let lastTime = try await analyzer.analyzeSequence(from: audioFile)
    if let lt = lastTime {
        try await analyzer.finalizeAndFinish(through: lt)
    } else {
        await analyzer.cancelAndFinishNow()
    }

    let rawRuns = try await collectTask.value
    guard !rawRuns.isEmpty else {
        throw NSError(domain: "transcribe", code: 6, userInfo: [NSLocalizedDescriptionKey: "没有识别到语音。换一种转录语言，或确认这段录制里有人声"])
    }

    saveTranscriptJSON(rawRuns: rawRuns, engineName: "apple.SpeechTranscriber/macOS", lang: lang, duration: duration, outPath: outPath)
}

private func transcribeLegacy(inURL: URL, outPath: String, lang: String) {
    let authSem = DispatchSemaphore(value: 0)
    var authStatus = SFSpeechRecognizer.authorizationStatus()
    if authStatus == .notDetermined {
        SFSpeechRecognizer.requestAuthorization { st in authStatus = st; authSem.signal() }
        authSem.wait()
    }
    guard authStatus == .authorized else {
        fail("没有语音识别权限，请在「系统设置 › 隐私与安全性 › 语音识别」中允许本应用")
    }
    guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: lang)), recognizer.isAvailable else {
        fail("系统语音识别暂不支持「\(lang)」或当前不可用")
    }
    let asset = AVURLAsset(url: inURL)
    let duration = (try? runBlocking { try await asset.load(.duration) }.seconds) ?? 0
    emit(["event": "progress", "progress": 0.05, "message": "本机识别语音中"])

    let req = SFSpeechURLRecognitionRequest(url: inURL)
    req.shouldReportPartialResults = true
    if recognizer.supportsOnDeviceRecognition { req.requiresOnDeviceRecognition = true }
    if #available(macOS 13.0, *) { req.addsPunctuation = true }

    let sem = DispatchSemaphore(value: 0)
    var finalResult: SFSpeechRecognitionResult?
    var recError: Error?
    _ = recognizer.recognitionTask(with: req) { result, error in
        if let result, result.isFinal { finalResult = result; sem.signal() }
        if let error { recError = error; sem.signal() }
    }
    sem.wait()
    if let recError, finalResult == nil { fail("本机语音识别失败：\(recError.localizedDescription)") }
    guard let segs = finalResult?.bestTranscription.segments, !segs.isEmpty else {
        fail("没有识别到语音，请确认录制里有人声或换一种语言")
    }
    let rawRuns = segs.map { ($0.timestamp, $0.timestamp + max(0.04, $0.duration), $0.substring) }
    saveTranscriptJSON(rawRuns: rawRuns, engineName: "apple.SFSpeechRecognizer", lang: lang, duration: duration, outPath: outPath)
}

private func saveTranscriptJSON(rawRuns: [(Double, Double, String)], engineName: String, lang: String, duration: Double, outPath: String) {
    let puncts = CharacterSet(charactersIn: "。！？.!?；;，,")
    var sentences: [[String: Any]] = []
    var curWords: [[String: Any]] = []
    var curText = ""
    var segStart: Double = 0
    var segEnd: Double = 0

    func flushSentence() {
        guard !curWords.isEmpty else { return }
        sentences.append([
            "start": (segStart * 1000).rounded() / 1000,
            "end": (segEnd * 1000).rounded() / 1000,
            "text": curText.trimmingCharacters(in: .whitespaces),
            "words": curWords,
        ])
        curWords = []; curText = ""
    }

    for (idx, item) in rawRuns.enumerated() {
        let (wStart, wEnd, word) = item
        if curWords.isEmpty { segStart = wStart }
        else if wStart - segEnd > 0.75 { flushSentence(); segStart = wStart }
        segEnd = wEnd
        curWords.append([
            "start": (wStart * 1000).rounded() / 1000,
            "end": (wEnd * 1000).rounded() / 1000,
            "word": word,
        ])
        let needsSpace = !curText.isEmpty && word.unicodeScalars.first.map { $0.isASCII && CharacterSet.alphanumerics.contains($0) } == true
            && curText.unicodeScalars.last.map { $0.isASCII && CharacterSet.alphanumerics.contains($0) } == true
        curText += (needsSpace ? " " : "") + word
        let endsWithPunct = word.unicodeScalars.last.map { puncts.contains($0) } ?? false
        if endsWithPunct && (curWords.count >= 6 || (idx + 1 < rawRuns.count && rawRuns[idx + 1].0 - wEnd > 0.25)) {
            flushSentence()
        }
    }
    flushSentence()

    let out: [String: Any] = [
        "version": 1,
        "engine": engineName,
        "language": lang,
        "duration": duration,
        "segments": sentences,
        "created": Int(Date().timeIntervalSince1970 * 1000),
    ]
    do {
        try writeJSON(out, to: URL(fileURLWithPath: outPath))
        emit(["event": "progress", "progress": 1.0, "message": "文字稿已生成"])
        emit(["event": "transcribed", "file": outPath, "count": sentences.count, "engine": engineName])
    } catch {
        fail("保存文字稿失败：\(error.localizedDescription)")
    }
}
