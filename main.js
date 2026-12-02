const { app, BrowserWindow, globalShortcut, desktopCapturer, screen, ipcMain, systemPreferences, safeStorage, session, dialog, clipboard, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

// ---------- 透明度 ----------
const OPACITY_LEVELS = [1.0, 0.85, 0.7, 0.55, 0.4];
let opacityIndex = 0;

// ---------- 窗口状态持久化 ----------
function windowStateFile() {
  return path.join(app.getPath('userData'), 'window-state.json');
}

function loadWindowState() {
  try {
    const st = JSON.parse(fs.readFileSync(windowStateFile(), 'utf8'));
    if (typeof st.width === 'number' && typeof st.height === 'number') return st;
  } catch { }
  return null;
}

function saveWindowStateNow() {
  if (!win || win.isDestroyed()) return;
  try {
    const state = { ...win.getBounds(), opacity: win.getOpacity() };
    fs.writeFileSync(windowStateFile(), JSON.stringify(state), 'utf8');
  } catch { }
}

let windowStateTimer = null;
function scheduleSaveWindowState() {
  if (windowStateTimer) clearTimeout(windowStateTimer);
  windowStateTimer = setTimeout(saveWindowStateNow, 400);
}

let win;
let clickThrough = false;
let protectedOn = true;
const { createScreenReader, createOcrEngine } = require('./ocr');
const { createConfigStore, defaults } = require('./config');
const engine = createOcrEngine();
const reader = createScreenReader(async () => engine.recognize(await captureScreenPng()), sendToRenderer);
const shortcutFailures = [];
let configStore;
let configWarning = '';

const { createLanShare } = require('./lan');
const { preferences, searchWeb, messagesFor, readAnswer } = require('./interview');
const { createLibrary, registerLibraryIpc } = require('./library');
const { registerVoice } = require('./voice');
let library, options;
let displayId = '';
let activeQuestion;
let voiceService;
async function remoteQuestion(params, signal) {
  signal?.throwIfAborted();
  const result = await runLlm({ ...params, remoteSignal: signal });
  if (!result.ok) throw new Error(result.error);
}
const share = createLanShare({
  onCapture: signal => remoteQuestion({ mode: 'vision' }, signal),
  onQuestion: (text, signal) => remoteQuestion({ text }, signal),
  onAudio: async (upload, signal) => {
    const text = await voiceService.transcribeUpload(upload, signal);
    if (!text.trim()) throw new Error('未识别到语音');
    return remoteQuestion({ text }, signal);
  },
  onImage: ({ buffer, mimeType }, signal) => remoteQuestion({
    mode: 'vision', suppliedImage: 'data:' + mimeType + ';base64,' + buffer.toString('base64')
  }, signal)
});

async function captureScreenPng() {
  const display = displayId ? screen.getAllDisplays().find(d => String(d.id) === displayId) : screen.getPrimaryDisplay();
  if (!display) throw new Error('所选显示器已断开，请重新选择');
  const physical = {
    width: Math.round(display.size.width * display.scaleFactor),
    height: Math.round(display.size.height * display.scaleFactor)
  };
  let sources;
  try {
    sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: physical, fetchWindowIcons: false });
  } catch (error) {
    if (process.platform === 'darwin') {
      const access = systemPreferences.getMediaAccessStatus('screen');
      if (access === 'restricted') throw new Error('设备策略限制了屏幕录制，请联系管理员。');
      if (access === 'denied' || access === 'not-determined') {
        const name = app.isPackaged ? app.getName() : 'Electron';
        throw new Error(`请在「系统设置 → 隐私与安全性 → 屏幕与系统音频录制」允许 ${name}，然后重启应用。`);
      }
    }
    throw error;
  }
  const src = sources.find(s => String(s.display_id) === String(display.id)) ||
    (sources.length === 1 && screen.getAllDisplays().length === 1 ? sources[0] : null);
  if (!src || src.thumbnail.isEmpty()) throw new Error('无法截取所选显示器，请检查显示器和录屏权限。');
  return src.thumbnail.toPNG();
}

