const { app, BrowserWindow, ipcMain, screen, shell, Menu, session, desktopCapturer, globalShortcut, clipboard } = require('electron');
const { spawn, execFile, execFileSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const crypto = require('crypto');

const WIN_H = 720;      // alto de la ventana (barra + panel desplegado); el ancho es el del monitor

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }

let win = null;
let helper = null;
let hiddenForFullscreen = false;

// ---------------- Config ----------------
const defaultConfig = {
  label: '秋田',
  clock24h: true,
  folders: [
    { title: 'Inicio', path: '~' },
    { title: 'Descargas', path: '~\\Downloads' },
    { title: 'Documentos', path: '~\\Documents' },
    { title: 'Imágenes', path: '~\\Pictures' },
    { title: 'Wallpapers', path: 'D:\\OneDrive\\Pictures\\Wallpapers\\Themes' },
  ],
  chime: true,
  mediaIgnore: ['Claude'],
  appBar: true,            // reserva la franja de arriba (GlazeWM y ventanas maximizadas no la tapan)
  appBarHeight: 42,        // franja reservada en px lógicos: barra (34) + lengüeta del notch (8); GlazeWM pone su margen debajo
  homeServer: 'http://127.0.0.1:47800', // agente del home-dashboard / Nothing wallpaper
  artworkLookup: true,     // busca la carátula en iTunes cuando la app no la da (Spotify sin SMTC)
  collapseDelay: 1200,     // ms antes de cerrar el panel al sacar el ratón
  tray: true,              // bandeja del sistema dentro del notch
  launcherHotkey: 'Alt+S', // atajo global del buscador (formato de Electron: 'Alt+S', 'Ctrl+Shift+Space'...)
  askHotkey: 'Alt+Q',      // atajo global para preguntar a Gemini (pestaña IA)
  barTrayPins: [],         // iconos de la bandeja fijados en la barra (se eligen en la pestaña Bandeja)
  rim: true,               // borde y halo alrededor de la isla (para que se vea en OLED)
  rimStrength: 1,          // intensidad del borde: 0.5 suave, 1 normal, 2 marcado
  geminiModel: 'gemini-4-hydrogen', // modelo de Gemini para "Pregúntale a Gemini"
  geminiThinking: 'low',   // nivel de razonamiento (low / medium / high)
  geminiApiKey: '',        // clave de la API de Gemini (si está vacía usa aiProviders[gemini] o GEMINI_API_KEY)
  localAi: {               // servidor local llama.cpp (Qwen4, etc.)
    host: '127.0.0.1',
    port: 8080,
    selected: 'qwen4-cyber',
    models: [],
  },
};
function loadConfig() {
  const file = path.join(__dirname, 'config.json');
  let user = {}, broken = false;
  try { user = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { broken = fs.existsSync(file); if (broken) console.error('config.json con error de formato:', e.message); }
  const merged = { ...defaultConfig, ...user };
  // Añade al archivo las opciones nuevas sin tocar las que ya tienes.
  // Si el archivo existe pero tiene un error de formato, NO se reescribe (se perderían tus datos y claves).
  if (!broken && Object.keys(defaultConfig).some((k) => !(k in user))) {
    try { fs.writeFileSync(file, JSON.stringify(merged, null, 2)); } catch {}
  }
  return merged;
}
const config = loadConfig();
const expand = (p) => p.replace(/^~/, os.homedir());

// ---------------- Registro de diagnóstico (%TEMP%\akita-notch.log) ----------------
const LOG = path.join(os.tmpdir(), 'akita-notch.log');
try { if (fs.statSync(LOG).size > 1e6) fs.writeFileSync(LOG, ''); } catch {}
function log(...a) {
  try { fs.appendFileSync(LOG, `${new Date().toISOString().slice(11, 23)} ${a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')}\n`); } catch {}
}
log('---- arranque', process.pid);

// ---------------- Ventana ----------------
function targetBounds() {
  const { bounds } = screen.getPrimaryDisplay();
  return { x: bounds.x, y: bounds.y, width: bounds.width, height: WIN_H };
}
// Windows ignora la posición si se aplica antes de mostrar la ventana o si no es movible.
function place() {
  if (!win || win.isDestroyed()) return;
  const t = targetBounds();
  // Con un juego a pantalla completa, cualquier recolocación (cambios de resolución del juego, etc.)
  // debe mantenerla apartada fuera de la pantalla.
  if (hiddenForFullscreen) t.y = t.y - t.height - 200;
  win.setMovable(true);
  win.setBounds(t);
  win.setMovable(false);
}

function createWindow() {
  win = new BrowserWindow({
    ...targetBounds(),
    type: 'toolbar',                 // WS_EX_TOOLWINDOW: GlazeWM no la gestiona ni la oculta al cambiar de escritorio
    frame: false, transparent: true, resizable: false, movable: true,
    hasShadow: false, skipTaskbar: true, alwaysOnTop: true,
    minimizable: false, maximizable: false, fullscreenable: false,
    focusable: false,                // no roba el foco a tu app; se activa solo al escribir
    show: false, backgroundColor: '#00000000',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  // Forma inicial: solo la barra. El resto de la ventana no existe para Windows (ni se dibuja ni recibe clics).
  applyShape([{ x: 0, y: 0, width: targetBounds().width, height: 46 }]);
  fixMouseActivate();
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.once('ready-to-show', () => {
    win.showInactive();
    setTimeout(place, 150);
    setTimeout(place, 1000);
    setInterval(() => {
      if (!win || win.isDestroyed() || !win.isVisible() || hiddenForFullscreen) return;
      const b = win.getBounds(); const t = targetBounds();
      if (b.x !== t.x || b.y !== t.y || b.width !== t.width || b.height !== t.height) place();
    }, 2000);
    startMouseTracking();
  });
  for (const ev of ['display-metrics-changed', 'display-added', 'display-removed']) {
    screen.on(ev, () => { setTimeout(place, 300); setTimeout(reserveSpace, 600); });
  }
}

// ---------------- Ratón ----------------
// La ventana tiene "forma" (setShape): solo la barra y la isla existen para Windows. Fuera de esa forma
// los clics van directamente a las apps de debajo, sin alternar nada desde aquí (antes se alternaba
// setIgnoreMouseEvents cada 30 ms y un clic rápido podía colarse a la app de debajo).
let shapeRects = [];
let hold = false;     // arrastrando un slider o escribiendo
function applyShape(rects) {
  if (!win || win.isDestroyed()) return;
  shapeRects = rects;
  try { win.setShape(rects); } catch (e) { log('setShape falló', e.message); }
}
function startMouseTracking() {
  // Vigilante: otras ventanas "siempre encima" pueden quedar por delante; se reafirma cada poco.
  // Excepción: con la Herramienta Recortes abierta el notch se queda por debajo de ella (si no, tapa
  // su barra de tipos de recorte, que sale justo arriba en el centro).
  let yielding = false, tick = 0;
  setInterval(() => {
    tick++;
    if (!win || win.isDestroyed() || !win.isVisible()) return;
    if (snipOverlayOpen()) {
      if (!yielding) { yielding = true; win.setAlwaysOnTop(false); log('cediendo a Recortes'); }
      return;
    }
    if (yielding) { yielding = false; tick = 0; log('Recortes cerrado'); }
    else if (tick % 4) return; // reafirmar cada ~1,6 s; mirar Recortes cada 0,4 s
    if (tick % 20 === 0) checkReservedSpace(); // cada ~8 s
    win.setAlwaysOnTop(true, 'screen-saver');
    win.moveTop();
  }, 400);
}
// A veces Windows se queda con una franja reservada más corta de la pedida (se vio con 42 px físicos
// en vez de 63 a escala 150 %): las ventanas suben y la lengüeta del notch tapa su borde superior.
// Si pasa, se vuelve a pedir la reserva.
function checkReservedSpace() {
  if (!config.appBar || !helper || hiddenForFullscreen) return;
  const api = fgApi(); if (!api || !api.WorkTop) return;
  const d = screen.getPrimaryDisplay();
  const want = Math.round((d.bounds.y + config.appBarHeight) * d.scaleFactor);
  let top; try { top = api.WorkTop(); } catch { return; }
  if (top == null || top >= want) { shortCount = 0; return; }
  shortCount++;
  log('reserva corta', { top, want, intento: shortCount });
  // Volver a pedir la posición no siempre basta (se vio quedarse en 0 durante minutos): al segundo
  // intento se da de baja la franja y se registra de nuevo.
  if (shortCount >= 2) { helperCmd({ cmd: 'appbar', on: false }); setTimeout(reserveSpace, 500); shortCount = 0; }
  else reserveSpace();
}
let shortCount = 0;
function snipOverlayOpen() {
  const api = fgApi(); if (!api) return false;
  try { const h = api.FindWindowW('SnipOverlayRootWindow', null); return !!h && api.IsWindowVisible(h); } catch { return false; }
}
// Clic en cualquier sitio de la pantalla con el panel abierto: si fue fuera de la isla, se cierra.
let panelOpen = false;
function cursorInIsland() {
  if (!win || win.isDestroyed()) return false;
  const p = screen.getCursorScreenPoint(); const b = win.getBounds();
  const x = p.x - b.x, y = p.y - b.y;
  return shapeRects.some((r) => x >= r.x && x <= r.x + r.width && y >= r.y && y <= r.y + r.height);
}
function onGlobalClick() {
  if (!panelOpen || hold) return;
  if (!cursorInIsland()) { log('clic fuera: cerrar'); send('collapse'); }
}

// ---------------- Clics sin activar la ventana ----------------
// Al hacer clic en una ventana inactiva, Windows le manda WM_MOUSEACTIVATE. Chromium, si la ventana no
// acepta foco, responde MA_NOACTIVATEANDEAT: no se activa y TIRA la pulsación (solo llega el soltar), así
// que los botones no responden (pasaba con Hayase, el Administrador de tareas, al volver de pantalla
// completa...). Se intercepta ese mensaje y se responde MA_NOACTIVATE: no roba el foco y el clic llega entero.
let wndProcKeep = null;
function fixMouseActivate() {
  if (process.platform !== 'win32' || !win) return;
  try {
    const koffi = require('koffi');
    const user32 = koffi.load('user32.dll');
    const WndProc = koffi.proto('__stdcall', 'NotchWndProc', 'intptr', ['intptr', 'uint32', 'uintptr', 'intptr']);
    const SetWindowLongPtrW = user32.func('__stdcall', 'SetWindowLongPtrW', 'intptr', ['intptr', 'int', 'intptr']);
    const CallWindowProcW = user32.func('__stdcall', 'CallWindowProcW', 'intptr', ['intptr', 'intptr', 'uint32', 'uintptr', 'intptr']);
    const hwnd = win.getNativeWindowHandle().readBigUInt64LE(0);
    let prev = 0;
    wndProcKeep = koffi.register((h, msg, wp, lp) => {
      if (msg === 0x0021 /* WM_MOUSEACTIVATE */ && win && !win.isDestroyed() && !win.isFocusable()) return 3; // MA_NOACTIVATE
      return CallWindowProcW(prev, h, msg, wp, lp);
    }, koffi.pointer(WndProc));
    prev = SetWindowLongPtrW(hwnd, -4 /* GWLP_WNDPROC */, koffi.address(wndProcKeep));
    log('clics sin activar:', prev ? 'activo' : 'FALLÓ');
  } catch (e) { log('clics sin activar: no disponible', e.message); }
}

// ---------------- Primer plano sin que salte la barra de tareas ----------------
// Si una ventana pide el primer plano y Windows se lo niega, la marca como "requiere atención" y la barra
// de tareas oculta asoma. Se toma el primer plano de forma que Windows lo acepte (enganchándose al hilo de la
// ventana activa) y, al soltarlo, se devuelve a la ventana que lo tenía en vez de dejar que Windows elija.
let fg = null, prevForeground = 0n;
function fgApi() {
  if (fg !== null) return fg;
  try {
    const koffi = require('koffi');
    const u = koffi.load('user32.dll'), k = koffi.load('kernel32.dll');
    fg = {
      GetForegroundWindow: u.func('__stdcall', 'GetForegroundWindow', 'intptr', []),
      SetForegroundWindow: u.func('__stdcall', 'SetForegroundWindow', 'bool', ['intptr']),
      BringWindowToTop: u.func('__stdcall', 'BringWindowToTop', 'bool', ['intptr']),
      IsWindow: u.func('__stdcall', 'IsWindow', 'bool', ['intptr']),
      GetWindowThreadProcessId: u.func('__stdcall', 'GetWindowThreadProcessId', 'uint32', ['intptr', 'void *']),
      AttachThreadInput: u.func('__stdcall', 'AttachThreadInput', 'bool', ['uint32', 'uint32', 'bool']),
      GetCurrentThreadId: k.func('__stdcall', 'GetCurrentThreadId', 'uint32', []),
      FindWindowW: u.func('__stdcall', 'FindWindowW', 'intptr', ['str16', 'str16']),
      IsWindowVisible: u.func('__stdcall', 'IsWindowVisible', 'bool', ['intptr']),
      AllowSetForegroundWindow: u.func('__stdcall', 'AllowSetForegroundWindow', 'bool', ['uint32']),
      GetWindow: u.func('__stdcall', 'GetWindow', 'intptr', ['intptr', 'uint32']),
      SetWindowPos: u.func('__stdcall', 'SetWindowPos', 'bool', ['intptr', 'intptr', 'int', 'int', 'int', 'int', 'uint32']),
      GetWindowLongW: u.func('__stdcall', 'GetWindowLongW', 'int32', ['intptr', 'int']),
      // Área de trabajo de la pantalla principal (en píxeles físicos: Electron es consciente del DPI)
      WorkTop: (() => {
        const R = koffi.struct('NotchRect', { l: 'int', t: 'int', r: 'int', b: 'int' });
        const spi = u.func('__stdcall', 'SystemParametersInfoW', 'bool', ['uint', 'uint', koffi.out(koffi.pointer(R)), 'uint']);
        return () => { const r = {}; return spi(0x30 /*SPI_GETWORKAREA*/, 0, r, 0) ? r.t : null; };
      })(),
    };
  } catch (e) { log('primer plano: koffi no disponible', e.message); fg = false; }
  return fg;
}
function takeForeground() {
  const api = fgApi(); if (!api) { win.focus(); return; }
  const me = BigInt(win.getNativeWindowHandle().readBigUInt64LE(0));
  const cur = BigInt(api.GetForegroundWindow());
  if (cur === me) return;
  prevForeground = cur;
  const fgThread = cur ? api.GetWindowThreadProcessId(cur, null) : 0;
  const myThread = api.GetCurrentThreadId();
  const att = fgThread && fgThread !== myThread && api.AttachThreadInput(myThread, fgThread, true);
  api.BringWindowToTop(me);
  const ok = api.SetForegroundWindow(me);
  if (att) api.AttachThreadInput(myThread, fgThread, false);
  if (!ok) log('primer plano: Windows lo negó');
  win.focus(); // ya en primer plano: solo da el foco de teclado a la página
}
// Al abrir algo desde el buscador, el primer plano es para la app que se abre: si se devolviera a la
// ventana anterior, Windows le negaría a la nueva ponerse delante y la barra de tareas oculta saltaría
// avisando. Se le da permiso y se espera a que la app lo tome (o, si no aparece, se devuelve a los 8 s).
let launchingUntil = 0;
function handForegroundToLaunch() {
  const api = fgApi(); if (!api) return;
  try { api.AllowSetForegroundWindow(0xFFFFFFFF /*ASFW_ANY*/); } catch {}
  launchingUntil = Date.now() + 8000; // las apps de la Store tardan ~3 s en abrir en frío
}
// Soltar el foco SIEMPRE en este orden: primero se devuelve el primer plano a otra ventana y solo después
// la del notch deja de aceptar foco. Al revés (como estaba), win.setFocusable(false) suelta el primer plano
// sin dárselo a nadie, Windows se lo da a la barra de tareas y la oculta asoma (pasaba al escribir en el
// notch, con los menús de la bandeja y con el menú contextual).
function giveBackForeground() {
  const api = fgApi();
  const prev = prevForeground; prevForeground = 0n;
  if (!api) return null;
  const me = BigInt(win.getNativeWindowHandle().readBigUInt64LE(0));
  // Si ya pasaste a otra ventana (clic fuera, menú de una app), no se le quita el foco
  const cur = BigInt(api.GetForegroundWindow());
  if (cur !== me) return cur || null;
  if (prev && api.IsWindow(prev) && api.IsWindowVisible(prev) && api.SetForegroundWindow(prev)) return prev;
  // Sin ventana anterior: la primera ventana visible por debajo del notch (como mínimo, el escritorio)
  for (let h = api.GetWindow(me, 2 /*GW_HWNDNEXT*/); h; h = api.GetWindow(h, 2)) {
    if (!api.IsWindowVisible(h)) continue;
    const ex = api.GetWindowLongW(h, -20 /*GWL_EXSTYLE*/);
    if (ex & (0x80 | 0x08000000)) continue; // TOOLWINDOW / NOACTIVATE
    if (api.SetForegroundWindow(h)) return BigInt(h);
  }
  const desk = api.FindWindowW('Progman', null); if (desk && api.SetForegroundWindow(desk)) return BigInt(desk);
  return null;
}
// win.setFocusable() de Electron, en Windows, además de cambiar el estilo llama a Focus(false), que pone en
// primer plano la SIGUIENTE ventana visible en el orden de apilado. Como el notch está siempre encima,
// esa ventana suele ser la barra de tareas: se activa y la oculta asoma. Cada vez que el notch empezaba
// o dejaba de aceptar foco (escribir, menús de la bandeja, menú contextual) pasaba esto.
// Arreglo: justo antes, el notch se coloca en el apilado inmediatamente encima de la ventana que debe
// quedarse con el foco, así "la siguiente" es esa; justo después vuelve a estar por encima de todo.
function setFocusableSafe(on, keep) {
  if (!win || win.isDestroyed()) return;
  if (win.isFocusable() === on) return;
  const api = fgApi();
  if (!api) { win.setFocusable(on); return; }
  const me = BigInt(win.getNativeWindowHandle().readBigUInt64LE(0));
  const SWP = 0x0001 | 0x0002 | 0x0010; // NOSIZE | NOMOVE | NOACTIVATE
  let target = keep != null ? BigInt(keep) : BigInt(api.GetForegroundWindow());
  if (target === me) target = 0n;
  try {
    if (target && api.IsWindow(target)) {
      const above = BigInt(api.GetWindow(target, 3 /*GW_HWNDPREV*/));
      if (above === me) { /* ya está justo encima */ }
      else if (above) api.SetWindowPos(me, above, 0, 0, 0, 0, SWP);  // queda entre "above" y target
      else { api.SetWindowPos(me, -2 /*HWND_NOTOPMOST*/, 0, 0, 0, 0, SWP); api.SetWindowPos(me, 0 /*HWND_TOP*/, 0, 0, 0, 0, SWP); }
    } else {
      api.SetWindowPos(me, 1 /*HWND_BOTTOM*/, 0, 0, 0, 0, SWP); // sin destino: que no haya "siguiente"
    }
  } catch (e) { log('apilado: falló', e.message); }
  win.setFocusable(on);
  win.setSkipTaskbar(true);
  try { api.SetWindowPos(me, -1 /*HWND_TOPMOST*/, 0, 0, 0, 0, SWP); } catch {}
  win.setAlwaysOnTop(true, 'screen-saver');
}
function releaseFocus() {
  if (!win || win.isDestroyed()) return;
  const to = giveBackForeground(); // la ventana que se queda con el foco
  setFocusableSafe(false, to);
}
function setFocusable(on) {
  if (!win || win.isDestroyed()) return;
  // Abriendo algo desde el buscador: se espera a que la app nueva se ponga delante y solo entonces se
  // deja de aceptar el foco (si se devolviera a la ventana de antes, a la nueva se le negaría).
  if (!on && Date.now() < launchingUntil) { waitLaunchThenRelease(); return; }
  if (on) { setFocusableSafe(true); takeForeground(); } else releaseFocus();
}
function waitLaunchThenRelease() {
  const api = fgApi(); if (!api) { launchingUntil = 0; setFocusable(false); return; }
  const me = BigInt(win.getNativeWindowHandle().readBigUInt64LE(0));
  try { api.AllowSetForegroundWindow(0xFFFFFFFF /*ASFW_ANY*/); } catch {}
  const check = () => {
    if (!win || win.isDestroyed()) return;
    const cur = BigInt(api.GetForegroundWindow());
    if (cur !== me && cur !== 0n) { launchingUntil = 0; prevForeground = 0n; setFocusableSafe(false, cur); return; } // la app ya está delante: soltar sin más
    if (Date.now() < launchingUntil) { setTimeout(check, 100); return; }
    launchingUntil = 0; setFocusable(false); // no apareció: se devuelve a la ventana de antes
  };
  setTimeout(check, 100);
}

// ---------------- Reserva de espacio (AppBar) ----------------
function reserveSpace() {
  if (!helper) return;
  if (!config.appBar) { helperCmd({ cmd: 'appbar', on: false }); return; }
  const d = screen.getPrimaryDisplay();
  const s = d.scaleFactor;
  log('reserva', { bounds: d.bounds, scale: s, h: Math.round(config.appBarHeight * s) });
  helperCmd({
    cmd: 'appbar', on: true,
    l: Math.round(d.bounds.x * s), t: Math.round(d.bounds.y * s),
    r: Math.round((d.bounds.x + d.bounds.width) * s), b: Math.round((d.bounds.y + d.bounds.height) * s),
    h: Math.round(config.appBarHeight * s),
  });
}

// ---------------- Helper nativo ----------------
let lastMedia = null;
let lastTrayCount = -1;
function startHelper() {
  const exe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  helper = spawn(exe, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'native', 'helper.ps1')], {
    windowsHide: true,
    env: { ...process.env, NOTCH_MEDIA_IGNORE: (config.mediaIgnore || []).join('|'), NOTCH_PID: String(process.pid) },
  });
  let buf = '';
  helper.stdout.setEncoding('utf8');
  helper.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line) continue;
      let msg; try { msg = JSON.parse(line); } catch { continue; }
      if (msg.type === 'state') { onState(msg); lastMedia = msg.media; }
      if (msg.type === 'thumb' && !msg.data && msg.artist) lookupArtwork(msg);
      if (msg.type === 'diag') log('helper', msg.msg);
      if (msg.type === 'click') onGlobalClick();
      if (msg.type === 'tray' && msg.list.length !== lastTrayCount) { lastTrayCount = msg.list.length; log('bandeja', lastTrayCount, 'iconos'); }
      send('native', msg);
    }
  });
  helper.stderr.on('data', (d) => console.error('[helper]', d.toString()));
  helper.on('exit', (code) => { log('helper salió', code); helper = null; if (!app.isQuitting) setTimeout(() => { startHelper(); setTimeout(startNativeExtras, 4000); }, 2000); });
}
function helperCmd(obj) { if (helper) helper.stdin.write(JSON.stringify(obj) + '\n'); }
// Reserva de espacio y bandeja: cuando el helper ha cargado (tarda ~3 s por WinRT).
function startNativeExtras() {
  reserveSpace();
  if (config.tray) setTimeout(() => helperCmd({ cmd: 'tray', on: true }), 800); // después de registrar la AppBar
}

