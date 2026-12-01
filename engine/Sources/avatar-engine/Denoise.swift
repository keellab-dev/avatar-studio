import Foundation
import AVFoundation
import Accelerate

// MARK: - denoise：麦克风降噪（本机运行，不依赖服务器）
//
// 频谱减法 + 门限：先找出录音里最安静的 15% 帧，把它们的平均频谱当作底噪（风扇、空调、电流声这类稳定噪声），
// 再逐帧按「信号比底噪高多少」给每个频点一个增益。增益在时间上快升慢降、在频率上做平滑，避免“水声”和吞字头。
//
// 用法：denoise --in mic.m4a --out mic.clean.m4a [--strength 0.6]
// strength 0~1：越大去得越狠，人声也越容易发闷。

private let FFT_N = 2048
private let HOP = 512

private final class STFT {
    let n: Int, half: Int
    let fft: vDSP.FFT<DSPSplitComplex>
    let window: [Float]
    var re: [Float], im: [Float], buf: [Float]

    init(n: Int) {
        self.n = n; half = n / 2
        fft = vDSP.FFT(log2n: vDSP_Length(log2(Double(n))), radix: .radix2, ofType: DSPSplitComplex.self)!
        window = vDSP.window(ofType: Float.self, usingSequence: .hanningDenormalized, count: n, isHalfWindow: false)
        re = [Float](repeating: 0, count: n / 2); im = re; buf = [Float](repeating: 0, count: n)
    }

    /// 取 x[start..<start+n]（越界补 0）加窗做 FFT；结果留在 re/im（打包格式：re[0]=直流，im[0]=奈奎斯特）
    func forward(_ x: UnsafeBufferPointer<Float>, _ start: Int) {
        for i in 0..<n { let j = start + i; buf[i] = (j >= 0 && j < x.count) ? x[j] * window[i] : 0 }
        re.withUnsafeMutableBufferPointer { rp in
            im.withUnsafeMutableBufferPointer { ip in
                var sc = DSPSplitComplex(realp: rp.baseAddress!, imagp: ip.baseAddress!)
                buf.withUnsafeBytes { b in
                    vDSP_ctoz(b.bindMemory(to: DSPComplex.self).baseAddress!, 2, &sc, 1, vDSP_Length(half))
                }
                fft.forward(input: sc, output: &sc)
            }
        }
    }

    /// 各频点的幅度（0...half，共 half+1 个）
    func magnitudes(into m: inout [Float]) {
        m[0] = abs(re[0]); m[half] = abs(im[0])
        for k in 1..<half { m[k] = (re[k] * re[k] + im[k] * im[k]).squareRoot() }
    }

    /// 乘增益后逆变换、加窗，叠加到 out[start...]
    func inverseAdd(gain g: [Float], into out: UnsafeMutableBufferPointer<Float>, _ start: Int) {
        re[0] *= g[0]; im[0] *= g[half]
        for k in 1..<half { re[k] *= g[k]; im[k] *= g[k] }
        re.withUnsafeMutableBufferPointer { rp in
            im.withUnsafeMutableBufferPointer { ip in
                var sc = DSPSplitComplex(realp: rp.baseAddress!, imagp: ip.baseAddress!)
                fft.inverse(input: sc, output: &sc)
                buf.withUnsafeMutableBytes { b in
                    vDSP_ztoc(&sc, 1, b.bindMemory(to: DSPComplex.self).baseAddress!, 2, vDSP_Length(half))
                }
            }
        }
        // 正反变换合起来放大了 2n 倍
        let s = 1 / Float(2 * n)
        for i in 0..<n { let j = start + i; if j >= 0 && j < out.count { out[j] += buf[i] * window[i] * s } }
    }
}

