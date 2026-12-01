const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const defaults = require('./llm-config.example.json');

function fieldError(field, message) {
  return Object.assign(new Error(message), { field });
}

function validate(cfg) {
  const baseUrl = typeof cfg?.baseUrl === 'string' ? cfg.baseUrl.trim() : '';
  let url;
  try { url = new URL(baseUrl); } catch {}
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password ||
      url.search || url.hash) throw fieldError('baseUrl', '请输入有效的 HTTP 或 HTTPS 接口地址');
  const model = typeof cfg.model === 'string' ? cfg.model.trim() : '';
  if (!model) throw fieldError('model', '模型名不能为空');
  const out = { baseUrl, model };
  if (cfg.systemPrompt?.trim()) out.systemPrompt = cfg.systemPrompt;
  if (cfg.temperature !== undefined) {
    if (!Number.isFinite(cfg.temperature) || cfg.temperature < 0 || cfg.temperature > 2)
      throw fieldError('temperature', 'temperature 必须在 0 到 2 之间');
    out.temperature = cfg.temperature;
  }
  if (cfg.thinking?.type) out.thinking = cfg.thinking;
  return out;
}

function atomicWrite(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temp, data, { flag: 'wx', mode: 0o600 });
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

function createConfigStore(file, secretDir, storage) {
  let tail = Promise.resolve();
  function serial(fn) {
    const task = tail.then(fn);
    tail = task.catch(() => {});
    return task;
  }
  function persist(cfg) {
    atomicWrite(file, JSON.stringify(cfg, null, 2) + '\n');
  }
  function secretFile(ref) {
    if (typeof ref !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(ref))
      throw new Error('密钥引用无效，请重新设置 API Key');
    return path.join(secretDir, ref);
  }
  async function commit(cfg, oldRef, replacement) {
    const out = { ...cfg };
    delete out.apiKey;
    delete out.keyRef;
    if (replacement === undefined && oldRef) out.keyRef = oldRef;
    if (replacement) {
      if (!(await storage.isAsyncEncryptionAvailable()) ||
          (process.platform === 'linux' && storage.getSelectedStorageBackend() === 'basic_text'))
        throw fieldError('apiKey', '系统密钥存储不可用，请解锁后重试');
      const encrypted = await storage.encryptStringAsync(replacement);
      const check = await storage.decryptStringAsync(encrypted);
      if (check.result !== replacement) throw new Error('系统密钥存储验证失败');
      out.keyRef = randomUUID();
      atomicWrite(secretFile(out.keyRef), encrypted);
    }
    try {
      persist(out);
    } catch (error) {
      if (out.keyRef && out.keyRef !== oldRef) fs.rmSync(secretFile(out.keyRef), { force: true });
      throw error;
    }
    if (oldRef && oldRef !== out.keyRef) {
      try { fs.rmSync(secretFile(oldRef), { force: true }); }
      catch { console.warn('旧加密密钥清理失败'); }
    }
    return out;
  }
  async function load() {
    if (!fs.existsSync(file)) { persist(defaults); return { ...defaults }; }
    let cfg;
    try { cfg = JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch { throw new Error('无法读取配置，请检查 llm-config.json 的 JSON 格式'); }
    if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) throw new Error('配置必须是 JSON 对象');
    if (Object.hasOwn(cfg, 'apiKey')) return commit(cfg, cfg.keyRef, cfg.apiKey?.trim() || undefined);
    return cfg;
  }
  return {
    get: () => serial(async () => {
      const { keyRef, ...cfg } = await load();
      return { ...cfg, hasApiKey: !!keyRef };
    }),
    save: cfg => serial(async () => {
      const out = validate(cfg);
      const previous = await load();
      let changedOrigin = true;
      try { changedOrigin = new URL(previous.baseUrl).origin !== new URL(out.baseUrl).origin; } catch {}
      const replacement = cfg.apiKey?.trim() || (cfg.removeApiKey || changedOrigin ? '' : undefined);
      await commit(out, previous.keyRef, replacement);
    }),
    forRequest: () => serial(async () => {
      const cfg = await load();
      const out = validate(cfg);
      if (cfg.keyRef) {
        try {
          const encrypted = fs.readFileSync(secretFile(cfg.keyRef));
          out.apiKey = (await storage.decryptStringAsync(encrypted)).result;
        } catch { throw fieldError('apiKey', '无法读取已保存的密钥，请在设置中替换或清除'); }
      }
      return out;
    })
  };
}
module.exports = { createConfigStore, defaults };