function onState(s) {
  if (!win) return;
  // Nunca win.hide(): tras ocultar y volver a mostrar, Electron deja de entregar los clics a la página
  // (reproducido). En pantalla completa la ventana se aparta fuera de la pantalla y luego se devuelve.
  if (s.fullscreen && !hiddenForFullscreen) {
    hiddenForFullscreen = true;
    const t = targetBounds();
    place();
    log('apartado por pantalla completa');
  } else if (!s.fullscreen && hiddenForFullscreen) {
    hiddenForFullscreen = false; place(); setTimeout(place, 150); log('de vuelta');
  }
}

function send(ch, data) { if (win && !win.isDestroyed()) win.webContents.send(ch, data); }

// ---------------- Carátulas (cuando la app no publica la suya) ----------------
const artCache = new Map();
async function lookupArtwork({ key, artist, title }) {
  if (!config.artworkLookup) return;
  if (artCache.has(key)) { const d = artCache.get(key); if (d) send('native', { type: 'thumb', key, data: d }); return; }
  artCache.set(key, null);
  try {
    const q = encodeURIComponent(`${artist} ${title}`.slice(0, 120));
    const r = await fetch(`https://itunes.apple.com/search?term=${q}&entity=song&limit=1`, { signal: AbortSignal.timeout(5000) });
    const j = await r.json();
    const url = j.results && j.results[0] && j.results[0].artworkUrl100;
    if (!url) return;
    const img = await fetch(url.replace('100x100bb', '300x300bb'), { signal: AbortSignal.timeout(5000) });
    const buf = Buffer.from(await img.arrayBuffer());
    const data = `data:${img.headers.get('content-type') || 'image/jpeg'};base64,${buf.toString('base64')}`;
    artCache.set(key, data);
    send('native', { type: 'thumb', key, data });
  } catch {}
}