/// 对一个声道降噪；progress 回调 0~1
private func denoiseChannel(_ x: UnsafeBufferPointer<Float>, strength: Float, progress: (Double) -> Void) -> [Float] {
    let n = FFT_N, half = n / 2, hop = HOP
    let st = STFT(n: n)
    let first = -(n - hop), frames = (x.count - first) / hop + 1
    var mag = [Float](repeating: 0, count: half + 1)

    // 第一遍：每帧能量，找出最安静的 15%
    var energy = [Float](repeating: 0, count: frames)
    for f in 0..<frames {
        st.forward(x, first + f * hop); st.magnitudes(into: &mag)
        var e: Float = 0; vDSP_svesq(mag, 1, &e, vDSP_Length(half + 1)); energy[f] = e
        if f % 400 == 0 { progress(0.3 * Double(f) / Double(frames)) }
    }
    // 只在有声音的帧里挑（开头结尾补零的帧能量是 0，不能当底噪）
    let live = energy.filter { $0 > 1e-10 }.sorted()
    guard live.count > 8 else { return Array(x) }
    let th = live[max(0, Int(Double(live.count) * 0.15) - 1)]

    // 第二遍：安静帧的平均幅度谱 = 底噪
    var noise = [Float](repeating: 0, count: half + 1), cnt: Float = 0
    for f in 0..<frames where energy[f] > 1e-10 && energy[f] <= th {
        st.forward(x, first + f * hop); st.magnitudes(into: &mag)
        vDSP.add(noise, mag, result: &noise); cnt += 1
    }
    guard cnt > 0 else { return Array(x) }
    vDSP.divide(noise, cnt, result: &noise)

    // 第三遍：逐帧增益
    let over = 1 + 2.5 * strength                                // 过减系数
    let floorGain = Float(pow(10, -(8 + 22 * Double(strength)) / 20))   // 最低保留（0.6 ≈ -21 dB）
    var out = [Float](repeating: 0, count: x.count)
    var prev = [Float](repeating: 1, count: half + 1)
    var g = [Float](repeating: 1, count: half + 1), gs = g
    out.withUnsafeMutableBufferPointer { op in
        for f in 0..<frames {
            st.forward(x, first + f * hop); st.magnitudes(into: &mag)
            for k in 0...half {
                let s2 = mag[k] * mag[k], n2 = noise[k] * noise[k] * over
                g[k] = s2 > 1e-20 ? max(0, 1 - n2 / s2).squareRoot() : 0
            }
            // 频率上 5 点平滑，时间上快升慢降
            for k in 0...half {
                var sum: Float = 0, c: Float = 0
                for d in -2...2 { let j = k + d; if j >= 0 && j <= half { sum += g[j]; c += 1 } }
                let v = max(floorGain, sum / c)
                gs[k] = v >= prev[k] ? v : prev[k] * 0.55 + v * 0.45
            }
            prev = gs
            st.inverseAdd(gain: gs, into: op, first + f * hop)
            if f % 400 == 0 { progress(0.3 + 0.7 * Double(f) / Double(frames)) }
        }
    }
    // 汉宁窗分析 + 合成、步长 n/4：窗平方叠加恒为 1.5
    let norm: Float = 1 / 1.5
    vDSP.multiply(norm, out, result: &out)
    return out
}

func cmdDenoise(_ args: Args) {
    guard let input = args.str("in"), let output = args.str("out") else { fail("用法：denoise --in FILE --out FILE [--strength 0.6]") }
    let strength = Float(min(1, max(0, args.num("strength", 0.6))))
    do {
        let file = try AVAudioFile(forReading: URL(fileURLWithPath: input), commonFormat: .pcmFormatFloat32, interleaved: false)
        let fmt = file.processingFormat
        let len = AVAudioFrameCount(file.length)
        guard len > 0, let buf = AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: len) else { fail("音频是空的") }
        try file.read(into: buf)
        let chs = Int(fmt.channelCount), count = Int(buf.frameLength)
        guard let outBuf = AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: buf.frameLength) else { fail("内存不足") }
        outBuf.frameLength = buf.frameLength
        var last = -1.0
        for c in 0..<chs {
            let src = UnsafeBufferPointer(start: buf.floatChannelData![c], count: count)
            let res = denoiseChannel(src, strength: strength) { p in
                let v = (Double(c) + p) / Double(chs)
                if v - last >= 0.02 { last = v; emit(["event": "progress", "progress": (v * 100).rounded() / 100]) }
            }
            res.withUnsafeBufferPointer { r in outBuf.floatChannelData![c].update(from: r.baseAddress!, count: count) }
        }
        let outURL = URL(fileURLWithPath: output)
        let tmp = outURL.deletingLastPathComponent().appendingPathComponent(".denoise-\(ProcessInfo.processInfo.processIdentifier).m4a")
        try? FileManager.default.removeItem(at: tmp)
        do {
            let w = try AVAudioFile(forWriting: tmp, settings: [
                AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: fmt.sampleRate, AVNumberOfChannelsKey: chs,
                AVEncoderBitRateKey: chs > 1 ? 192_000 : 128_000,
            ], commonFormat: .pcmFormatFloat32, interleaved: false)
            try w.write(from: outBuf)
        }   // 出作用域时 AVAudioFile 关闭并写完文件
        try? FileManager.default.removeItem(at: outURL)
        try FileManager.default.moveItem(at: tmp, to: outURL)
        emit(["event": "denoised", "file": output, "strength": Double(strength), "duration": Double(count) / fmt.sampleRate])
    } catch {
        fail("降噪失败：\(error.localizedDescription)")
    }
}
