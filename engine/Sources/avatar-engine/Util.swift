import Foundation
import CoreMedia

/// 向标准输出写一行 JSON（界面进程逐行解析）。
/// 加锁：摄像头预览帧一行几十 KB，多个线程同时写会把行搅在一起（管道只保证 512 字节以内的写入不被打断）。
private let emitLock = NSLock()
func emit(_ obj: [String: Any]) {
    if let data = try? JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys]),
       let s = String(data: data, encoding: .utf8) {
        let line = (s + "\n").data(using: .utf8)!
        emitLock.lock(); defer { emitLock.unlock() }
        FileHandle.standardOutput.write(line)
    }
}

func fail(_ msg: String, code: Int32 = 1) -> Never {
    emit(["event": "error", "message": msg])
    exit(code)
}

/// 宿主时钟（与 ScreenCaptureKit / AVCapture 样本时间戳同源）当前秒数。
func hostNow() -> Double {
    CMClockGetTime(CMClockGetHostTimeClock()).seconds
}

/// 简单参数解析：--key value / --flag
struct Args {
    var values: [String: String] = [:]
    var flags: Set<String> = []
    var positional: [String] = []

    init(_ argv: [String]) {
        var i = 0
        while i < argv.count {
            let a = argv[i]
            if a.hasPrefix("--") {
                let k = String(a.dropFirst(2))
                if i + 1 < argv.count, !argv[i + 1].hasPrefix("--") {
                    values[k] = argv[i + 1]; i += 2
                } else { flags.insert(k); i += 1 }
            } else { positional.append(a); i += 1 }
        }
    }
    func str(_ k: String) -> String? { values[k] }
    func num(_ k: String, _ d: Double) -> Double { values[k].flatMap(Double.init) ?? d }
    func int(_ k: String, _ d: Int) -> Int { values[k].flatMap(Int.init) ?? d }
    func has(_ k: String) -> Bool { flags.contains(k) || values[k] != nil }
}

/// 在同步上下文里等待 async 结果。
func runBlocking<T>(_ body: @escaping () async throws -> T) throws -> T {
    let sem = DispatchSemaphore(value: 0)
    var result: Result<T, Error>!
    Task.detached {
        do { result = .success(try await body()) } catch { result = .failure(error) }
        sem.signal()
    }
    sem.wait()
    return try result.get()
}

func writeJSON(_ obj: Any, to url: URL) throws {
    let data = try JSONSerialization.data(withJSONObject: obj, options: [.prettyPrinted, .sortedKeys])
    try data.write(to: url)
}
