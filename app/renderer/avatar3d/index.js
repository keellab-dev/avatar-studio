// 本机 3D 形象（VRM）：用 MediaPipe 识别摄像头画面里的表情、身体和手，驱动 VRM 模型并渲染。
// 打包成 renderer/vendor/avatar3d.js（全局 Avatar3D），由 build/vendor.js 生成，不要直接改打包产物。
//
// 坐标约定：输出画面和摄像头原始画面（不镜像）一致——人举右手，形象也举右手，在画面里出现在同一侧。
// 内部所有目标旋转先按“形象面朝 +Z、相机在 +Z 看向 -Z”（VRM1 的朝向）算，VRM0 模型最后再换算。
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm';
import { FilesetResolver, FaceLandmarker, PoseLandmarker, HandLandmarker } from '@mediapipe/tasks-vision';
export { FilesetResolver, FaceLandmarker };
import { Pose, Hand } from 'kalidokit';

const FOV = 30;

/**
 * 创建形象渲染器。
 * opts.canvas      输出画布
 * opts.vrm         模型：URL 或 ArrayBuffer
 * opts.base        vendor 目录（含 mediapipe/），默认 'vendor/'
 * opts.width/height 输出尺寸（默认 1280×720）
 * opts.background  '#rrggbb' 或图片 URL
 * opts.hands       是否识别手指（默认 true）
 */
