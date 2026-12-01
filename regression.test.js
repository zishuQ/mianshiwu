const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { createScreenReader, createOcrEngine, tidyOcr } = require('./ocr');
const { createConfigStore } = require('./config');

test('问答等待正在进行的 OCR，失败后不会发送上次结果', async () => {
  let capture = Promise.resolve('旧页面');
  let calls = 0;
  const reader = createScreenReader(() => { calls++; return capture; }, () => {});
  assert.equal((await reader.forQuestion()).text, '旧页面');
  const next = Promise.withResolvers();
  capture = next.promise;
  const reading = reader.read();
  const question = reader.forQuestion();
  assert.equal(reading, reader.read());
  next.resolve('新页面');
  assert.equal((await question).text, '新页面');
  assert.equal(calls, 2);
  const failure = Promise.withResolvers();
  capture = failure.promise;
  reader.read();
  const waiting = reader.forQuestion();
  failure.reject(new Error('截图失败'));
  await assert.rejects(waiting, /截图失败/);
  await assert.rejects(reader.forQuestion(), /截图失败/);
  assert.equal(calls, 3);
  capture = Promise.resolve('重试成功');
  await reader.read();
  assert.equal((await reader.forQuestion()).text, '重试成功');
});

test('保留中文行、空行和选段边界，字符统计覆盖补充平面的汉字', async () => {
  assert.equal(tidyOcr('第 一 行 \r\n\r\n第 二 行'), '第一行\r\n\r\n第二行');
  const reader = createScreenReader(() => '甲'.repeat(7999) + '𠮷尾', () => {});
  const first = await reader.read();
  const input = await reader.forQuestion();
  assert.equal(input.total, 8001);
  assert.equal(input.sent, 8000);
  assert.ok(input.text.endsWith('𠮷'));
  const selection = { revision: first.revision, text: '𠮷尾' };
  assert.equal((await reader.forQuestion(selection)).text, selection.text);
  await reader.read();
  await assert.rejects(reader.forQuestion(selection), /过期/);
});

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'overlay-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('真实 OCR 可从缺失语言包恢复，样图中英文和数字匹配', { timeout: 60000 }, async t => {
  const dir = tempDir(t);
  const engine = createOcrEngine(dir);
  try {
    await assert.rejects(engine.warmup(), /traineddata|ENOENT/);
    for (const lang of ['chi_sim', 'eng']) {
      const file = lang + '.traineddata.gz';
      fs.copyFileSync(path.join(__dirname, 'tessdata', file), path.join(dir, file));
    }
    const text = tidyOcr(await engine.recognize(fs.readFileSync(path.join(__dirname, 'ocr-test-image.png'))));
    assert.match(text, /屏幕识别测试/);
    assert.match(text, /What is time complexity\?/);
    assert.match(text, /O\(n log n\)\s+1234567890/);
  } finally { await engine.close(); }
});

test('迁移、保留、替换和清除密钥；无效设置和迁移失败保留旧配置', async t => {
  const dir = tempDir(t);
  const file = path.join(dir, 'llm-config.json');
  const vault = path.join(dir, 'secrets');
  let available = false;
  const storage = {
    isAsyncEncryptionAvailable: async () => available,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptStringAsync: async str => Buffer.from(str.split('').reverse().join('')),
    decryptStringAsync: async bytes => ({ result: bytes.toString().split('').reverse().join('') })
  };
  const store = createConfigStore(file, vault, storage);
  const initial = { baseUrl: 'http://localhost:8765/v1', model: 'model', apiKey: 'key-one' };
  const legacy = JSON.stringify(initial);
  fs.writeFileSync(file, legacy);
  await assert.rejects(store.get(), /密钥存储/);
  assert.equal(fs.readFileSync(file, 'utf8'), legacy);
  available = true;
  const view = await store.get();
  assert.equal(view.hasApiKey, true);
  assert.equal(view.apiKey, undefined);
  const migrated = fs.readFileSync(file, 'utf8');
  assert.ok(!migrated.includes(initial.apiKey));
  for (const invalid of [{ model: ' ' }, { baseUrl: ' ' }, { baseUrl: 'file:///tmp' }, { temperature: 3 }]) {
    await assert.rejects(store.save({ ...view, ...invalid }));
    assert.equal(fs.readFileSync(file, 'utf8'), migrated);
  }
  await store.save({ ...view, model: ' new ', apiKey: '' });
  assert.deepEqual(await store.forRequest(), { ...initial, model: 'new' });
  await store.save({ ...view, apiKey: 'replacement' });
  assert.equal((await store.forRequest()).apiKey, 'replacement');
  assert.equal(fs.readdirSync(vault).length, 1);
  await store.save({ ...view, removeApiKey: true });
  assert.equal((await store.get()).hasApiKey, false);
  assert.deepEqual(fs.readdirSync(vault), []);
});