function sendToRenderer(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

ipcMain.handle('ui:info', () => ({
  platform: process.platform, shortcutFailures, configWarning
}));
ipcMain.handle('config:get', () => configStore.get());
ipcMain.handle('config:save', async (_event, cfg) => {
  try {
    await configStore.save(cfg);
    configWarning = '';
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error.message, field: error.field };
  }
});
ipcMain.handle('llm:selection', (_e, selection) => runLlm({ selection }));
ipcMain.handle('interview:ask', (_e, text, mode = 'interview') => runLlm({ text, mode }));
ipcMain.handle('interview:cameraSettings', () => {
  if (process.platform === 'win32') return shell.openExternal('ms-settings:camera');
});
ipcMain.handle('interview:ocr', () => reader.read());
ipcMain.handle('interview:cancel', () => activeQuestion?.abort());
ipcMain.handle('interview:get', () => ({
  options: options.get(), displayId, displays: screen.getAllDisplays().map(d => ({
    id: String(d.id), label: d.label || d.size.width + ' × ' + d.size.height
  }))
}));
ipcMain.handle('interview:settings', (_e, values, display) => {
  const updated = options.save({ ...values, displayId: String(display || '') });
  displayId = updated.displayId;
  return updated;
});
ipcMain.handle('lan:info', () => share.info());
ipcMain.handle('lan:start', (_e, allowCapture, allowInput) => share.start({ allowCapture: allowCapture === true, allowInput: allowInput === true }));
ipcMain.handle('lan:stop', () => share.stop());
ipcMain.handle('lan:permission', (_e, value) => share.setAllowCapture(value === true));
ipcMain.handle('lan:input', (_e, value) => share.setAllowInput(value === true));
ipcMain.handle('lan:control', (_e, action) => share.control(action));
ipcMain.handle('lan:copy', (_e, url) => {
  if (share.info().urls.includes(url)) clipboard.writeText(url);
});

async function runLlm({ selection, text, mode = 'interview', suppliedImage, remoteSignal } = {}) {
  if (activeQuestion) return { ok: false, error: '上一题仍在处理中，可先停止生成' };
  const controller = new AbortController();
  activeQuestion = controller;
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(120000), ...(remoteSignal ? [remoteSignal] : [])]);
  const t0 = Date.now();
  let question = '';
  sendToRenderer('llm-status', { running: true, note: '正在准备题目…' });
  share.publish({ question: '', answer: '', status: '正在准备题目' });
  try {
    const prefs = options.get();
    let image;
    let counts = '';
    let review;
    if (mode === 'review') {
      review = library.reviewInput(text);
      question = '面试复盘';
    } else if (mode === 'vision') {
      question = suppliedImage ? '请解答副端提交的题图' : '请解答本次屏幕截图中的题目';
      image = suppliedImage || 'data:image/png;base64,' + (await captureScreenPng()).toString('base64');
    } else if (typeof text === 'string' && text.trim()) {
      const chars = Array.from(text.trim());
      question = chars.slice(0, 8000).join('');
      counts = Math.min(chars.length, 8000) + ' / ' + chars.length + ' 字符';
    } else {
      const input = await reader.forQuestion(selection);
      question = input.text;
      counts = (input.selected ? '选段 ' : '识别文字 ') + input.sent + ' / ' + input.total + ' 字符';
    }
    signal.throwIfAborted();
    const context = review || library.context(question);
    if (mode === 'prep') context.messages = [];
    const update = (answer) => {
      sendToRenderer('llm:chunk', { question, answer });
      share.publish({ question, answer, status: '正在回答' });
    };
    update('');
    sendToRenderer('llm-status', { running: true, note: mode === 'search' ? '正在检索网页…' : '正在回答…', counts });
    let answer;
    if (mode === 'interview' && prefs.strict && context.exactAnswer) {
      answer = context.exactAnswer;
    } else {
      const cfg = await configStore.forRequest();
      const sources = mode === 'search' ? await searchWeb(prefs.searchUrl, question, signal) : [];
      const body = {
        model: mode === 'vision' && prefs.visionModel ? prefs.visionModel : cfg.model,
        messages: messagesFor({ cfg, options: prefs, mode, library: context, question: review?.text || question, image, sources }),
        stream: prefs.stream
      };
      if (typeof cfg.temperature === 'number') body.temperature = cfg.temperature;
      if (cfg.thinking) body.thinking = cfg.thinking;
      const headers = { 'Content-Type': 'application/json' };
      if (cfg.apiKey) headers.Authorization = 'Bearer ' + cfg.apiKey;
      const resp = await fetch(cfg.baseUrl.replace(/\/+$/, '') + '/chat/completions', {
        method: 'POST', headers, body: JSON.stringify(body), signal, redirect: 'error'
      });
      answer = await readAnswer(resp, update);
      if (sources.length) answer += '\n\n参考来源\n' + sources.map((s,i) => (i + 1) + '. ' + s.title + '\n' + s.url).join('\n');
    }
    signal.throwIfAborted();
    let historyWarning = '';
    try {
      const saved = mode === 'prep' ? true : review ? library.saveReview(context.sessionId, answer) : library.record(context.sessionId, question, answer);
      if (saved === false) historyWarning = '当前会话已删除，本题未保存';
    }
    catch { historyWarning = '本题未保存到历史记录'; }
    const result = { ok: true, mode, question, answer, ms: Date.now() - t0, counts, historyWarning };
    share.publish({ question, answer, status: '已完成' });
    sendToRenderer('llm-result', result);
    return result;
  } catch (err) {
    const error = controller.signal.aborted ? '已停止生成' : String(err.message || err);
    share.publish({ question, answer: '', status: signal.aborted ? '生成已停止' : '请求失败，请查看主机提示' });
    sendToRenderer('llm-result', { ok: false, error });
    return { ok: false, error };
  } finally {
    activeQuestion = null;
    sendToRenderer('llm-status', { running: false });
  }
}

