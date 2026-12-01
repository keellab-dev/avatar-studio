# Third-Party Notices & Model Licenses

Avatar Studio's own source code in this repository is licensed under the **MIT License** (see [`LICENSE`](./LICENSE)).

This project integrates, bundles, or downloads on demand several third-party libraries, runtimes, and machine learning models that remain governed by their respective licenses. Please review them before commercial redistribution.

---

## 1. Bundled 3D VRM Sample Models (`app/renderer/models/`)

| File | Model Title | Author | License / Permissions |
| :--- | :--- | :--- | :--- |
| `default.vrm` | `VRM1_Constraint_Twist_Sample` | pixiv Inc. | [VRM 1.0 License](https://vrm.dev/licenses/1.0/) — commercial use, modification, and redistribution permitted |
| `vrm-girl.vrm` | `AvatarSample_A` | VRoid (pixiv Inc.) | VRoid Official Sample Avatar (CC0 1.0 / commercial use allowed for everyone) |
| `vrm-boy.vrm` | `AvatarSample_B` | VRoid (pixiv Inc.) | VRoid Official Sample Avatar (CC0 1.0 / commercial use allowed for everyone) |
| `vrm-cool.vrm` | `AvatarSample_C` | VRoid (pixiv Inc.) | VRoid Official Sample Avatar (CC0 1.0 / commercial use allowed for everyone) |

---

## 2. Build-Time Downloaded Assets (`app/build/vendor.js` — Not Committed to Git)

When running `npm run vendor` / `npm start` / `npm run dist`, the build script fetches the following runtime dependencies locally into `app/renderer/vendor/`:

- **MediaPipe Tasks Vision & Landmarker Models** (`face_landmarker`, `pose_landmarker_full`, `hand_landmarker`) — Google LLC, licensed under the **Apache License 2.0**.
- **Live2D Cubism Core (`live2dcubismcore.min.js`)** — Live2D Inc., governed by the **Live2D Proprietary Software License Agreement** (<https://www.live2d.com/eula/live2d-proprietary-software-license-agreement_en.html>). **Live2D Cubism Core is NOT licensed under MIT**; if you distribute commercial builds including Live2D Cubism Core, you must comply with Live2D's license terms directly.

---

## 3. Optional User-Downloaded Local Face-Swap Models (Not Committed to Git)

The optional local face-swap module (`engine/faceswap/`) does **not** ship any weights in this repository. If a user explicitly triggers the in-app installer or `engine/faceswap/setup.sh`, it downloads models from third-party HuggingFace mirrors into `~/.avatar-studio/models/`:

- **InsightFace (`buffalo_l`, `inswapper_128.onnx`)** — Governed by the InsightFace license (**non-commercial research purposes only**).
- **GFPGAN (`GFPGANv1.4.onnx`)** — Governed by the Apache-2.0 / BSD-style upstream license terms.
- **Face Occluder (`occluder.onnx`)** — Governed by its respective upstream model license.

Users are solely responsible for complying with the licenses of any optional third-party models they choose to download and run locally.

---

## 4. Open-Source JavaScript / Swift Dependencies

- `three`, `@pixiv/three-vrm`, `kalidokit`, `pixi.js`, `pixi-live2d-display`, `electron`, `esbuild` — MIT / respective OSS licenses (see `app/package.json` and `app/package-lock.json`).
- Apple system frameworks (`ScreenCaptureKit`, `AVFoundation`, `CoreImage`, `CoreText`, `Speech`, `AppKit`) — Provided by macOS.
