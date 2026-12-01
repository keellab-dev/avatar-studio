import Foundation

// 影分身 Avatar Studio 原生引擎
// 用法：avatar-engine <list|permit|record|thumbs|wave|export|retime|denoise> [参数]
// 所有输出均为逐行 JSON。

let argv = Array(CommandLine.arguments.dropFirst())
guard let cmd = argv.first else {
    fail("用法：avatar-engine <list|permit|record|thumbs|wave|export|retime|denoise> [参数]")
}
let args = Args(Array(argv.dropFirst()))

switch cmd {
case "list": cmdList(args)
case "permit": cmdPermit(args)
case "record": cmdRecord(args)
case "thumbs": cmdThumbs(args)
case "wave": cmdWave(args)
case "export": cmdExport(args)
case "retime": cmdRetime(args)
case "denoise": cmdDenoise(args)
case "faces": cmdFaces(args)
case "livetrack": cmdLiveTrack(args)
case "transcribe": cmdTranscribe(args)
case "frame": cmdFrame(args)
case "version": emit(["version": "0.2.0"])
default: fail("未知命令：\(cmd)")
}