// ---------- 窗口 ----------
function createWindow() {
  const savedState = loadWindowState();
  const bounds = savedState
    ? { width: savedState.width, height: savedState.height, x: savedState.x, y: savedState.y }
    : { width: 680, height: 700 };

  win = new BrowserWindow({
    ...bounds,
    minWidth: 360,
    minHeight: 260,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    resizable: true,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload.js')
    }
  });

  win.setAlwaysOnTop(true, 'screen-saver');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });

  // 核心:截屏/录屏隐身
  // Windows → SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)
  // macOS   → NSWindow.sharingType = .none
  // Linux   → 空操作(不支持)
  win.setContentProtection(true);

  // 默认鼠标穿透:点击落到下方窗口
  win.setIgnoreMouseEvents(clickThrough, { forward: true });

  // 恢复上次的透明度
  const savedOpacity = savedState && typeof savedState.opacity === 'number' ? savedState.opacity : 1;
  const savedIdx = OPACITY_LEVELS.indexOf(savedOpacity);
  opacityIndex = savedIdx >= 0 ? savedIdx : 0;
  win.setOpacity(OPACITY_LEVELS[opacityIndex]);

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.loadFile('index.html');

  // 渲染层日志转发到终端，便于排查
  win.webContents.on('console-message', (event) => {
    console.log('[renderer]', event && event.message !== undefined ? event.message : '');
  });

  // 启动时不抢占焦点
  win.once('ready-to-show', () => {
    win.showInactive();
  });
  win.on('resize', scheduleSaveWindowState);
  win.on('move', scheduleSaveWindowState);

  function register(key, callback) {
    const accelerator = 'CommandOrControl+Shift+' + key;
    if (globalShortcut.register(accelerator, callback)) return;
    shortcutFailures.push((process.platform === 'darwin' ? '⌘' : 'Ctrl') + '+Shift+' + key);
    if (key === 'M') {
      clickThrough = false;
      win.setIgnoreMouseEvents(false);
    }
  }
  register('H', () => {
    win.isVisible() ? win.hide() : win.showInactive();
  });
  register('M', () => {
    clickThrough = !clickThrough;
    win.setIgnoreMouseEvents(clickThrough, { forward: true });
  });
  register('P', () => {
    protectedOn = !protectedOn;
    win.setContentProtection(protectedOn);
  });
  register('T', () => {
    opacityIndex = (opacityIndex + 1) % OPACITY_LEVELS.length;
    const v = OPACITY_LEVELS[opacityIndex];
    win.setOpacity(v);
    console.log(`[opacity] ${Math.round(v * 100)}%`);
    sendToRenderer('opacity', { value: v });
    scheduleSaveWindowState();
  });
  register('O', () => {
    reader.read();
  });
  register('J', () => {
    console.log('[scroll] answer page down');
    sendToRenderer('answer-scroll', { dir: 1 });
  });
  register('U', () => {
    console.log('[scroll] answer page up');
    sendToRenderer('answer-scroll', { dir: -1 });
  });
  register('I', () => { runLlm({ mode: 'vision' }); });
  register('L', () => {
    runLlm();
  });
  register('Y', () => {
    console.log('[settings] toggle via hotkey');
    sendToRenderer('settings-toggle', {});
  });
  register('Q', () => app.quit());
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // Reopening the app should recover a hidden or minimized overlay.
  app.on('second-instance', () => {
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });
  app.whenReady().then(async () => {
    const userDir = app.getPath('userData');
    const configDir = app.isPackaged ? userDir : __dirname;
    configStore = createConfigStore(path.join(configDir, 'llm-config.json'), path.join(userDir, 'credentials'), safeStorage);
    try { await configStore.get(); }
    catch (err) { configWarning = '配置读取失败：' + err.message; }
    library = createLibrary(userDir);
    options = preferences(userDir);
    displayId = options.get().displayId;
    registerLibraryIpc({ ipcMain, dialog, getWindow: () => win, library });
    voiceService = registerVoice({ ipcMain, app, safeStorage, session, desktopCapturer, getWindow: () => win, loadModelConfig: () => configStore.forRequest() });
    createWindow();
  });
}

app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => {
  activeQuestion?.abort();
  share.stop().catch(() => {});
  engine.close();
  globalShortcut.unregisterAll();
  saveWindowStateNow();
});