// ---------------- Home server (tareas/recordatorios y stats) ----------------
async function home(pathname, opts = {}) {
  const r = await fetch(config.homeServer + pathname, {
    ...opts,
    headers: { 'X-Home': '1', 'Content-Type': 'application/json', ...(opts.headers || {}) },
    signal: AbortSignal.timeout(4000),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}
async function getTodos() {
  try { const d = await home('/api/data'); return { ok: true, todos: d.todos || [] }; }
  catch { return { ok: false, todos: [] }; }
}
// Siempre lee la última versión y cambia solo lo necesario, para no pisar marcadores ni otras tareas.
async function editTodos(fn) {
  const d = await home('/api/data');
  d.todos = fn(d.todos || []);
  await home('/api/data', { method: 'PUT', body: JSON.stringify(d) });
  return { ok: true, todos: d.todos };
}
const validDue = (s) => (typeof s === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s) ? s : '');
ipcMain.handle('todos', () => getTodos());
ipcMain.handle('todo-add', async (_e, { text, due }) => {
  text = String(text || '').trim().slice(0, 300);
  if (!text) return getTodos();
  try {
    return await editTodos((t) => [...t, { id: crypto.randomUUID(), text, done: false, created: Date.now(), due: validDue(due), notified: false }]);
  } catch { return { ok: false, todos: [] }; }
});
// Editar texto y/o fecha. Si cambia la fecha, el agente vuelve a avisar en la nueva hora.
ipcMain.handle('todo-update', async (_e, { id, text, due }) => {
  text = String(text || '').trim().slice(0, 300);
  if (!text) return getTodos();
  due = validDue(due);
  try {
    return await editTodos((t) => t.map((x) => (x.id === id
      ? { ...x, text, due, notified: x.due === due ? x.notified : false }
      : x)));
  } catch { return getTodos(); }
});
ipcMain.handle('todo-toggle', async (_e, id) => {
  try { return await editTodos((t) => t.map((x) => (x.id === id ? { ...x, done: !x.done } : x))); } catch { return getTodos(); }
});
ipcMain.handle('todo-delete', async (_e, id) => {
  try { return await editTodos((t) => t.filter((x) => x.id !== id)); } catch { return getTodos(); }
});
ipcMain.handle('stats', async () => {
  let s = null;
  try { s = await home('/api/stats'); } catch { return null; }
  if (s && (!s.gpu || s.gpu.util == null)) {
    const g = await readGpuVram();
    if (g) s.gpu = { name: g.name, util: g.util, temp: g.temp, vramUsed: g.usedGb, vramTotal: g.totalGb };
  }
  return s;
});

// ---------------- Barra: consumo de Gemini (Antigravity) y batería del ratón ----------------
// Batería del ratón: Razer Synapse escribe en su log el estado cada ~2,5 min.
function tailFile(file, bytes) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const len = Math.min(bytes, size);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    return buf.toString('utf8');
  } finally { fs.closeSync(fd); }
}
function mouseBattery() {
  const dir = path.join(process.env.LOCALAPPDATA || '', 'Razer', 'RazerAppEngine', 'User Data', 'Logs');
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((f) => /^products_\d+_mw .*\.log$/.test(f))
      .map((f) => ({ f: path.join(dir, f), m: fs.statSync(path.join(dir, f)).mtimeMs }))
      .sort((a, b) => b.m - a.m);
  } catch { return null; }
  for (const { f } of files) {
    let txt = '';
    try { txt = tailFile(f, 256 * 1024); } catch { continue; }
    const re = /^\[(\d{4})\/(\d\d)\/(\d\d) (\d\d):(\d\d):(\d\d)[^\]]*\].*GET_BATTERY_STATE (\{.*\})\s*$/gm;
    let last = null, m;
    while ((m = re.exec(txt))) last = m;
    if (!last) continue;
    try {
      const st = JSON.parse(last[7]);
      if (!st.isSuccess || typeof st.level !== 'number') continue;
      const t = new Date(+last[1], +last[2] - 1, +last[3], +last[4], +last[5], +last[6]).getTime();
      const name = (f.match(/products_(\d+)_mw/) || [])[1];
      return { level: st.level, charging: /^Charging/i.test(st.chargingStatus || ''), status: st.chargingStatus, t, product: name };
    } catch {}
  }
  return null;
}
// Consumo de Gemini: lo da el CLI oficial de Antigravity (agy usage --json), que devuelve tanto
// la ventana de 5 h como la semanal y funciona aunque la app de Antigravity esté cerrada.
// Se guarda en caché en disco para que nunca desaparezca ni dé errores si falla la red.
const GEMINI_CACHE = () => path.join(app.getPath('userData'), 'gemini-usage-cache.json');
let geminiCache = null;
function loadGeminiCache() {
  if (geminiCache) return geminiCache;
  try { geminiCache = JSON.parse(fs.readFileSync(GEMINI_CACHE(), 'utf8')); } catch {}
  return geminiCache;
}
function saveGeminiCache(data) {
  geminiCache = data;
  try { fs.writeFileSync(GEMINI_CACHE(), JSON.stringify(data)); } catch {}
}
function findAgyCli() {
  const cands = [
    config.agyCli,
    path.join(process.env.LOCALAPPDATA || '', 'agy', 'bin', 'agy.exe'),
    path.join(os.homedir(), '.agy', 'bin', 'agy.exe'),
    path.join(os.homedir(), '.local', 'bin', 'agy.exe'),
  ].filter(Boolean);
  for (const p of cands) if (fs.existsSync(p)) return p;
  return 'agy';
}
function parseBucket(b) {
  if (!b || typeof b.remaining_fraction !== 'number') return null;
  const left = Math.max(0, Math.min(1, b.remaining_fraction));
  return {
    used: Math.round((1 - left) * 1000) / 10,
    left: Math.round(left * 1000) / 10,
    reset: b.reset_time ? Date.parse(b.reset_time) : null,
  };
}
function geminiUsage() {
  const exe = findAgyCli();
  return new Promise((resolve) => {
    execFile(exe, ['usage', '--json'], { windowsHide: true, timeout: 10000 }, (err, out) => {
      if (!err && out) {
        try {
          const j = JSON.parse(String(out).trim());
          const groups = (j.command && j.command.data && j.command.data.groups) || [];
          const gem = groups.find((g) => /^Gemini/i.test(g.name || '')) || groups[0];
          const buckets = (gem && gem.buckets) || [];
          const fh = parseBucket(buckets.find((b) => b.window === '5h' || b.id === 'gemini-5h'));
          const wk = parseBucket(buckets.find((b) => b.window === 'weekly' || b.id === 'gemini-weekly'));
          if (fh || wk) {
            const fresh = { fh, wk, t: Date.now() };
            saveGeminiCache(fresh);
            return resolve({ ...fresh, live: true });
          }
        } catch {}
      }
      const cached = loadGeminiCache();
      resolve(cached ? { ...cached, live: false } : null);
    });
  });
}
ipcMain.handle('bar-extras', async () => {
  let mouse = null, gemini = null;
  try { mouse = mouseBattery(); } catch (e) { log('mouse', e.message); }
  try { gemini = await geminiUsage(); } catch (e) { log('gemini', e.message); }
  return { mouse, gemini, now: Date.now() };
});

