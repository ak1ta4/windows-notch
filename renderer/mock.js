// Solo para previsualizar la UI en un navegador normal (dev.html). No se usa en la app.
document.documentElement.style.background = 'linear-gradient(160deg,#5b6b5e,#2c3540)';
(() => {
  const L = {}; const on = (ch) => (fn) => { (L[ch] = L[ch] || []).push(fn); };
  const emit = (ch, d) => (L[ch] || []).forEach((f) => f(d));
  window.__emit = emit;
  window.notch = {
    config: async () => ({ label: '秋田', clock24h: true, chime: false, geminiModel: 'gemini-4-hydrogen', folders: [{ title: 'Inicio' }, { title: 'Descargas' }, { title: 'Documentos' }, { title: 'Imágenes' }, { title: 'Wallpapers' }] }),
    shape() {}, hold() {}, focusable() {}, onHover: on('hover'), onCollapse: on('collapse'), panelOpen() {}, native(c) { console.log('native', c); }, onNative: on('native'), onExpand: on('expand'),
    todos: async () => ({ ok: true, todos: [{ id: '1', text: 'Tarea de ejemplo', done: false, due: '' }] }), todoAdd: async () => ({ ok: true, todos: [] }), todoUpdate: async ({ id, text, due }) => ({ ok: true, todos: [{ id, text, done: false, due }] }), todoToggle: async () => ({ ok: true, todos: [] }), todoDelete: async () => ({ ok: true, todos: [] }), stats: async () => null,
    barExtras: async () => ({ gemini: { fh: { used: 19.4, left: 80.6, reset: Date.now() + 4 * 36e5 }, wk: { used: 29.7, left: 70.3, reset: Date.now() + 6 * 864e5 }, t: Date.now(), live: true }, mouse: null, now: Date.now() }),
    openHome() {}, openFolder() {}, openUri() {}, launch() {}, power() {},
    powerPlans: async () => [{ guid: 'a', name: 'Equilibrado', active: true }, { guid: 'b', name: 'Alto rendimiento' }],
    setPowerPlan: async () => [], themeGet: async () => false, themeToggle: async () => true, fileIcon: async () => null, contextMenu() {},
    trayClick() {},
    aiAsk: async (q) => ({ ok: true, model: 'Gemini 4 Hydrogen', text: `Respuesta simulada para: ${q}` }),
    aiAskReset: async () => true,
    onAiAskChunk: on('ai-ask-chunk'),
    localAiStatus: async () => ({
      state: 'loaded',
      selected: 'qwen4-cyber',
      models: [{ id: 'qwen4-cyber', name: 'Qwen4 Cyber', exists: true }, { id: 'qwen4', name: 'Qwen4', exists: false }],
      activeName: 'Qwen4 Cyber',
      apiDisplay: '127.0.0.1:18747/v1',
      apiUrl: 'http://127.0.0.1:18747/v1',
      gpu: { name: 'NVIDIA GeForce RTX 4070', usedGb: 11.1, totalGb: 12.0 },
      prefill: { tokS: 694.5, total: 6200, reused: 4100, history: [0, 0, 120, 694.5, 0] },
      gen: { tokS: 47.5, total: 89, history: [0, 22, 34, 38, 0, 44, 46, 47.5] },
    }),
    localAiStart: async () => window.notch.localAiStatus(),
    localAiStop: async () => ({ ...(await window.notch.localAiStatus()), state: 'unloaded' }),
    localAiSelect: async () => window.notch.localAiStatus(),
    localAiCopy: async () => true,
    onLauncher: on('launcher'), onAskHotkey: on('ask-hotkey'), onLauncherIndex: on('launcher-index'),
    launcherIndex: async () => ({ apps: [], games: [], usage: {} }), launcherFiles: async () => [], launcherOpen: async () => true, launcherReveal: async () => {},
    log() {},
  };
  setTimeout(() => {
    emit('native', { type: 'thumb', key: 'k', data: null });
    emit('native', { type: 'state', vol: 0.42, mute: false, mic: 0.8, micMute: false, lang: 'ES', langName: 'español', win: { title: 'notch — Visual Studio Code' },
      media: { key: 'k', title: 'Kiss of Life', artist: 'Sade', app: 'Spotify.exe', playing: true, canNext: true, canPrev: true, canSeek: true, pos: 61, dur: 330, upd: Date.now() } });
  }, 200);
})();
