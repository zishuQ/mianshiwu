const path = require('node:path');
const { Worker } = require('node:worker_threads');
// Node worker threads need physical paths to their script, WASM and language data.
const workerDir = path.basename(__dirname) === 'app.asar' ? __dirname + '.unpacked' : __dirname;

function createOcrEngine(langPath = path.join(workerDir, 'tessdata')) {
  let session;
  function close(reason = new Error('OCR 已关闭')) {
    if (!session) return;
    const old = session;
    session = null;
    old.ready.reject(reason);
    old.job?.reject(reason);
    return old.worker.terminate();
  }
  function start() {
    if (session) return session;
    const worker = new Worker(path.join(workerDir, 'ocr-worker.js'), { workerData: { langPath } });
    const current = { worker, ready: Promise.withResolvers(), job: null };
    session = current;
    function fail(error) {
      if (session === current) close(error);
    }
    worker.on('error', fail);
    worker.on('exit', (code) => fail(new Error('OCR 工作线程退出，退出码 ' + code)));
    worker.on('message', (message) => {
      if (current !== session) return;
      if (message.error) return fail(new Error(message.error));
      if (message.ready) return current.ready.resolve();
      current.job?.resolve(message.text);
      current.job = null;
    });
    return current;
  }
  return {
    warmup: () => start().ready.promise,
    async recognize(image) {
      const current = start();
      await current.ready.promise;
      if (session !== current) throw new Error('OCR 需要重试');
      if (current.job) throw new Error('OCR 正忙');
      const job = Promise.withResolvers();
      current.job = job;
      current.worker.postMessage(image);
      return job.promise;
    },
    close
  };
}

function tidyOcr(text) {
  return text.replace(/([一-鿿])[\p{Zs}\t]+(?=[一-鿿])/gu, '$1')
    .replace(/[ \t]+(?=\r?\n)/g, '').trim();
}

function createScreenReader(recognizeScreen, notify) {
  let pending;
  let latest;
  let revision = 0;
  function read() {
    if (pending) return pending;
    revision++;
    latest = null;
    const start = Date.now();
    notify('ocr-status', { running: true, revision });
    pending = Promise.resolve().then(recognizeScreen)
      .then(text => ({ ok: true, text: tidyOcr(text) }),
        error => ({ ok: false, error: String(error?.message || error) }))
      .then(result => {
        latest = { ...result, revision, ms: Date.now() - start };
        notify('ocr-result', latest);
        return latest;
      }).finally(() => { pending = null; });
    return pending;
  }
  async function forQuestion(selection) {
    const result = await (pending || latest || read());
    if (!result.ok) throw new Error('本轮识别失败，请重新识别。' + result.error);
    if (!result.text) throw new Error('未识别到文字，请重新识别');
    if (selection && (selection.revision !== result.revision || !selection.text ||
        !result.text.includes(selection.text))) throw new Error('选段已过期，请重新选择');
    const chars = Array.from(selection ? selection.text : result.text);
    const sent = chars.slice(0, 8000);
    return { text: sent.join(''), sent: sent.length, total: chars.length, selected: !!selection };
  }
  return { read, forQuestion };
}

module.exports = { createOcrEngine, createScreenReader, tidyOcr };
