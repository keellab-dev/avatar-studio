// 开发用：在普通浏览器里预览界面时，模拟 window.studio（Electron 里不会生效）
if (!window.studio) {
  const svgThumb = (label, hue) => 'data:image/svg+xml;utf8,' + encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue},40%,85%)"/><stop offset="1" stop-color="hsl(${hue + 40},45%,70%)"/></linearGradient></defs><rect width="640" height="400" fill="url(#g)"/><rect x="40" y="40" width="560" height="320" rx="10" fill="#fff" opacity=".92"/><rect x="40" y="40" width="140" height="320" fill="#f3f3f6"/><text x="320" y="210" font-size="26" text-anchor="middle" fill="#888" font-family="sans-serif">${label}</text></svg>`);
  const noop = () => () => {};
  window.studio = {
    __mock: true,
    state: async () => ({
      permissions: { screen: true, camera: 'granted', microphone: 'granted' },
      displays: [{ id: 1, width: 1512, height: 982, name: '内建显示器', main: true }],
      cameras: [{ id: 'cam1', name: 'MacBook Pro 相机' }],
      microphones: [{ id: 'mic1', name: 'MacBook Pro 麦克风' }],
      settings: { lastSetup: null },
    }),
    sources: async (kind) => kind === 'screen'
      ? [{ id: 'screen:1:0', name: '内建显示器', displayId: '1', nativeId: 1, thumb: svgThumb('内建显示器', 220) }]
      : ['飞书', 'Visual Studio Code', 'Safari 浏览器', 'Keynote 讲演', '访达', '终端'].map((n, i) => ({ id: `window:${100 + i}:0`, name: n, nativeId: 100 + i, thumb: svgThumb(n, 30 * i), icon: null })),
    permit: async () => true, relaunch: async () => {}, pickRegion: async () => [200, 150, 900, 560],
    startRecording: async () => { alert('（预览模式）开始录制'); }, pauseRecording: async () => {}, resumeRecording: async () => {}, stopRecording: async () => {}, cancelRecording: async () => {},
    settings: async () => ({ prompter: { on: true, speed: 40, size: 30,
      text: '大家好，今天给大家演示一下 影分身 Avatar Studio。\n\n首先我们选择屏幕和 3D 虚拟形象，按下录制快捷键。\n\n可以看到它自动完成运镜、离线语音转文字稿和一键删停顿。\n\n整个过程 100% 本地离线运行，非常顺手。' } }),
    library: async () => [
      { id: 'a', name: '录制 11月23日 下午3:18', duration: 57.2, thumb: null, avatar: true },
      { id: 'b', name: '录制 11月23日 下午3:14', duration: 49, thumb: null },
      { id: 'c', name: '录制 11月22日 晚上9:02', duration: 233, thumb: null },
    ],
    openEditor: async () => {}, showHome: async () => {}, remove: async () => {}, reveal: async () => {},
    // 编辑器：用 .fixture 里的测试录制
    load: async () => {
      const project = await (await fetch('/fixture/project.json')).json();
      project.dir = '/fixture';
      project.name = project.name || '测试录制';
      project.duration = 20;
      project.segments = [[0, 20]];
      project.offsets = { camera: 2, mic: 0 };
      project.avatar = project.avatar || { lipGain: 2, expGain: 1.3 };
      if (new URLSearchParams(location.search).get('avatar')) { project.tracks.avatar = 'avatar.mp4'; project.camera.useAvatar = true; project.avatar.generatedWith = { lipGain: 2, expGain: 1.3 }; }
      const wave = await (await fetch('/fixture/wave-mic.json')).json();
      // 模拟鼠标轨迹：在画面上绕圈移动，第 3、3.8、11 秒点击；坐标按 NSEvent（左下原点，点）给出
      const events = [];
      for (let t = 0; t <= 20; t += 1 / 60) {
        const x = 640 + 380 * Math.cos(t * 0.6) + 6 * Math.sin(t * 40), y = 360 + 200 * Math.sin(t * 0.9) + 6 * Math.cos(t * 37);
        const e = { t: +t.toFixed(4), x: +x.toFixed(1), y: +(720 - y).toFixed(1) };
        if ([3, 3.8, 11].some((c) => Math.abs(t - c) < 0.5 / 60)) e.down = 1;
        events.push(e);
      }
      const session = { source: { type: 'display', frame: [0, 0, 1280, 720] }, tracks: { screen: { start: 0 } }, mainScreenHeight: 720, cursorHidden: !new URLSearchParams(location.search).get('baked') };
      // 模拟文字稿：三句话，中间有停顿和口头禅（?nots=1 时不带，用来看「生成文字稿」的界面）
      const mkSeg = (a, b, text) => {
        const ws = text.split(' '), step = (b - a) / ws.length;
        return { start: a, end: b, text: ws.join(''), words: ws.map((w, i) => ({ start: +(a + i * step).toFixed(3), end: +(a + (i + 0.85) * step).toFixed(3), word: w, prob: 0.9 })) };
      };
      const transcript = new URLSearchParams(location.search).get('nots') ? null : {
        version: 1, track: 'mic', language: 'zh', duration: 20, segments: [
          mkSeg(0.5, 4.2, '大家好 嗯 今天 给 大家 演示 一下 影分身 的 录屏 效果'),
          mkSeg(6.8, 10, '首先 我们 打开 对话 列表 啊 然后 点 这个 按钮'),
          mkSeg(12.5, 18, '可以 看到 它 已经 开始 工作 了 呃 非常 方便'),
        ] };
      window.__mockTranscript = transcript;
      return { project, session, events, transcript, thumbs: Array.from({ length: 60 }, (_, i) => `/fixture/thumbs/t${String(i).padStart(3, '0')}.jpg`), waves: { mic: wave } };
    },
    save: async () => {}, saveTranscript: async () => true, rename: async (_id, n) => n, chooseImage: async () => null, chooseVrm: async () => null, revealFile: async () => {},
    wallpapers: async () => ({
      builtin: [
        ['washi', '和纸'], ['aurora', '极光'], ['dusk', '暮色'], ['forest', '森林'], ['galaxy', '星河'],
        ['blush', '绯霞'], ['clouds', '流云'], ['dune', '沙丘'], ['ember', '余烬'], ['ink', '墨韵'],
        ['lagoon', '泻湖'], ['lake', '湖光'], ['midnight', '午夜'], ['mist', '薄雾'], ['mountain', '远山'],
        ['porcelain', '素瓷'], ['sage', '鼠尾草'], ['sea', '海潮'], ['slate', '岩灰'], ['wave', '海浪'],
      ].map(([id, name]) => ({ id, name, path: `/wallpapers/${id}.jpg`, builtin: true })),
      custom: [],
    }), addWallpaper: async () => null, removeWallpaper: async () => ({ builtin: [], custom: [] }),
    agentPrompt: async (id) => `node app/cli.js describe ${id || 'latest'}`,
    exportVideo: async () => ({ canceled: true }),
    transcribe: async () => ({ ok: false, error: '预览模式不能生成文字稿' }), transcribeCancel: async () => {},
    // 预览模式：假装降噪（返回原文件），用来看界面
    denoise: async () => { for (let i = 1; i <= 5; i++) { await new Promise((r) => setTimeout(r, 120)); window.__dnp?.(i / 5); } return { ok: true, file: 'mic.m4a' }; },
    faces: async (_id, keys) => ({ ok: true, faces: Object.fromEntries(keys.map((k) => [k, k === 'avatar' ? { cx: 0.5, cy: 0.57, h: 0.7 } : { cx: 0.5, cy: 0.54, h: 0.37 }])) }),
    onDenoiseProgress: (cb) => { window.__dnp = cb; return () => { window.__dnp = null; }; },
    avatarGenerate: async () => ({ ok: false, error: '预览模式不能生成' }), avatarCancel: async () => {},
    avatarHealth: async () => ({ worker_ready: true, gpu: 'NVIDIA GeForce RTX 4090, 24564 MiB', disk_free_gb: 15 }),
    // 提词器预览：2 秒后模拟开始录制
    onRecEvent: (cb) => { if (location.pathname.includes('prompter')) setTimeout(() => cb({ event: 'started' }), 2000); return () => {}; },
    onRecError: noop, onLibraryChanged: noop, onShortcutStart: noop,
    onExportProgress: noop, onAvatarProgress: noop, onTranscribeProgress: noop,
    onProjectExternalChange: noop, onPrompterCmd: noop,
  };
}
