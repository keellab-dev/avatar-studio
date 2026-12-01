// swift-tools-version:5.10
// 影分身 Avatar Studio — 原生引擎：录制（ScreenCaptureKit + AVFoundation）、缩略图、声波、合成导出
import PackageDescription

let package = Package(
    name: "avatar-engine",
    platforms: [.macOS(.v14)],
    targets: [
        .executableTarget(
            name: "avatar-engine",
            path: "Sources/avatar-engine",
            linkerSettings: [
                .linkedFramework("ScreenCaptureKit"),
                .linkedFramework("AVFoundation"),
                .linkedFramework("CoreImage"),
                .linkedFramework("CoreMedia"),
                .linkedFramework("CoreText"),
                .linkedFramework("Speech"),
                .linkedFramework("AppKit"),
            ]
        )
    ]
)