// ---------------- Utilidades del sistema ----------------
function run(cmd, args) { return new Promise((r) => execFile(cmd, args, { windowsHide: true }, (e, out) => r(e ? '' : out))); }

async function powerPlans() {
  const out = await run('powercfg', ['/list']);
  const plans = [];
  for (const line of out.split(/\r?\n/)) {
    const m = line.match(/([0-9a-f]{8}-[0-9a-f-]{27})\s+\((.+?)\)\s*(\*)?/i);
    if (m) plans.push({ guid: m[1], name: m[2], active: !!m[3] });
  }
  return plans;
}
const THEME_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize';
async function isLight() {
  const out = await run('reg', ['query', THEME_KEY, '/v', 'AppsUseLightTheme']);
  return /0x1/.test(out);
}

const iconCache = new Map();

ipcMain.handle('config', () => config);
// Guarda los iconos fijados en la barra sin tocar el resto de config.json.
ipcMain.handle('set-pins', (_e, pins) => {
  if (!Array.isArray(pins)) return config.barTrayPins;
  config.barTrayPins = pins.filter((p) => typeof p === 'string' && p.length < 120).slice(0, 40);
  const file = path.join(__dirname, 'config.json');
  try {
    let user = {}; try { user = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { if (fs.existsSync(file)) throw new Error('config.json tiene un error de formato: no se toca'); }
    user.barTrayPins = config.barTrayPins;
    fs.writeFileSync(file, JSON.stringify(user, null, 2));
  } catch (e) { log('no se pudo guardar config', e.message); }
  return config.barTrayPins;
});
ipcMain.on('shape', (_e, rects) => {
  if (!Array.isArray(rects) || !rects.length) return;
  const clean = rects.slice(0, 4).map((r) => ({ x: Math.max(0, Math.round(r.x)), y: Math.max(0, Math.round(r.y)), width: Math.max(1, Math.round(r.width)), height: Math.max(1, Math.round(r.height)) }));
  applyShape(clean);
});
ipcMain.on('hold', (_e, h) => { hold = !!h; });
ipcMain.on('panel-open', (_e, open) => { panelOpen = !!open; helperCmd({ cmd: 'clickwatch', on: panelOpen }); });
ipcMain.on('focusable', (_e, on) => setFocusable(!!on));
ipcMain.on('native', (_e, cmd) => helperCmd(cmd));
ipcMain.on('log', (_e, ...a) => log('ui', ...a));
ipcMain.on('tray-click', (_e, { key, button }) => {
  if (typeof key !== 'string' || !['left', 'right', 'double'].includes(button)) return;
  log('tray-click', key, button);
  // Windows solo deja traer una ventana al frente a quien está en primer plano o a sus procesos hijos.
  // El notch se activa un instante y el helper (hijo suyo) cede el primer plano a la app del icono;
  // si no, su menú no aparece delante o no se cierra al hacer clic fuera.
  const wasFocusable = win.isFocusable();
  if (!wasFocusable) setFocusableSafe(true);
  takeForeground();
  setTimeout(() => helperCmd({ cmd: 'trayclick', key, button }), 60);
  // Si el icono no abrió nada y el notch sigue delante, se devuelve el foco antes de soltarlo
  if (!wasFocusable) setTimeout(() => { if (!hold) releaseFocus(); }, 1500);
});

// ---------------- "Pregúntale a Gemini" (API directa de Gemini con streaming) ----------------
const ASK_SYSTEM = 'Respondes desde un notch de escritorio: en español, breve y directo (máx. ~120 palabras), sin tablas ni encabezados.';
let askHistory = [];
let askAbort = null;

function geminiApiKey() {
  if (config.geminiApiKey) return String(config.geminiApiKey).trim();
  const prov = Array.isArray(config.aiProviders) && config.aiProviders.find((p) => p && p.id === 'gemini');
  if (prov && prov.apiKey) return String(prov.apiKey).trim();
  return String(process.env.GEMINI_API_KEY || '').trim();
}
function geminiModelId() {
  if (config.geminiModel) return String(config.geminiModel).trim();
  const prov = Array.isArray(config.aiProviders) && config.aiProviders.find((p) => p && p.id === 'gemini');
  if (prov && prov.model) return String(prov.model).trim();
  return 'gemini-4-hydrogen';
}
function geminiModelLabel(id) {
  return String(id || 'gemini-4-hydrogen')
    .replace(/^models\//, '')
    .split('-')
    .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : ''))
    .join(' ');
}

