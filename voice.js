const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createConfigStore } = require('./config');

function serviceUrl(base) {
  const url = new URL(base);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password ||
      url.search || url.hash) throw new Error('请输入 HTTP(S) 语音接口地址');
  return url.href.replace(/\/+$/, '');
}

function createVoiceStore(userDir, safeStorage) {
  const file = path.join(userDir, 'voice-config.json');
  const store = createConfigStore(file, path.join(userDir, 'voice-credentials'), safeStorage);
  // Keep transcription credentials separate even when the chat service uses the same host.
  let pending = Promise.resolve();
  function run(fn) {
    const next = pending.then(async () => {
      if (!fs.existsSync(file)) await store.save({ baseUrl: 'https://api.openai.com/v1', model: 'whisper-1' });
      return fn();
    });
    pending = next.catch(() => {});
    return next;
  }
  return {
    get: () => run(() => store.get()),
    forRequest: () => run(() => store.forRequest()),
    save: cfg => run(async () => {
      const baseUrl = serviceUrl(cfg.baseUrl);
      const old = await store.get();
      await store.save({
        baseUrl, model: cfg.model, apiKey: cfg.apiKey,
        removeApiKey: !!cfg.removeApiKey || baseUrl !== serviceUrl(old.baseUrl)
      });
    })
  };
}

async function transcribeAudio(data, cfg, request = fetch, signal) {
  if (!(data instanceof ArrayBuffer || ArrayBuffer.isView(data)) ||
      data.byteLength < 46 || data.byteLength > 6 * 1024 * 1024)
    throw new Error('无效的录音片段');
  const bytes = data instanceof ArrayBuffer ? Buffer.from(data) :
    Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE')
    throw new Error('语音片段必须是 WAV 数据');
  if (bytes.toString('ascii', 12, 16) !== 'fmt ' || bytes.readUInt32LE(16) !== 16 ||
      bytes.readUInt16LE(20) !== 1 || ![1, 2].includes(bytes.readUInt16LE(22)) ||
      bytes.readUInt16LE(34) !== 16 || bytes.readUInt32LE(24) < 8000 || bytes.readUInt32LE(24) > 96000 ||
      bytes.toString('ascii', 36, 40) !== 'data' || bytes.readUInt32LE(40) !== bytes.length - 44 ||
      bytes.readUInt32LE(4) + 8 !== bytes.length) throw new Error('需要有效的 16 位 PCM WAV 片段');
  const form = new FormData();
  form.set('model', cfg.model);
  form.set('file', new Blob([bytes], { type: 'audio/wav' }), 'speech.wav');
  const headers = cfg.apiKey ? { Authorization: 'Bearer ' + cfg.apiKey } : {};
  const response = await request(serviceUrl(cfg.baseUrl) + '/audio/transcriptions', {
    method: 'POST', headers, body: form, redirect: 'error', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(60000)]) : AbortSignal.timeout(60000)
  });
  if (!response.ok) throw new Error('语音服务返回 HTTP ' + response.status + '，请检查模型、接口和密钥');
  const result = await response.json();
  if (typeof result.text !== 'string') throw new Error('语音服务响应缺少 text');
  return result.text.trim();
}

function registerVoice({ ipcMain, app, safeStorage, session, desktopCapturer, getWindow }) {
  const store = createVoiceStore(app.getPath('userData'), safeStorage);
  const page = pathToFileURL(path.join(__dirname, 'index.html')).href;
  function ownFrame(frame) {
    const contents = getWindow?.()?.webContents;
    return contents && !contents.isDestroyed() && frame === contents.mainFrame && frame.url.split('#')[0] === page;
  }
  function handle(channel, handler) {
    ipcMain.handle(channel, (event, ...args) => {
      if (!ownFrame(event.senderFrame)) throw new Error('语音功能只能从主窗口使用');
      return handler(...args);
    });
  }
  handle('voice:get', async () => ({ ...await store.get(), loopback: process.platform === 'win32' }));
  handle('voice:save', async cfg => { await store.save(cfg); return true; });
  handle('voice:transcribe', async bytes => transcribeAudio(bytes, await store.forRequest()));
  if (process.platform === 'win32' && session && desktopCapturer) {
    session.defaultSession.setDisplayMediaRequestHandler(async (request, reply) => {
      if (!ownFrame(request.frame) || !request.userGesture || !request.audioRequested) return reply({});
      try {
        const screens = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
        if (!screens.length || !ownFrame(request.frame)) return reply({});
        reply({ video: screens[0], audio: 'loopback' });
      } catch { reply({}); }
    });
  }
  return {
    async transcribeUpload({ buffer, mimeType }, signal) {
      if (!/^audio\/(?:wav|wave|x-wav)(?:;|$)/i.test(mimeType || ''))
        throw new Error('手机录音需为 WAV');
      signal?.throwIfAborted();
      return transcribeAudio(buffer, await store.forRequest(), fetch, signal);
    }
  };
}

module.exports = { registerVoice, createVoiceStore, transcribeAudio };
