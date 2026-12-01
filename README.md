<div align="center">

<img src="./app/build/icon.png" width="108" alt="Avatar Studio Icon" />

# Avatar Studio (影分身)

**Open-source, 100% local macOS screen recorder & video editor with built-in 3D VRM / Live2D Avatars, Teleprompter, Auto-Zoom, Offline Speech Text Editing, and an AI-Native Editing CLI.**

*Hit record once. Get a polished, Studio-grade video — with an on-device avatar presenting for you, zero cloud uploads, and zero monthly fees.*

[![macOS Apple Silicon](https://img.shields.io/badge/macOS-Apple%20Silicon-000000?logo=apple&logoColor=white)](#build--run)
[![Swift 6](https://img.shields.io/badge/Engine-Swift%206%20%2B%20CoreImage-F05138?logo=swift&logoColor=white)](#architecture)
[![100% Local](https://img.shields.io/badge/Privacy-100%25%20Local%20Offline-10B981)](#features)
[![License: MIT](https://img.shields.io/badge/License-MIT-2563EB.svg)](./LICENSE)

**English** | [简体中文](./README_CN.md)

</div>

https://github.com/user-attachments/assets/ab24b49c-077f-4603-8337-5d625a8c9a7d

<details>
<summary>📸 View full-resolution Studio Editor screenshot</summary>
<br />
<img src="./assets/hero-preview.png" alt="Avatar Studio — Auto-Zoom, Invisible Teleprompter & On-Device Live Avatar" width="100%" />
</details>

---

## Why Avatar Studio?

If you record product demos, coding tutorials, or build-in-public videos on macOS, you usually face two annoying trade-offs:

1. Great macOS recorders give you smooth auto-zoom and clean backgrounds, **but force you to show your real face** (or hide the camera completely) and lock you into paid subscriptions.
2. External VTuber / avatar tools require juggling OBS, virtual cameras, external cloud transcription, and manual timeline cutting.

**Avatar Studio** unifies the entire workflow into a single native-engine macOS app that runs **100% locally on Apple Silicon** — no remote GPU server, no cloud speech API, no SaaS subscription.

---

## Features

### 1. Multi-Track Native Recording (`ScreenCaptureKit` + `AVFoundation`)
- **Independent synchronized tracks**: Screen (up to 60fps), Camera, Microphone, and System Audio are recorded into separate files locked to a single host clock, plus 60Hz mouse cursor/click telemetry (`events.jsonl`).
- **Pause / Resume & minimal launcher**: Floating bottom control bar, macOS menu bar tray, global shortcut `⌥⌘R`, full-screen / 2×2 glass window picker / custom region selection, and live "Include Menu Bar" crop preview.
- **Built-in Invisible Teleprompter**: Floating script overlay with double-click inline editing, drag-and-drop `.md`/`.txt` import, and global hotkeys (`⌃1` / `⌃2` / `⌃3`). Protected from screen capture so viewers never see it.
- **Pre-record avatar warm-up**: When live avatar mode is enabled, the 3-2-1 countdown starts only after the first avatar frame renders cleanly — never missing the intro.

### 2. Three 100% On-Device Avatar Engines (Live Preview + Offline Re-Render)

| Engine | Stack | Highlights |
| :--- | :--- | :--- |
| **3D Full-Body (VRM)** | Three.js + `@pixiv/three-vrm` + MediaPipe Holistic | 4 bundled open-license VRM presets + import any custom `.vrm`; tracks face expressions, head, torso, arms, and fingers locally on Apple Silicon |
| **Live2D** | PixiJS + MediaPipe 52 blendshapes | 3 built-in 60fps 2D avatars + custom **Live2D Cubism 4** (`.model3.json`) import; ultra-low CPU/GPU overhead |
| **Local Face-Swap (Optional)** | CoreML (`MLProgram`) + `inswapper_128` + `occluder.onnx` (~2.3ms anti-occlusion) + `GFPGANv1.4` | Optional privacy face replacement with in-app one-click local component installer; models are downloaded on demand and never committed to this repo |

### 3. Non-Destructive Studio Editor
- **Canvas & Framing**: 20 studio wallpapers + custom backgrounds, one-click beautify toggle, aspect ratios (`Original` / `16:9` / `9:16` / `1:1` / `4:3`), padding / rounded corners / shadow, and an **8-handle visual crop dialog** with timeline preview.
- **Camera Bubble & Animated Layouts**: Circle / squircle / native aspect bubbles, snap-to-corner or free drag, face-centered auto-framing, and **250ms cross-fade layout segments** (`Screen + Avatar` / `Screen Only` / `Full-Screen Avatar`).
- **Auto-Zoom & Smooth Cursor**: Automatic click-driven zoom keyframes (subtle / balanced / dynamic), motion blur, smooth cursor redraw, wheel-to-zoom on canvas, and pinch-to-zoom on the timeline.
- **Offline Speech Transcript & Burned-In Captions**:
  - Uses Apple's native **`SpeechAnalyzer` / `SpeechTranscriber`** (macOS 26+, automatic fallback to `SFSpeechRecognizer` on earlier macOS) for **100% offline word-level timestamps**;
  - One-click **Remove Silences** (with adjustable breath padding) & **Remove Filler Words**;
  - Double-click any word or drag-select phrases with a floating popover to **edit text inline, cut, or restore**;
  - Live preview burned-in captions (CoreText) + export `.srt` / `.vtt`.
- **Speed, Privacy Masks & Audio**: Range speed-up & auto-accelerate idle stretches, solid / mosaic / Gaussian blur masks (rectangle / ellipse, tracked through zoom), segment volume/mute, and on-device spectral microphone denoising.
- **Hardware-Accelerated Export**: H.264 / HEVC / ProRes / GIF, social presets, ETA progress, and **split-track export** (`-screen.mp4`, `-camera.mp4`).

### 4. AI-Native Editing CLI (Built for Claude Code, Cursor, Codex & Antigravity)
Click **AI Edit → Copy Prompt** inside the editor and paste it into any terminal-capable AI coding agent. Your agent can inspect the recording, remove dead air, add zooms, mask sensitive regions, fix typos in captions, render preview frames to verify framing, and export — while the open editor **hot-reloads every change live via `fs.watch`** with full `⌘Z` undo support.

```bash
cli() { node "/Applications/影分身.app/Contents/Resources/app.asar.unpacked/cli.js" "$@"; }

cli list                                                # List recordings
cli describe <id>                                       # Inspect project state
cli idle <id>                                           # Detect silent & idle ranges
cli cut <id> --range 3200,5000                          # Cut range (ms)
cli speed <id> --range 8000,12000 --rate 2              # Speed up segment
cli zoom-add <id> --range 4000,6500 --level 1.6         # Add auto-zoom keyframe
cli layout <id> --range 0,3000 --mode cam               # Switch layout (both|screen|cam)
cli audio <id> --range 5000,8000 --sys 0                # Mute system audio in range
cli crop <id> --at 0,0.05,1,0.95                        # Crop screen canvas
cli mask-add <id> --at 0.1,0.8,0.25,0.06 --style blur   # Add privacy blur mask
cli transcribe <id> --lang en-US                        # Run offline Apple Speech transcription
cli transcript <id>                                     # Read transcript JSON
cli transcript-replace <id> --from typo --to fixed      # Batch-fix subtitle typos
cli frame <id> --ms 5000 --out /tmp/preview.jpg         # Render single frame to inspect layout
cli export <id> --preset bilibili                       # Export final video
```

---

## Architecture

```text
avatar-studio/
├── engine/                       Native Swift 6 engine + optional CoreML faceswap
│   ├── Sources/avatar-engine/    CLI native binary (avatar-engine)
│   │   ├── Recorder.swift        ScreenCaptureKit + AVFoundation multi-track capture & 60Hz mouse log
│   │   ├── Export.swift          AVMutableComposition + Core Image compositor & CoreText captions
│   │   ├── LiveTrack.swift       Timestamp-aligned avatar track muxing
│   │   ├── Transcribe.swift      Offline macOS SpeechAnalyzer / SFSpeechRecognizer transcription
│   │   ├── Denoise.swift         On-device spectral noise reduction
│   │   ├── Media.swift           Thumbnails, waveforms, face framing & VFR retiming
│   │   └── Devices.swift         Display / window / camera / microphone enumeration & permissions
│   └── faceswap/                 Optional CoreML local face-swap pipeline (models downloaded on demand)
│       ├── live.py               Persistent stdin/stdout frame swapper for live recording
│       ├── swap.py               Offline 1080p swap + GFPGANv1.4 enhancement
│       ├── occluder.py           ~2.3ms CoreML anti-occlusion mask (occluder.onnx)
│       └── setup.sh              CLI installer script (also available via in-app 1-click UI)
└── app/                          Electron desktop UI
    ├── main.js                   Window lifecycle, recording orchestration, fs.watch hot-reload, tray
    ├── preload.js                Scoped IPC bridge
    ├── cli.js                    Standalone headless AI editing CLI (unpacked via asarUnpack)
    ├── lib/                      engine, library, faceswap installer, transcript helpers
    ├── build/                    sign.sh, vendor.js (esbuild + MediaPipe/Live2D fetcher), make-icon.swift
    └── renderer/                 Home launcher, control bar, avatar bubble, prompter, editor, 3D/Live2D
```

---

## Build & Run

### Prerequisites
- **macOS** on **Apple Silicon** (macOS 14+; macOS 26+ recommended for native `SpeechAnalyzer`)
- **Xcode Command Line Tools** (Swift 6)
- **Node.js 20+**

### Quick Start (Development)
```bash
git clone https://github.com/keellab-dev/avatar-studio.git
cd avatar-studio/app
npm install
npm run engine      # Build native Swift 6 avatar-engine
npm start           # Bundle renderer vendor assets & launch Electron app
```

### Build Distributable `.app`
```bash
cd avatar-studio/app
npm install
npm run dist        # Compiles Swift engine, bundles vendor assets, packages & signs dist/mac-arm64/影分身.app
```

> **Code Signing Note**: `app/build/sign.sh` automatically checks your Keychain for `Developer ID Application` / `Apple Development` / local self-signed certificates so macOS Screen Recording, Camera, and Microphone permissions persist across rebuilds (falling back to ad-hoc signing otherwise).

### Local Recordings Storage
All recordings and non-destructive project files live locally under `~/Movies/影分身/录制/<timestamp>/`:
- Raw tracks: `screen.mp4`, `camera.mp4`, `mic.m4a`, `system.m4a`, `events.jsonl`, `session.json`
- Edits & outputs: `project.json`, `avatar.mp4`, `transcript.json`, `mic.clean.m4a`, `exports/`

---

## Ethical Use & Compliance Notice

Avatar Studio is designed strictly for **creator privacy, faceless tutorials, product demos, and legitimate personal content creation**.

- The optional local face-swap module is intended solely for replacing your own face with a persona/likeness you own or have explicit legal authorization to use.
- **Do not** use this software for impersonation, fraud, non-consensual likeness manipulation, or any unlawful purpose.
- Optional third-party models (`InsightFace`, `GFPGAN`, `Live2D Cubism Core`) are downloaded directly by the user from upstream sources and remain subject to their respective licenses — see [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md).

---

## Inspiration & Acknowledgments

- Inspired by the macOS screen-recording craft and editing ergonomics of **Screen Studio** and **[HuaStudio](https://apps.apple.com/us/app/huastudio-screen-recorder/id6791377155?mt=12)** — built independently from scratch in Swift + Electron to bring **100% local avatar presentation**, offline speech text editing, and an **AI-native editing CLI** to open source.
- Powered by [`@pixiv/three-vrm`](https://github.com/pixiv/three-vrm), [VRoid Official Sample Avatars](https://vroid.com/), [Google MediaPipe](https://developers.google.com/mediapipe), [Three.js](https://threejs.org/), and Apple's `ScreenCaptureKit` / `CoreImage` / `SpeechAnalyzer`.

---

## Built by Keel Lab

Follow updates, local-first AI tools, and build-in-public progress:
- **X (Twitter)**: [@keellab_dev](https://x.com/keellab_dev)
- **Telegram**: [@keellab_dev](https://t.me/keellab_dev)

If Avatar Studio saves you time (or saves you from showing your face on camera), consider giving it a ⭐ on GitHub!