ipcMain.handle('ai-ask', async (_e, { question }) => {
  question = String(question || '').trim().slice(0, 4000);
  if (!question) return { ok: false, text: '' };
  const apiKey = geminiApiKey();
  if (!apiKey) return { ok: false, text: 'Falta la clave de API de Gemini en config.json (geminiApiKey o aiProviders).' };
  const model = geminiModelId().replace(/^models\//, '');
  const label = geminiModelLabel(model);
  const thinking = String(config.geminiThinking || 'low').trim().toLowerCase();
  if (askAbort) { try { askAbort.abort(); } catch {} }
  const ac = askAbort = new AbortController();
  const timer = setTimeout(() => ac.abort(), 60e3);
  const contents = [...askHistory, { role: 'user', parts: [{ text: question }] }];
  const generationConfig = { maxOutputTokens: 1024 };
  if (['low', 'medium', 'high', 'xhigh'].includes(thinking)) generationConfig.thinkingConfig = { thinkingLevel: thinking };
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse&key=${encodeURIComponent(apiKey)}`;
  log('ai-ask', model, question.length, 'caracteres', askHistory.length ? `(turno ${askHistory.length / 2 + 1})` : '(nueva)');
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: ASK_SYSTEM }] },
        contents,
        generationConfig,
      }),
      signal: ac.signal,
    });
    if (!res.ok) {
      let msg = `Gemini devolvió HTTP ${res.status}`;
      try { const j = await res.json(); if (j && j.error && j.error.message) msg = j.error.message; } catch {}
      log('ai-ask error', res.status, msg.slice(0, 200));
      return { ok: false, model: label, text: msg.slice(0, 500) };
    }
    let out = '', buf = '';
    const reader = res.body.getReader();
    const dec = new TextDecoder('utf-8');
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        try {
          const j = JSON.parse(payload);
          const parts = j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts;
          if (!Array.isArray(parts)) continue;
          let added = false;
          for (const p of parts) {
            if (p && !p.thought && typeof p.text === 'string' && p.text) { out += p.text; added = true; }
          }
          if (added) send('ai-ask-chunk', out);
        } catch {}
      }
    }
    const text = out.trim();
    if (!text) return { ok: false, model: label, text: 'Gemini no devolvió texto.' };
    askHistory.push({ role: 'user', parts: [{ text: question }] }, { role: 'model', parts: [{ text }] });
    if (askHistory.length > 20) askHistory = askHistory.slice(-20);
    log('ai-ask fin', model, text.length);
    return { ok: true, model: label, text };
  } catch (e) {
    const aborted = ac.signal.aborted;
    log('ai-ask fallo', aborted ? 'abortado' : e.message);
    return { ok: false, model: label, text: aborted ? 'Petición cancelada o agotó el tiempo de espera.' : e.message };
  } finally {
    clearTimeout(timer);
    if (askAbort === ac) askAbort = null;
  }
});

ipcMain.handle('ai-ask-reset', () => {
  if (askAbort) { try { askAbort.abort(); } catch {} askAbort = null; }
  askHistory = [];
  return true;
});

// ---------------- IA Local (llama-server / Qwen4) ----------------
let llamaProc = null;
let llamaWanted = false;
let llamaError = '';
let llamaPrev = null;
let llamaSlotPrev = null;
let llamaLast = { prefillTokS: 0, genTokS: 0, promptTok: 0, genTok: 0, reusedTok: 0 };
const llamaHist = { prefill: new Array(24).fill(0), gen: new Array(24).fill(0) };

function localAiCfg() {
  const c = config.localAi || {};
  const models = Array.isArray(c.models) ? c.models.filter((m) => m && m.id && m.name) : [];
  const selected = (models.find((m) => m.id === c.selected) || models[0] || {}).id || '';
  return {
    host: c.host || '127.0.0.1',
    port: Number(c.port) || 8080,
    serverExe: c.serverExe || path.join(process.env.LOCALAPPDATA || '', 'Programs', 'llama-cpp', 'llama-server.exe'),
    selected,
    models,
  };
}
function saveLocalAiSelected(id) {
  config.localAi = { ...(config.localAi || {}), selected: id };
  const file = path.join(__dirname, 'config.json');
  try {
    let user = {};
    try { user = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { if (fs.existsSync(file)) return; }
    user.localAi = { ...(user.localAi || {}), selected: id };
    fs.writeFileSync(file, JSON.stringify(user, null, 2));
  } catch (e) { log('localAi config', e.message); }
}
function httpGetLocal(host, port, pathname, timeout = 1200) {
  return new Promise((resolve) => {
    const req = http.request({ host, port, path: pathname, method: 'GET', timeout }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode || 0, body: data }));
    });
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.on('error', () => resolve(null));
    req.end();
  });
}
function parseProm(txt) {
  const out = {};
  for (const line of String(txt || '').split(/\r?\n/)) {
    if (!line || line[0] === '#') continue;
    const m = line.match(/^([a-zA-Z0-9_:]+)(?:\{[^}]*\})?\s+([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)/);
    if (m) out[m[1]] = (out[m[1]] || 0) + Number(m[2]);
  }
  return out;
}
let gpuCache = { t: 0, data: null };
function readGpuVram() {
  if (Date.now() - gpuCache.t < 1500) return Promise.resolve(gpuCache.data);
  return new Promise((resolve) => {
    execFile('nvidia-smi', ['--query-gpu=name,utilization.gpu,temperature.gpu,memory.used,memory.total', '--format=csv,noheader,nounits'], { windowsHide: true, timeout: 1500 }, (err, out) => {
      if (err || !out) return resolve(gpuCache.data);
      const parts = String(out).trim().split('\n')[0].split(',').map((s) => s.trim());
      if (parts.length < 5) return resolve(gpuCache.data);
      const util = Number(parts[1]), temp = Number(parts[2]), used = Number(parts[3]), total = Number(parts[4]);
      if (!Number.isFinite(used)) return resolve(gpuCache.data);
      const data = {
        name: parts[0],
        util: Number.isFinite(util) ? Math.round(util) : null,
        temp: Number.isFinite(temp) ? Math.round(temp) : null,
        usedGb: Math.round((used / 1024) * 10) / 10,
        totalGb: Math.round((total / 1024) * 10) / 10,
      };
      gpuCache = { t: Date.now(), data };
      resolve(data);
    });
  });
}
async function getLocalAiStatus() {
  const cfg = localAiCfg();
  const [health, gpu] = await Promise.all([
    httpGetLocal(cfg.host, cfg.port, '/health', 900),
    readGpuVram(),
  ]);
  let state = 'unloaded';
  if (health) {
    if (health.status === 200) state = 'loaded';
    else if (health.status === 503) state = 'loading';
    else state = 'loaded';
  } else if (llamaProc) {
    state = 'loading';
  } else if (llamaError) {
    state = 'error';
  }

  let prefillTokS = 0, genTokS = 0, promptTok = 0, genTok = 0, reusedTok = 0, activeModelName = '', processing = false;
  if (state === 'loaded') {
    const [metRes, slotRes, modRes] = await Promise.all([
      httpGetLocal(cfg.host, cfg.port, '/metrics', 900),
      httpGetLocal(cfg.host, cfg.port, '/slots', 900),
      httpGetLocal(cfg.host, cfg.port, '/v1/models', 900),
    ]);
    if (modRes && modRes.status === 200) {
      try {
        const mj = JSON.parse(modRes.body);
        const mid = mj.data && mj.data[0] && mj.data[0].id;
        if (mid) activeModelName = path.basename(String(mid)).replace(/\.gguf$/i, '');
      } catch {}
    }
    if (metRes && metRes.status === 200) {
      const m = parseProm(metRes.body);
      promptTok = Math.round(m['llamacpp:prompt_tokens_total'] || 0);
      genTok = Math.round(m['llamacpp:predicted_tokens_total'] || 0);
      const pSec = m['llamacpp:prompt_seconds_total'] || 0;
      const gSec = m['llamacpp:predicted_seconds_total'] || 0;
      const instP = m['llamacpp:prompt_tokens_seconds'] || 0;
      const instG = m['llamacpp:tokens_predicted_seconds'] || 0;
      if (llamaPrev) {
        const dp = promptTok - llamaPrev.promptTok;
        const dps = pSec - llamaPrev.pSec;
        const dg = genTok - llamaPrev.genTok;
        const dgs = gSec - llamaPrev.gSec;
        prefillTokS = dps > 0.01 && dp > 0 ? dp / dps : (instP || (pSec > 0 ? promptTok / pSec : 0));
        genTokS = dgs > 0.01 && dg > 0 ? dg / dgs : (instG || (gSec > 0 ? genTok / gSec : 0));
      } else {
        prefillTokS = instP || (pSec > 0 ? promptTok / pSec : 0);
        genTokS = instG || (gSec > 0 ? genTok / gSec : 0);
      }
      llamaPrev = { promptTok, pSec, genTok, gSec };
    }
    if (slotRes && slotRes.status === 200) {
      try {
        const slots = JSON.parse(slotRes.body);
        if (Array.isArray(slots) && slots.length) {
          const sl = slots.find((x) => x && x.is_processing) || slots[0];
          processing = !!sl.is_processing;
          const nt = (sl && sl.next_token && sl.next_token[0]) || {};
          const slotP = Number(sl.n_prompt_tokens || 0);
          const slotProc = Number(sl.n_prompt_tokens_processed || 0);
          const slotCache = Number(sl.n_prompt_tokens_cache || 0);
          const slotDec = Number(nt.n_decoded || 0);
          if (!promptTok && slotP) promptTok = slotP;
          if (slotCache) reusedTok = slotCache;
          if (!genTok && slotDec) genTok = slotDec;
          const nowMs = Date.now();
          if (llamaSlotPrev && llamaSlotPrev.task === sl.id_task) {
            const dt = (nowMs - llamaSlotPrev.t) / 1000;
            if (dt > 0.15) {
              const dProc = slotProc - llamaSlotPrev.proc;
              const dDec = slotDec - llamaSlotPrev.dec;
              if (!prefillTokS && dProc > 0) prefillTokS = dProc / dt;
              if (!genTokS && dDec > 0) genTokS = dDec / dt;
            }
          }
          llamaSlotPrev = { task: sl.id_task, proc: slotProc, dec: slotDec, t: nowMs };
          if (sl.timings) {
            if (!prefillTokS && sl.timings.prompt_per_second) prefillTokS = sl.timings.prompt_per_second;
            if (!genTokS && sl.timings.predicted_per_second) genTokS = sl.timings.predicted_per_second;
          }
        }
      } catch {}
    }
    if (prefillTokS > 0) llamaLast.prefillTokS = prefillTokS;
    if (genTokS > 0) llamaLast.genTokS = genTokS;
    if (promptTok > 0) llamaLast.promptTok = promptTok;
    if (reusedTok > 0) llamaLast.reusedTok = reusedTok;
    if (genTok > 0) llamaLast.genTok = genTok;
    if (!prefillTokS && !processing && llamaLast.prefillTokS) prefillTokS = llamaLast.prefillTokS;
    if (!genTokS && !processing && llamaLast.genTokS) genTokS = llamaLast.genTokS;
    if (!promptTok && llamaLast.promptTok) promptTok = llamaLast.promptTok;
    if (!reusedTok && llamaLast.reusedTok) reusedTok = llamaLast.reusedTok;
    if (!genTok && llamaLast.genTok) genTok = llamaLast.genTok;

    llamaHist.prefill.push(Math.round((processing ? prefillTokS : 0) * 10) / 10);
    llamaHist.gen.push(Math.round((processing ? genTokS : 0) * 10) / 10);
    if (llamaHist.prefill.length > 24) llamaHist.prefill.shift();
    if (llamaHist.gen.length > 24) llamaHist.gen.shift();
  } else if (state === 'unloaded') {
    llamaPrev = null;
    llamaSlotPrev = null;
    llamaLast = { prefillTokS: 0, genTokS: 0, promptTok: 0, genTok: 0, reusedTok: 0 };
  }

  const sel = cfg.models.find((m) => m.id === cfg.selected) || null;
  return {
    state,
    error: state === 'error' ? llamaError : '',
    selected: cfg.selected,
    models: cfg.models.map((m) => ({ id: m.id, name: m.name, exists: !!(m.model && fs.existsSync(m.model)) })),
    activeName: (sel && sel.name) || activeModelName || 'Qwen4',
    apiDisplay: `${cfg.host}:${cfg.port}/v1`,
    apiUrl: `http://${cfg.host}:${cfg.port}/v1`,
    gpu,
    prefill: {
      tokS: Math.round(prefillTokS * 10) / 10,
      total: promptTok,
      reused: reusedTok,
      history: llamaHist.prefill,
    },
    gen: {
      tokS: Math.round(genTokS * 10) / 10,
      total: genTok,
      history: llamaHist.gen,
    },
  };
}
function stopLocalAi(onlyExternal = false) {
  llamaWanted = false;
  llamaError = '';
  llamaPrev = null;
  llamaSlotPrev = null;
  const p = llamaProc;
  if (!onlyExternal) {
    llamaProc = null;
    if (p && !p.killed) { try { p.kill(); } catch {} }
  }
  const cfg = localAiCfg();
  const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  try {
    execFileSync(ps, ['-NoProfile', '-Command', `Get-CimInstance Win32_Process -Filter "Name='llama-server.exe'" | Where-Object { $_.CommandLine -like '*${cfg.port}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`], { windowsHide: true, timeout: 3000 });
  } catch {}
}
function startLocalAi(modelId) {
  const cfg = localAiCfg();
  if (modelId) {
    saveLocalAiSelected(modelId);
    cfg.selected = modelId;
  }
  const m = cfg.models.find((x) => x.id === cfg.selected) || cfg.models[0];
  if (!m || !m.model) { llamaError = 'No hay ningún modelo configurado en localAi.models.'; return getLocalAiStatus(); }
  if (!fs.existsSync(m.model)) { llamaError = `No encuentro el GGUF: ${m.model}`; return getLocalAiStatus(); }
  if (!fs.existsSync(cfg.serverExe)) { llamaError = `No encuentro llama-server.exe en ${cfg.serverExe}`; return getLocalAiStatus(); }
  stopLocalAi();
  llamaWanted = true;
  llamaError = '';
  llamaHist.prefill.fill(0);
  llamaHist.gen.fill(0);
  const args = [
    '-m', m.model,
    '--host', cfg.host,
    '--port', String(cfg.port),
    '--metrics',
    '--slots',
    ...(m.draft && fs.existsSync(m.draft) ? ['--model-draft', m.draft] : []),
    ...(Array.isArray(m.args) ? m.args.map(String) : []),
  ];
  log('local-ai arranca', m.name, cfg.port);
  const p = llamaProc = spawn(cfg.serverExe, args, { cwd: path.dirname(cfg.serverExe), windowsHide: true });
  let errTail = '';
  p.stderr.on('data', (d) => { errTail = (errTail + d.toString()).slice(-800); });
  p.on('error', (e) => {
    if (llamaProc === p) llamaProc = null;
    llamaError = e.message;
    log('local-ai error', e.message);
  });
  p.on('exit', (code) => {
    if (llamaProc === p) llamaProc = null;
    if (llamaWanted && code !== 0 && code !== null) {
      llamaError = errTail.trim().split(/\r?\n/).pop() || `llama-server salió con código ${code}`;
      log('local-ai salió', code, llamaError);
    }
    llamaWanted = false;
  });
  return getLocalAiStatus();
}
ipcMain.handle('local-ai-status', () => getLocalAiStatus());
ipcMain.handle('local-ai-start', (_e, modelId) => startLocalAi(modelId));
ipcMain.handle('local-ai-stop', () => { stopLocalAi(); return getLocalAiStatus(); });
ipcMain.handle('local-ai-select', async (_e, modelId) => {
  saveLocalAiSelected(modelId);
  const st = await getLocalAiStatus();
  if (st.state === 'loaded' || st.state === 'loading') return startLocalAi(modelId);
  return st;
});
ipcMain.handle('local-ai-copy', () => {
  const cfg = localAiCfg();
  clipboard.writeText(`http://${cfg.host}:${cfg.port}/v1`);
  return true;
});
// Monitor ligero en segundo plano: registra tok/s y sparklines mientras Qwen4 responde en T3 Code
// incluso con el panel del notch cerrado, para tener los datos listos al abrir Alt+Q.
let llamaTick = 0;
setInterval(async () => {
  llamaTick++;
  if (!panelOpen && llamaTick % 3 !== 0 && !llamaSlotPrev) return;
  try {
    const cfg = localAiCfg();
    const h = await httpGetLocal(cfg.host, cfg.port, '/health', 600);
    if (h && h.status === 200) await getLocalAiStatus();
  } catch {}
}, 1000);
ipcMain.handle('open-folder', (_e, i) => { const f = config.folders[i]; if (f) shell.openPath(expand(f.path)); });
ipcMain.handle('open-uri', (_e, uri) => {
  const allowed = /^(ms-settings:|ms-screenclip:)/;
  if (allowed.test(uri)) shell.openExternal(uri);
});
ipcMain.handle('open-home', () => shell.openExternal(config.homeServer));
function launchApp(what) {
  const apps = { taskmgr: ['taskmgr.exe', []], terminal: ['wt.exe', []], explorer: ['explorer.exe', []] };
  const a = apps[what]; if (a) spawn(a[0], a[1], { detached: true, stdio: 'ignore', shell: true }).unref();
}
ipcMain.handle('launch', (_e, what) => launchApp(what));
ipcMain.handle('power', (_e, action) => {
  const cmds = {
    lock: ['rundll32.exe', ['user32.dll,LockWorkStation']],
    sleep: ['rundll32.exe', ['powrprof.dll,SetSuspendState', '0,1,0']],
    signout: ['shutdown', ['/l']],
    restart: ['shutdown', ['/r', '/t', '0']],
    shutdown: ['shutdown', ['/s', '/t', '0']],
  };
  const c = cmds[action]; if (c) execFile(c[0], c[1], { windowsHide: true });
});
ipcMain.handle('power-plans', powerPlans);
ipcMain.handle('power-plan-set', async (_e, guid) => { if (/^[0-9a-f-]{36}$/i.test(guid)) await run('powercfg', ['/setactive', guid]); return powerPlans(); });
ipcMain.handle('theme-get', isLight);
ipcMain.handle('theme-toggle', async () => {
  const v = (await isLight()) ? '0' : '1';
  await run('reg', ['add', THEME_KEY, '/v', 'AppsUseLightTheme', '/t', 'REG_DWORD', '/d', v, '/f']);
  await run('reg', ['add', THEME_KEY, '/v', 'SystemUsesLightTheme', '/t', 'REG_DWORD', '/d', v, '/f']);
  return v === '1';
});
ipcMain.handle('file-icon', async (_e, exe) => {
  if (!exe) return null;
  if (iconCache.has(exe)) return iconCache.get(exe);
  try { const img = await app.getFileIcon(exe, { size: 'small' }); const url = img.toDataURL(); iconCache.set(exe, url); return url; }
  catch { iconCache.set(exe, null); return null; }
});
ipcMain.on('context-menu', () => {
  // Un menú de Windows solo se cierra al hacer clic fuera si su ventana está en primer plano,
  // y la del notch no acepta foco: se lo damos mientras el menú está abierto.
  const wasFocusable = win.isFocusable();
  if (!wasFocusable) setFocusableSafe(true);
  takeForeground();
  Menu.buildFromTemplate([
    { label: 'Administrador de tareas', click: () => { handForegroundToLaunch(); launchApp('taskmgr'); } },
    { type: 'separator' },
    { label: 'Recargar notch', click: () => win.reload() },
    { label: 'Herramientas de desarrollo', click: () => win.webContents.openDevTools({ mode: 'detach' }) },
    { label: 'Abrir config.json', click: () => shell.openPath(path.join(__dirname, 'config.json')) },
    { type: 'separator' },
    { label: 'Salir', click: () => { app.isQuitting = true; app.quit(); } },
  ]).popup({ window: win, callback: () => { if (!wasFocusable && !hold) setFocusable(false); } }); // si se lanzó algo, espera a que salga delante
});

// ---------------- Arranque ----------------
app.on('second-instance', () => send('expand', true));
// ---------------- Buscador (atajo global) ----------------
// Apps del menú Inicio (escritorio y Store, con icono) y archivos del índice de Windows Search vienen de
// native/search.ps1; los juegos de Steam se leen aquí de sus manifiestos.
let searcher = null, searchBuf = '', searchSeq = 0;
const searchWaiters = new Map();
const launcherIndex = { apps: [], games: [] };
const userFile = (n) => path.join(app.getPath('userData'), n);
let usage = {};
try { usage = JSON.parse(fs.readFileSync(userFile('launcher-usage.json'), 'utf8')); } catch {}
try { launcherIndex.apps = JSON.parse(fs.readFileSync(userFile('launcher-apps.json'), 'utf8')); } catch {}

function startSearcher() {
  const exe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  searcher = spawn(exe, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'native', 'search.ps1')], { windowsHide: true });
  searcher.stdout.setEncoding('utf8');
  searcher.stdout.on('data', (d) => {
    searchBuf += d;
    let i;
    while ((i = searchBuf.indexOf('\n')) >= 0) {
      const line = searchBuf.slice(0, i).trim(); searchBuf = searchBuf.slice(i + 1);
      let msg; try { msg = JSON.parse(line); } catch { continue; }
      if (msg.type === 'apps' && Array.isArray(msg.list) && msg.list.length) {
        launcherIndex.apps = msg.list;
        fs.writeFile(userFile('launcher-apps.json'), JSON.stringify(msg.list), () => {});
        log('buscador:', msg.list.length, 'apps,', launcherIndex.games.length, 'juegos');
        send('launcher-index', launcherIndex);
      } else if (msg.type === 'files') {
        const w = searchWaiters.get(msg.id);
        if (w) { searchWaiters.delete(msg.id); w(Array.isArray(msg.list) ? msg.list : []); }
      }
    }
  });
  searcher.on('exit', () => { searcher = null; searchBuf = ''; for (const w of searchWaiters.values()) w([]); searchWaiters.clear(); });
}
// El proceso del buscador (~80 MB) solo vive mientras se usa: arranca al abrir el buscador y se cierra
// tras 3 minutos sin peticiones.
let searcherIdle = 0;
function touchSearcher() {
  if (!searcher) startSearcher();
  clearTimeout(searcherIdle);
  searcherIdle = setTimeout(() => { if (searcher && !searchWaiters.size) { try { searcher.stdin.end(); } catch {} } }, 3 * 60 * 1000);
}
function searchCmd(o) {
  touchSearcher();
  try { searcher.stdin.write(JSON.stringify(o) + '\n'); } catch {}
}

