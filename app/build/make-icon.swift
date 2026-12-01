// 生成影分身 v2.2 应用图标（1024×1024 PNG）：暖炭黑磨砂圆角方块 + 珊瑚橘红发光录制核心 + 精致星芒，与界面视觉 1:1 统一。
// 用法：swift make-icon.swift icon.png
import AppKit

let out = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "icon.png"
let S: CGFloat = 1024
let cs = CGColorSpace(name: CGColorSpace.sRGB)!
let ctx = CGContext(data: nil, width: Int(S), height: Int(S), bitsPerComponent: 8, bytesPerRow: 0,
                    space: cs, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!

func c(_ hex: UInt32, _ a: CGFloat = 1) -> CGColor {
    CGColor(srgbRed: CGFloat((hex >> 16) & 0xff) / 255, green: CGFloat((hex >> 8) & 0xff) / 255, blue: CGFloat(hex & 0xff) / 255, alpha: a)
}

let inset: CGFloat = 100
let box = CGRect(x: inset, y: inset, width: S - 2 * inset, height: S - 2 * inset)
let radius: CGFloat = 188
let shape = CGPath(roundedRect: box, cornerWidth: radius, cornerHeight: radius, transform: nil)

// 外投影
ctx.saveGState()
ctx.setShadow(offset: CGSize(width: 0, height: -12), blur: 32, color: c(0x000000, 0.45))
ctx.addPath(shape); ctx.setFillColor(c(0x16161a)); ctx.fillPath()
ctx.restoreGState()

// 暖炭黑磨砂渐变底 + 顶部玻璃微光 + 珊瑚橘红柔光晕
ctx.saveGState()
ctx.addPath(shape); ctx.clip()
let bg = CGGradient(colorsSpace: cs, colors: [c(0x28282f), c(0x17171c), c(0x101014)] as CFArray, locations: [0, 0.52, 1])!
ctx.drawLinearGradient(bg, start: CGPoint(x: S / 2, y: box.maxY), end: CGPoint(x: S / 2, y: box.minY), options: [])

let glow = CGGradient(colorsSpace: cs, colors: [c(0xff6a3d, 0.34), c(0xff6a3d, 0.08), c(0xff6a3d, 0)] as CFArray, locations: [0, 0.48, 1])!
ctx.drawRadialGradient(glow, startCenter: CGPoint(x: S / 2, y: S / 2), startRadius: 40,
                       endCenter: CGPoint(x: S / 2, y: S / 2), endRadius: 370, options: [])

let hl = CGGradient(colorsSpace: cs, colors: [c(0xffffff, 0.14), c(0xffffff, 0)] as CFArray, locations: [0, 1])!
ctx.drawLinearGradient(hl, start: CGPoint(x: S / 2, y: box.maxY), end: CGPoint(x: S / 2, y: box.maxY - 260), options: [])
ctx.restoreGState()

// 精致内描边
ctx.saveGState()
ctx.addPath(shape)
ctx.setStrokeColor(c(0xffffff, 0.12))
ctx.setLineWidth(4)
ctx.strokePath()
ctx.restoreGState()

// 外环（柔和玻璃镜头圈）
let center = CGPoint(x: S / 2, y: S / 2)
ctx.saveGState()
ctx.setStrokeColor(c(0xff6a3d, 0.32))
ctx.setLineWidth(22)
ctx.addArc(center: center, radius: 245, startAngle: 0, endAngle: .pi * 2, clockwise: false)
ctx.strokePath()
ctx.restoreGState()

// 主珊瑚橘红核心圆
let coreR: CGFloat = 186
let corePath = CGPath(ellipseIn: CGRect(x: center.x - coreR, y: center.y - coreR, width: coreR * 2, height: coreR * 2), transform: nil)
ctx.saveGState()
ctx.setShadow(offset: CGSize(width: 0, height: -8), blur: 36, color: c(0xff5226, 0.55))
ctx.addPath(corePath); ctx.setFillColor(c(0xff6a3d)); ctx.fillPath()
ctx.restoreGState()

ctx.saveGState()
ctx.addPath(corePath); ctx.clip()
let cg = CGGradient(colorsSpace: cs, colors: [c(0xff925c), c(0xff6a3d), c(0xe84a22)] as CFArray, locations: [0, 0.5, 1])!
ctx.drawLinearGradient(cg, start: CGPoint(x: center.x - 100, y: center.y + coreR), end: CGPoint(x: center.x + 100, y: center.y - coreR), options: [])
ctx.restoreGState()

// 内部灵动白色四角星（代表 IP 影分身）
func star(center: CGPoint, r: CGFloat, waist: CGFloat) -> CGPath {
    let p = CGMutablePath()
    let pts: [CGPoint] = [
        CGPoint(x: 0, y: r), CGPoint(x: waist, y: waist), CGPoint(x: r, y: 0), CGPoint(x: waist, y: -waist),
        CGPoint(x: 0, y: -r), CGPoint(x: -waist, y: -waist), CGPoint(x: -r, y: 0), CGPoint(x: -waist, y: waist),
    ]
    p.move(to: CGPoint(x: center.x + pts[0].x, y: center.y + pts[0].y))
    for i in stride(from: 0, to: 8, by: 2) {
        let ctrl = pts[i + 1], end = pts[(i + 2) % 8]
        p.addQuadCurve(to: CGPoint(x: center.x + end.x, y: center.y + end.y),
                       control: CGPoint(x: center.x + ctrl.x * 0.36, y: center.y + ctrl.y * 0.36))
    }
    p.closeSubpath()
    return p
}
ctx.saveGState()
ctx.setShadow(offset: CGSize(width: 0, height: -4), blur: 14, color: c(0x8c1e05, 0.35))
ctx.setFillColor(c(0xffffff, 0.96))
ctx.addPath(star(center: CGPoint(x: center.x - 10, y: center.y + 8), r: 108, waist: 30)); ctx.fillPath()
ctx.addPath(star(center: CGPoint(x: center.x + 84, y: center.y - 78), r: 36, waist: 10)); ctx.fillPath()
ctx.restoreGState()

let img = ctx.makeImage()!
let rep = NSBitmapImageRep(cgImage: img)
try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: out))
print("wrote \(out)")