export async function create(opts) {
  const base = (opts.base || 'vendor/').replace(/\/?$/, '/');
  const W = opts.width || 1280, H = opts.height || 720;

  // ------------------------------------------------------------ 识别
  const fileset = await FilesetResolver.forVisionTasks(base + 'mediapipe');
  const mk = async (Cls, file, extra) => {
    const o = (delegate) => ({ baseOptions: { modelAssetPath: base + 'mediapipe/' + file, delegate }, runningMode: 'VIDEO', ...extra });
    try { return await Cls.createFromOptions(fileset, o('GPU')); } catch { return Cls.createFromOptions(fileset, o('CPU')); }
  };
  const [face, pose, hands] = await Promise.all([
    mk(FaceLandmarker, 'face_landmarker.task', { numFaces: 1, outputFaceBlendshapes: true, outputFacialTransformationMatrixes: true }),
    mk(PoseLandmarker, 'pose_landmarker_full.task', { numPoses: 1 }),
    opts.hands === false ? null : mk(HandLandmarker, 'hand_landmarker.task', { numHands: 2 }),
  ]);

  // ------------------------------------------------------------ 渲染
  const renderer = new THREE.WebGLRenderer({ canvas: opts.canvas, antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(1);
  renderer.setSize(W, H, false);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(FOV, W / H, 0.1, 20);
  const key = new THREE.DirectionalLight(0xffffff, Math.PI * 0.9);
  key.position.set(0.6, 1.2, 1.5);
  scene.add(key, new THREE.AmbientLight(0xffffff, Math.PI * 0.45));
  await setBackground(opts.background);

  const loader = new GLTFLoader();
  loader.register((p) => new VRMLoaderPlugin(p));
  const gltf = typeof opts.vrm === 'string' ? await loader.loadAsync(opts.vrm) : await loader.parseAsync(opts.vrm, '');
  const vrm = gltf.userData.vrm;
  if (!vrm) throw new Error('不是 VRM 模型');
  VRMUtils.removeUnnecessaryVertices(gltf.scene);
  VRMUtils.combineSkeletons?.(gltf.scene);
  const isVRM0 = vrm.meta?.metaVersion === '0';
  VRMUtils.rotateVRM0(vrm);   // VRM0 面朝 -Z，转过来面朝相机
  vrm.scene.traverse((o) => { o.frustumCulled = false; });
  scene.add(vrm.scene);
  if (vrm.lookAt) vrm.lookAt.autoUpdate = false;

  const bone = (n) => vrm.humanoid.getNormalizedBoneNode(n);
  // 取景：和一般摄像头一样拍到胸口，头顶留一点空
  vrm.update(0);
  const headY = bone('head').getWorldPosition(new THREE.Vector3()).y;
  const hipsY = bone('hips').getWorldPosition(new THREE.Vector3()).y;
  const span = (headY - hipsY) * 1.3;                  // 画面高度对应的身体高度
  const dist = span / 2 / Math.tan(THREE.MathUtils.degToRad(FOV / 2));
  const lookY = headY - span * 0.12;
  camera.position.set(0, lookY, dist);
  camera.lookAt(0, lookY, 0);
  const halfW = Math.tan(THREE.MathUtils.degToRad(FOV / 2)) * dist * (W / H);
  const hips0 = bone('hips').position.clone();

  // ------------------------------------------------------------ 驱动
  const tmpE = new THREE.Euler(), tmpQ = new THREE.Quaternion();
  // 目标旋转（形象面朝 +Z 的坐标系，欧拉角 XYZ）→ 归一化骨骼，带平滑
  function rot(name, e, amount = 0.35) {
    const b = bone(name);
    if (!b || !e) return;
    let { x, y, z } = e;
    if (isVRM0) { x = -x; z = -z; }    // 绕 Y 转 180° 的坐标换算
    tmpE.set(x, y, z, e.order || 'XYZ');
    tmpQ.setFromEuler(tmpE);
    b.quaternion.slerp(tmpQ, amount);
  }
  function rotQ(name, q, amount) {
    const b = bone(name);
    if (!b) return;
    if (isVRM0) tmpQ.set(-q.x, q.y, -q.z, q.w); else tmpQ.copy(q);
    b.quaternion.slerp(tmpQ, amount);
  }
  // Kalidokit 的结果是“照镜子”的姿态（它的 Right 用的是人的左臂）。镜像回来：左右互换，绕 Y、Z 的分量取反；
  // 它按 VRM0（面朝 -Z）算，再换到面朝 +Z：绕 X、Z 取反。合起来 (x, y, z) → (-x, -y, z)
  const kd = (e, k = 1) => e && { x: -e.x * k, y: -e.y * k, z: e.z * k, order: e.rotationOrder };
  const vrmName = (kName) => {
    // Kalidokit 名字（镜像的）→ 实际骨骼名（VRM1 拇指：Proximal→Metacarpal，Intermediate→Proximal）
    let n = kName.startsWith('Right') ? 'left' + kName.slice(5) : 'right' + kName.slice(4);
    n = n.replace(/Thumb(Proximal|Intermediate)/, (_m, p) => 'Thumb' + (p === 'Proximal' ? 'Metacarpal' : 'Proximal'));
    return n;
  };

  const REST = { leftUpperArm: { x: 0, y: 0, z: -1.2 }, rightUpperArm: { x: 0, y: 0, z: 1.2 }, leftLowerArm: { x: 0, y: 0, z: 0 }, rightLowerArm: { x: 0, y: 0, z: 0 } };
  const expr = {};   // 表情平滑
  const setExpr = (n, v, a = 0.5) => {
    const m = vrm.expressionManager;
    if (!m || m.getExpression(n) == null) return;
    expr[n] = (expr[n] ?? 0) + (Math.max(0, Math.min(1, v)) - (expr[n] ?? 0)) * a;
    m.setValue(n, expr[n]);
  };

  /** 身体（上身、手臂、左右位置）。k：平滑系数倍数（1 = 正常，调试时用大值一步到位） */
  function body(lm2, lm3, k) {
    const a = (x) => Math.min(1, x * k);
    const rig = Pose.solve(lm3, lm2, { runtime: 'mediapipe', enableLegs: false });
    if (rig) {
      // 上身：只用肩膀算的脊柱倾斜，坐着时胯不在画面里，胯部旋转不可靠
      if (rig?.Spine) {
        rot('spine', kd(rig.Spine, 0.35), a(0.3));
        rot('chest', kd(rig.Spine, 0.25), a(0.3));
      }
      const vis = (i) => (lm2[i].visibility ?? 1) > 0.5 && lm2[i].y < 0.98;
      for (const side of ['Right', 'Left']) {
        // Kalidokit 的 Right = 人的左臂 = 关键点 11/13/15
        const [sh, el, wr] = side === 'Right' ? [11, 13, 15] : [12, 14, 16];
        const up = vrmName(side + 'UpperArm'), lo = vrmName(side + 'LowerArm');
        if (vis(sh) && vis(el)) {
          rot(up, kd(rig[side + 'UpperArm']), a(0.35));
          rot(lo, vis(wr) ? kd(rig[side + 'LowerArm']) : REST[lo], a(0.35));
        } else {
          rot(up, REST[up], a(0.15));
          rot(lo, REST[lo], a(0.15));
        }
      }
      // 在画面里左右移动：肩膀中点
      const mx = (lm2[11].x + lm2[12].x) / 2;
      const hips = bone('hips');
      const tx = hips0.x + (mx - 0.5) * 2 * halfW * 0.8;
      hips.position.x += (tx - hips.position.x) * a(0.3);
    }
    return rig;
  }

  let lastTs = -1, faceBox = null, faceSum = null, last = null;
  let lastFrame = performance.now();

  /** 处理一帧摄像头画面并渲染。image：ImageBitmap / 视频 / 画布；ts：毫秒，必须递增。返回是否看到人 */
  function update(image, ts) {
    if (ts <= lastTs) ts = lastTs + 1;
    lastTs = ts;
    const fr = face.detectForVideo(image, ts);
    const pr = pose.detectForVideo(image, ts);
    const hr = hands ? hands.detectForVideo(image, ts) : null;
    last = { fr, pr, hr };
    const seen = !!(fr.faceLandmarks?.length || pr.landmarks?.length);

    // 头：用人脸变换矩阵（MediaPipe 的人脸坐标和这里的相机坐标一致：面朝 +Z）
    const fm = fr.facialTransformationMatrixes?.[0];
    if (fm) {
      const m = new THREE.Matrix4().fromArray(fm.data);
      const q = new THREE.Quaternion().setFromRotationMatrix(m);
      const half = new THREE.Quaternion().slerp(q, 0.5);
      rotQ('neck', half, 0.5);
      rotQ('head', half, 0.5);
    }
    // 表情
    const bs = fr.faceBlendshapes?.[0]?.categories;
    if (bs) {
      const s = Object.fromEntries(bs.map((c) => [c.categoryName, c.score]));
      setExpr('blinkLeft', (s.eyeBlinkLeft - 0.1) * 1.6, 0.7);
      setExpr('blinkRight', (s.eyeBlinkRight - 0.1) * 1.6, 0.7);
      setExpr('aa', s.jawOpen * 1.6);
      setExpr('oh', s.mouthFunnel * 1.4);
      setExpr('ou', s.mouthPucker * 1.2);
      setExpr('ee', ((s.mouthStretchLeft + s.mouthStretchRight) / 2) * 2);
      setExpr('happy', ((s.mouthSmileLeft + s.mouthSmileRight) / 2 - 0.15) * 1.3, 0.3);
      if (vrm.lookAt) {
        // 视线：人往自己右边看 → 形象也往它的右边看（画面左边），偏航角取负
        const yaw = ((s.eyeLookOutLeft - s.eyeLookInLeft) + (s.eyeLookInRight - s.eyeLookOutRight)) / 2;
        const pitch = ((s.eyeLookUpLeft + s.eyeLookUpRight) - (s.eyeLookDownLeft + s.eyeLookDownRight)) / 2;
        vrm.lookAt.yaw += (-yaw * 25 - vrm.lookAt.yaw) * 0.5;
        vrm.lookAt.pitch += (pitch * 20 - vrm.lookAt.pitch) * 0.5;
      }
    }

    // 身体
    const lm2 = pr.landmarks?.[0], lm3 = pr.worldLandmarks?.[0];
    const rig = lm2 && lm3 ? body(lm2, lm3, 1) : null;

    // 手：按离哪只手腕近来分左右（MediaPipe 的左右手标签假定画面是镜像的，不可靠）
    if (hr?.landmarks?.length && lm2 && rig) {
      for (const h of hr.landmarks) {
        const d = (i) => Math.hypot(h[0].x - lm2[i].x, h[0].y - lm2[i].y);
        const personLeft = d(15) < d(16);
        const kside = personLeft ? 'Right' : 'Left';     // Kalidokit 镜像命名
        const hs = Hand.solve(h, kside);
        if (!hs) continue;
        const wrist = hs[kside + 'Wrist'];
        rot(vrmName(kside + 'Hand'), kd({ x: wrist.x, y: wrist.y, z: rig[kside + 'Hand']?.z ?? 0 }), 0.35);
        for (const [k, v] of Object.entries(hs)) {
          if (k.endsWith('Wrist')) continue;
          rot(vrmName(k), kd(v), 0.35);
        }
      }
    }

    render();
    trackFace();
    return seen;
  }

  function render() {
    const now = performance.now();
    vrm.update(Math.min((now - lastFrame) / 1000, 0.1));
    lastFrame = now;
    renderer.render(scene, camera);
  }

  // 脸在输出画面里的位置（归一化，近似系统人脸检测框：眉毛到下巴），给气泡按人脸取景用
  const hv = new THREE.Vector3(), tv = new THREE.Vector3();
  function trackFace() {
    const d = headY - hipsY;
    bone('head').getWorldPosition(hv);
    hv.y += d * 0.16;
    tv.copy(hv); tv.y += d * 0.18;
    hv.project(camera); tv.project(camera);
    faceBox = { cx: (hv.x + 1) / 2, cy: (1 - hv.y) / 2, h: Math.abs(tv.y - hv.y) };
    if (!faceSum) faceSum = { cx: 0, cy: 0, h: 0, n: 0 };
    faceSum.cx += faceBox.cx; faceSum.cy += faceBox.cy; faceSum.h += faceBox.h; faceSum.n++;
  }

  async function setBackground(bg) {
    if (bg && !/^#[0-9a-f]{3,8}$/i.test(bg)) {
      try {
        const tex = await new THREE.TextureLoader().loadAsync(bg);
        tex.colorSpace = THREE.SRGBColorSpace;
        scene.background = tex;
        return;
      } catch { /* 图片读不到：用纯色 */ }
    }
    scene.background = new THREE.Color(bg || '#dfe6f0');
  }

  // 没人时也渲染一帧（初始姿势）
  for (const n of ['leftUpperArm', 'rightUpperArm']) rot(n, REST[n], 1);
  render();

  return {
    update,
    render,
    setBackground,
    canvas: opts.canvas,
    width: W, height: H,
    /** 当前帧头的位置 */
    face: () => faceBox,
    /** 到目前为止头的平均位置 */
    faceAvg: () => faceSum && { cx: faceSum.cx / faceSum.n, cy: faceSum.cy / faceSum.n, h: faceSum.h / faceSum.n },
    /** 调试用：最近一帧的识别结果和模型 */
    debug: () => ({ ...last, vrm, bone, body, render }),
    dispose() {
      face.close(); pose.close(); hands?.close();
      VRMUtils.deepDispose(vrm.scene);
      renderer.dispose();
    },
  };
}