function steamGames() {
  const roots = new Set(['C:\\Program Files (x86)\\Steam']);
  try {
    const vdf = fs.readFileSync('C:\\Program Files (x86)\\Steam\\steamapps\\libraryfolders.vdf', 'utf8');
    for (const m of vdf.matchAll(/"path"\s+"([^"]+)"/g)) roots.add(m[1].replace(/\\\\/g, '\\'));
  } catch {}
  const cache = 'C:\\Program Files (x86)\\Steam\\appcache\\librarycache';
  const games = [];
  for (const r of roots) {
    let files = [];
    try { files = fs.readdirSync(path.join(r, 'steamapps')).filter((f) => /^appmanifest_\d+\.acf$/.test(f)); } catch { continue; }
    for (const f of files) {
      try {
        const t = fs.readFileSync(path.join(r, 'steamapps', f), 'utf8');
        const id = (t.match(/"appid"\s+"(\d+)"/) || [])[1]; const name = (t.match(/"name"\s+"([^"]+)"/) || [])[1];
        if (!id || !name || /redistributable|proton|steam linux runtime|steamworks/i.test(name)) continue;
        let icon = null;
        try {
          const ic = fs.readdirSync(path.join(cache, id)).find((x) => /^[0-9a-f]{40}\.jpg$/.test(x));
          if (ic) icon = require('url').pathToFileURL(path.join(cache, id, ic)).href;
        } catch {}
        games.push({ name, id, icon });
      } catch {}
    }
  }
  return games;
}
function refreshLauncherIndex() {
  launcherIndex.games = steamGames();
  searchCmd({ cmd: 'apps' });
}

