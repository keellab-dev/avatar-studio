<div align="center">

<img src="./app/build/icon.png" width="108" alt="影分身 Avatar Studio 图标" />

# 影分身 Avatar Studio

**开源、100% 本地离线的 macOS 录屏剪辑与 IP 形象工作站**

*内置 3D VRM / Live2D / CoreML 虚拟分身、隐形提词器、自动运镜、Apple 原生离线语音文字剪辑与 AI 剪辑 CLI。*

*按一下录制，得到一条 Studio 级质感成片，用虚拟形象替你出镜——零云端上传、零远端 GPU、零月费订阅。*

[![macOS Apple Silicon](https://img.shields.io/badge/macOS-Apple%20Silicon-000000?logo=apple&logoColor=white)](#构建与运行)
[![Swift 6](https://img.shields.io/badge/Engine-Swift%206%20%2B%20CoreImage-F05138?logo=swift&logoColor=white)](#项目架构)
[![100% Local](https://img.shields.io/badge/Privacy-100%25%20本地离线-10B981)](#核心特性)
[![License: MIT](https://img.shields.io/badge/License-MIT-2563EB.svg)](./LICENSE)

[English](./README.md) | **简体中文**

</div>

https://github.com/user-attachments/assets/ab24b49c-077f-4603-8337-5d625a8c9a7d

<details>
<summary>📸 展开查看编辑器高清全屏截图</summary>
<br />
<img src="./assets/hero-preview.png" alt="影分身 Avatar Studio — 自动运镜、隐形提词器与本机实时虚拟形象" width="100%" />
</details>

---

## 核心特性

### 1. 分轨原生录制（`ScreenCaptureKit` + `AVFoundation`）
- **多轨同步录制**：屏幕（最高 60fps）、摄像头、麦克风、系统声音分轨写入独立文件，60Hz 采样鼠标轨迹，所有轨道共用同一宿主时钟；支持录制中**暂停 / 继续**、底部居中悬浮控制条与 macOS 菜单栏托盘快捷控制。
- **全屏 / 窗口 / 区域模式**：支持 2×2 毛玻璃窗口选取弹窗、自定义框选区域，以及「包含菜单栏」实时裁切预览。
- **隐形提词器浮窗**：支持双击原地改稿、拖入 `.md`/`.txt` 文稿、全局快捷键 `⌃1` / `⌃2` / `⌃3` 翻页与调速，窗口开启内容保护，不会被录进画面。
- **录制前模型预热**：启用实时 IP 形象时，等待模型加载并渲染出首帧后再启动 3-2-1 倒计时，绝不漏录开头。

### 2. 三大 100% 本机 IP 形象引擎（均支持实时预览 + 编辑器离线重渲染）

| 引擎 | 技术方案 | 特点 |
| :--- | :--- | :--- |
| **3D 全身 (VRM)** | Three.js + `@pixiv/three-vrm` + MediaPipe 全身/手部/面部追踪 | 内置 **4 套开源可商用 3D VRM 示例模型**（少女 / 少年 / 酷飒 / 科技），支持导入任意自定义 `.vrm` |
| **Live2D** | PixiJS + MediaPipe 52 项表情混合变形 | 内置 3 套 60fps 2D 形象（星野 / 赛博 / 暖阳）+ **Live2D Cubism 4 模型导入**（`.model3.json`），极速低占用 |
| **本机换脸（可选）** | Apple Silicon CoreML `MLProgram` GPU 加速（`inswapper_128` + `occluder.onnx` ~2.3ms 防手部穿帮 + `GFPGANv1.4` 1080p 超清增强） | 支持实时气泡换脸与「防穿帮」开关；内置 **App 一键安装换脸组件**（按需下载独立 Python 3.11 + 模型，支持 `hf-mirror.com` 镜像回退，模型权重不随仓库分发） |

### 3. 专业级非破坏编辑器
- **画布美化**：20 套内置高清工作室壁纸 + 自定义壁纸、一键开关美化、多画幅比例（原始 / 16:9 / 9:16 / 1:1 / 4:3）、留白 / 圆角 / 阴影、**8 手柄画面裁剪弹窗**（带时间轴预览与运镜越界提示）。
- **人像与分段布局**：圆形 / 圆角方形 / 原比例气泡、四角吸附 + 自由拖拽、自然美颜、按人脸取景、**250ms 淡化分段布局切换**（`屏幕 + 我` / `仅屏幕` / `全屏出镜`）。
- **光标与自动运镜**：按点击自动生成推近镜头（克制/适中/积极三档、运镜速度、运动模糊、固定/跟随焦点），时间轴双击空白处快速新增运镜/打码，画布滚轮缩放与双指捏合时间轴缩放。
- **本机语音文字稿与烧录字幕**：
  - 调用 macOS 26+ 原生 `SpeechAnalyzer` / `SpeechTranscriber`（旧系统自动回退 `SFSpeechRecognizer`），**100% 离线转录**并输出逐字时间戳；
  - 支持**删停顿（可调保留气口）+ 删口头禅**、**双击单字原地改字**、**拖选多字悬浮气泡原地改字/删除/恢复**、查找替换纠错；
  - 支持 CoreText **烧录字幕**实时预览及导出 `.srt` / `.vtt`。
- **变速 / 打码 / 音频**：区间变速与一键加速空闲片段、实色/马赛克/模糊打码（矩形/椭圆，随运镜跟随）、分段音量静音、本机频谱降噪。
- **硬件加速导出**：支持 H.264 / HEVC / ProRes / GIF、B 站 / 小红书 / 微信预设、剩余时间 ETA，以及**分轨导出**（`-屏幕.mp4`、`-摄像头.mp4`）。

### 4. AI 剪辑 CLI（让 Claude Code / Cursor / Codex / Antigravity 帮你剪片）
编辑器右上角点击「**AI 剪辑 → 复制提示词**」，贴给任意支持终端的 AI 助手即可自动完成粗剪、删停顿、加运镜、加隐私打码、修复字幕错别字、单帧抽查构图并导出。编辑器通过 `fs.watch` 实时监听 `project.json` 与 `transcript.json`，外部修改秒级热重载进画面，且支持 `⌘Z` 撤回。

```bash
cli() { node "/Applications/影分身.app/Contents/Resources/app.asar.unpacked/cli.js" "$@"; }

cli list                                             # 列出所有录制
cli describe <id>                                    # 查看当前工程状态
cli idle <id>                                        # 分析静音与无操作片段
cli cut <id> --range 3200,5000                       # 剪掉区间（毫秒）
cli speed <id> --range 8000,12000 --rate 2           # 区间变速
cli zoom-add <id> --range 4000,6500 --level 1.6      # 新增运镜
cli layout <id> --range 0,3000 --mode cam            # 切换分段布局（both|screen|cam）
cli audio <id> --range 5000,8000 --sys 0             # 区间静音系统音
cli crop <id> --at 0,0.05,1,0.95                     # 裁剪画面
cli mask-add <id> --at 0.1,0.8,0.25,0.06 --style solid  # 添加隐私打码
cli transcribe <id> --lang zh-CN                     # 本机生成文字稿
cli transcript <id>                                  # 读取文字稿
cli transcript-replace <id> --from 错词 --to 正词     # 批量修复字幕错别字
cli frame <id> --ms 5000 --out /tmp/preview.jpg      # 渲染单帧自检构图
cli export <id> --preset bilibili                    # 按预设导出成片
```

---

## 项目架构

```text
avatar-studio/
├── engine/                       原生 Swift 6 引擎与可选本机换脸模块
│   ├── Sources/avatar-engine/    Swift 6 命令行引擎（avatar-engine）
│   │   ├── Recorder.swift        ScreenCaptureKit 录屏+系统音，AVFoundation 摄像头+麦克风，暂停/继续与 60Hz 鼠标采样
│   │   ├── Export.swift          AVMutableComposition + Core Image 合成器（运镜、打码、布局淡化、CoreText 烧录字幕、分轨、单帧渲染）
│   │   ├── LiveTrack.swift       实时形象帧按摄像头时间戳对齐封装为 avatar.mp4
│   │   ├── Transcribe.swift      macOS 26+ SpeechAnalyzer / SpeechTranscriber 离线转录
│   │   ├── Denoise.swift         本机频谱降噪
│   │   ├── Media.swift           缩略图、声波、人脸取景检测、时间戳重对齐
│   │   └── Devices.swift         显示器 / 窗口 / 摄像头 / 麦克风枚举与权限查询
│   └── faceswap/                 可选 CoreML 本机换脸模块（模型按需下载）
│       ├── live.py               录制时实时换脸常驻进程（stdin/stdout 二进制流）
│       ├── swap.py               编辑器 1080p 离线换脸 + GFPGANv1.4 超清增强
│       ├── occluder.py           高速人脸遮挡分割器（occluder.onnx，CoreML ~2.3ms）
│       └── setup.sh              命令行环境配置脚本（App 内也提供一键图形化安装）
└── app/                          Electron 桌面应用
    ├── main.js                   窗口管理、录制流程、热重载、托盘与全局快捷键 ⌥⌘R
    ├── preload.js                受控 IPC 桥接
    ├── cli.js                    独立无头 AI 剪辑 CLI（通过 asarUnpack 暴露给外部 node）
    ├── lib/                      engine、library、faceswap（含一键安装器）、transcript
    ├── build/                    sign.sh（自动代码签名）、vendor.js、make-icon.swift
    └── renderer/                 首页、控制条、气泡、提词器、编辑器、Live2D/Cubism、3D VRM、20 套壁纸与 4 套开源 VRM 示例模型
```

---

## 构建与运行

### 环境要求
- **macOS（Apple Silicon）**（macOS 14+，推荐 macOS 26+ 以启用原生 `SpeechAnalyzer` 离线转录）
- **Xcode 命令行工具（Swift 6）**
- **Node.js 20+**

### 开发启动
```bash
git clone https://github.com/keellab-dev/avatar-studio.git
cd avatar-studio/app
npm install
npm run engine      # 编译 Swift 6 原生引擎 avatar-engine
npm start           # 打包前端依赖与 MediaPipe 资源并启动 Electron
```

### 打包 `.app`
```bash
cd avatar-studio/app
npm install
npm run dist        # 自动编译 Swift 引擎、打包 vendor、生成并签名 dist/mac-arm64/影分身.app
```

- **签名**：`app/build/sign.sh` 优先使用本机钥匙串中的 `Developer ID Application` / `Apple Development` / 本地自签名证书签署 `avatar-engine` 与 `影分身.app`（无证书时回退 ad-hoc），保证重新打包后 macOS 录屏与摄像头权限不失效。
- **录制文件存储**：默认保存在 `~/Movies/影分身/录制/<时间戳>/`，所有工程与素材 100% 留在本机硬盘。

### 常用快捷键
- **全局**：`⌥⌘R` 开始 / 结束录制 · `⌃1` / `⌃2` / `⌃3` 提词器翻页与暂停
- **编辑器**：`空格` 播放/暂停 · `S` 分割 · `⌫` 删除选区 · `⌘Z` / `⇧⌘Z` 撤销/重做 · `←` / `→` 前后微调（加 `Shift` 跳 5 秒）

---

## 合规与反滥用声明

影分身 Avatar Studio 仅用于**创作者隐私保护、不露脸教程录制、产品演示与合法个人内容创作**。

- 可选的本机换脸模块仅限用于将本人出镜画面替换为本人拥有合法权利或已获明确授权的虚拟/合规形象；
- **严禁**将本软件用于冒充他人、欺诈、未经授权的肖像替换或任何违反当地法律法规的用途；
- 可选第三方模型与运行时（`InsightFace`、`GFPGAN`、`Live2D Cubism Core`）由用户按需自行从上游下载，仍受其原始授权协议约束，详见 [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md)。

---

## 灵感来源与致谢

- 录屏剪辑与工作流体验受 **Screen Studio** 及 **[HuaStudio](https://apps.apple.com/us/app/huastudio-screen-recorder/id6791377155?mt=12)** 启发，在此基础上独立从零使用 Swift + Electron 构建，专注于补齐**100% 本机离线 IP 虚拟形象替换**、离线语音文字剪辑与 **AI 原生剪辑 CLI**。
- 感谢 [`@pixiv/three-vrm`](https://github.com/pixiv/three-vrm)、[VRoid 官方示例模型](https://vroid.com/)、[Google MediaPipe](https://developers.google.com/mediapipe)、[Three.js](https://threejs.org/) 等优秀开源项目。

---

## 关于 Keel Lab

持续分享本地优先 AI 工具与 Build in Public 实战：
- **X (Twitter)**：[@keellab_dev](https://x.com/keellab_dev)
- **Telegram**：[@keellab_dev](https://t.me/keellab_dev)

如果这个项目帮到了你，欢迎点个 ⭐ Star 支持一下！
