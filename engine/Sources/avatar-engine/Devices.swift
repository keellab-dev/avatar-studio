import Foundation
import AVFoundation
import ScreenCaptureKit
import CoreGraphics
import AppKit

/// list：显示器、窗口、摄像头、麦克风与权限状态。
func cmdList(_ args: Args) {
    // 看门狗：系统录屏服务卡住时 SCShareableContent 会一直不返回。卡住的查询挂在系统服务上，
    // 之后服务重置连接时会把正在进行的录制一起掐断，所以超时就自己退出，不留着。
    DispatchQueue.global().asyncAfter(deadline: .now() + 6) {
        emit(["event": "error", "message": "读取屏幕信息超时"]); exit(3)
    }
    var out: [String: Any] = [:]
    let screenOK = CGPreflightScreenCaptureAccess()
    out["permissions"] = [
        "screen": screenOK,
        "camera": AVCaptureDevice.authorizationStatus(for: .video) == .authorized,
        "microphone": AVCaptureDevice.authorizationStatus(for: .audio) == .authorized,
    ]

    let cams = AVCaptureDevice.DiscoverySession(
        deviceTypes: [.builtInWideAngleCamera, .external, .continuityCamera],
        mediaType: .video, position: .unspecified).devices
    out["cameras"] = cams.map { ["id": $0.uniqueID, "name": $0.localizedName] }
    let mics = AVCaptureDevice.DiscoverySession(
        deviceTypes: [.microphone, .external], mediaType: .audio, position: .unspecified).devices
    out["microphones"] = mics.map { ["id": $0.uniqueID, "name": $0.localizedName] }

    if screenOK {
        do {
            let content = try runBlocking { try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true) }
            let names = Dictionary(uniqueKeysWithValues: NSScreen.screens.compactMap { s -> (CGDirectDisplayID, String)? in
                guard let n = s.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber else { return nil }
                return (CGDirectDisplayID(n.uint32Value), s.localizedName)
            })
            out["displays"] = content.displays.map { d -> [String: Any] in
                ["id": d.displayID, "width": d.width, "height": d.height,
                 "frame": [d.frame.origin.x, d.frame.origin.y, d.frame.width, d.frame.height],
                 "name": names[d.displayID] ?? "显示器 \(d.displayID)",
                 "main": CGDisplayIsMain(d.displayID) != 0]
            }
            let myPid = ProcessInfo.processInfo.processIdentifier
            let exclude = Set((args.str("exclude-pids") ?? "").split(separator: ",").compactMap { Int32($0) } + [myPid])
            out["windows"] = content.windows.compactMap { w -> [String: Any]? in
                guard let app = w.owningApplication, w.isOnScreen, w.windowLayer == 0,
                      w.frame.width >= 120, w.frame.height >= 80, !exclude.contains(app.processID) else { return nil }
                return ["id": w.windowID, "app": app.applicationName, "bundle": app.bundleIdentifier,
                        "title": w.title ?? "", "pid": app.processID,
                        "frame": [w.frame.origin.x, w.frame.origin.y, w.frame.width, w.frame.height]]
            }
        } catch {
            out["displays"] = []; out["windows"] = []
            out["error"] = "读取屏幕信息失败：\(error.localizedDescription)"
        }
    } else {
        out["displays"] = []; out["windows"] = []
    }
    emit(out)
}

/// permit：请求屏幕录制、摄像头、麦克风权限（会弹出系统授权框）。
func cmdPermit(_ args: Args) {
    let what = args.str("what") ?? "all"
    if what == "all" || what == "screen" {
        if !CGPreflightScreenCaptureAccess() { _ = CGRequestScreenCaptureAccess() }
    }
    let sem = DispatchSemaphore(value: 0)
    func ask(_ t: AVMediaType) {
        if AVCaptureDevice.authorizationStatus(for: t) == .notDetermined {
            AVCaptureDevice.requestAccess(for: t) { _ in sem.signal() }
            sem.wait()
        }
    }
    if what == "all" || what == "camera" { ask(.video) }
    if what == "all" || what == "microphone" { ask(.audio) }
    emit(["event": "permit",
          "screen": CGPreflightScreenCaptureAccess(),
          "camera": AVCaptureDevice.authorizationStatus(for: .video) == .authorized,
          "microphone": AVCaptureDevice.authorizationStatus(for: .audio) == .authorized])
}