ipcMain.handle('launcher-index', () => { touchSearcher(); return { ...launcherIndex, usage }; }); // se abre el buscador: ir arrancando
ipcMain.handle('launcher-files', (_e, q) => new Promise((resolve) => {
  q = String(q || '').trim().slice(0, 100);
  if (q.length < 2) return resolve([]);
  const id = ++searchSeq;
  searchWaiters.set(id, resolve);
  setTimeout(() => { if (searchWaiters.delete(id)) resolve([]); }, 4000);
  searchCmd({ cmd: 'files', q, id });
}));
ipcMain.handle('launcher-open', (_e, it) => {
  if (!it || typeof it !== 'object') return false;
  const key = `${it.type}:${it.id || it.path}`;
  usage[key] = (usage[key] || 0) + 1;
  fs.writeFile(userFile('launcher-usage.json'), JSON.stringify(usage), () => {});
  log('buscador abre', key);
  handForegroundToLaunch();
  if (it.type === 'app' && typeof it.id === 'string') {
    spawn('explorer.exe', [`shell:AppsFolder\\${it.id}`], { detached: true, stdio: 'ignore' }).unref();
  } else if (it.type === 'game' && /^\d+$/.test(String(it.id))) {
    shell.openExternal(`steam://rungameid/${it.id}`);
  } else if (it.type === 'file' && typeof it.path === 'string') {
    shell.openPath(it.path);
  } else return false;
  return true;
});
ipcMain.handle('launcher-reveal', (_e, p) => { if (typeof p === 'string') { handForegroundToLaunch(); shell.showItemInFolder(p); } });

function registerLauncherHotkey() {
  const key = config.launcherHotkey || 'Alt+S';
  try {
    const ok = globalShortcut.register(key, () => {
      if (hiddenForFullscreen) return; // jugando: ni se abre ni roba el foco
      send('launcher');
    });
    log('atajo del buscador', key, ok ? 'activo' : 'NO DISPONIBLE (lo usa otra app)');
  } catch (e) { log('atajo del buscador no válido:', key, e.message); }
  // Atajo para preguntar a Gemini: abre la pestaña de Gemini con el cursor en el cuadro de pregunta
  const ask = config.askHotkey;
  if (ask && ask !== key) {
    try {
      const ok = globalShortcut.register(ask, () => { if (!hiddenForFullscreen) send('ask-hotkey'); });
      log('atajo de la IA', ask, ok ? 'activo' : 'NO DISPONIBLE (lo usa otra app)');
    } catch (e) { log('atajo de la IA no válido:', ask, e.message); }
  }
}

app.whenReady().then(() => {
  // Captura de audio del sistema (loopback) para el visualizador.
  session.defaultSession.setDisplayMediaRequestHandler((_req, cb) => {
    desktopCapturer.getSources({ types: ['screen'] }).then((s) => cb({ video: s[0], audio: 'loopback' })).catch(() => cb({}));
  });
  createWindow();
  startHelper();
  setTimeout(startNativeExtras, 4000);
  registerLauncherHotkey();
  setTimeout(refreshLauncherIndex, 8000);
  setInterval(refreshLauncherIndex, 30 * 60 * 1000);
});
app.on('will-quit', () => { globalShortcut.unregisterAll(); if (searcher) searcher.stdin.end(); });
app.on('before-quit', () => {
  app.isQuitting = true;
  if (askAbort) { try { askAbort.abort(); } catch {} }
  if (llamaProc) { try { llamaProc.kill(); } catch {} llamaProc = null; }
  if (helper) { helperCmd({ cmd: 'appbar', on: false }); helper.stdin.end(); }
});
app.on('window-all-closed', () => app.quit());
