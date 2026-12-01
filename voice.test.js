const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { registerVoice, createVoiceStore, transcribeAudio } = require('./voice');
const { createSegmenter, encodeWav, isQuestion, correctTerms, openLive } = require('./voice-ui');

test('语音断句保留开头，安静时不产生请求，停止时可提交末句', () => {
  const chunks = [];
  const segmenter = createSegmenter(16000, 350, (...args) => chunks.push(encodeWav(...args)));
  const silence = new Float32Array(1024);
  const voice = new Float32Array(1024).fill(0.25);
  for (let i = 0; i < 12; i++) segmenter.push(silence);
  assert.equal(chunks.length, 0);
  for (let i = 0; i < 4; i++) segmenter.push(voice);
  for (let i = 0; i < 6; i++) segmenter.push(silence);
  assert.equal(chunks.length, 1);
  const view = new DataView(chunks[0].buffer);
  assert.equal(view.getUint32(24, true), 16000);
  assert.equal(view.getUint32(40, true) + 44, chunks[0].length);
  assert.equal(view.getInt16(44, true), 0);
  segmenter.push(voice); segmenter.push(voice); segmenter.flush();
  assert.equal(chunks.length, 2);
  assert.equal(isQuestion('How do you design a queue?'), true);
  assert.equal(isQuestion('可以介绍一下你的项目吗'), true);
  assert.equal(isQuestion('我们公司位于上海。'), false);
});

test('转写服务单独管理密钥，切换接口地址时不会携带旧 Key', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mianshi-voice-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = createVoiceStore(dir, {
    isAsyncEncryptionAvailable: async () => true,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptStringAsync: async data => Buffer.from(data),
    decryptStringAsync: async data => ({ result: data.toString() })
  });
  assert.equal((await store.get()).model, 'whisper-1');
  await store.save({ baseUrl: 'https://a.example/v1', model: 'a', apiKey: 'test-token' });
  await store.save({ baseUrl: 'https://a.example/v1/', model: 'b' });
  assert.equal((await store.forRequest()).apiKey, 'test-token');
  assert.equal((await store.get()).apiKey, undefined);
  await store.save({ baseUrl: 'https://a.example/other', model: 'c' });
  assert.equal((await store.forRequest()).apiKey, undefined);
});

test('转写接口按 multipart 提交真实 WAV 内容并读取服务回复', async t => {
  let request;
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    request = { path: req.url, headers: req.headers, body: Buffer.concat(chunks) };
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ text: ' 为什么选择这个方案？ ' }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const wav = encodeWav([Float32Array.of(0, 0.5, -0.5)], 3, 16000);
  const text = await transcribeAudio(wav, {
    baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1', model: 'asr-test', apiKey: 'fake'
  });
  assert.equal(text, '为什么选择这个方案？');
  assert.equal(request.path, '/v1/audio/transcriptions');
  assert.equal(request.headers.authorization, 'Bearer fake');
  assert.match(request.headers['content-type'], /multipart\/form-data/);
  assert.ok(request.body.includes(Buffer.from(wav)));
  assert.ok(request.body.includes('asr-test'));
});

test('术语纠正只替换完整字面输入，优先较长词，避免连环替换', () => {
  assert.equal(correctTerms('节点 a++ 转为 a+', 'a+=C#\na++=C++\nC++=X'), '节点 C++ 转为 C#');
  assert.equal(correctTerms('杰森格式', '空规则\n杰森=JSON'), 'JSON格式');
});

test('手机上传转写拒绝不匹配的格式、伪造的 WAV 头和已取消请求', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mianshi-voice-upload-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const service = registerVoice({ app: { getPath: () => dir }, ipcMain: { handle() {} } });
  const wav = encodeWav([Float32Array.of(0, 0.25)], 2, 16000);
  await assert.rejects(service.transcribeUpload({ buffer: wav, mimeType: 'text/plain' }), /WAV/);
  const signal = AbortSignal.abort(new Error('配对已关闭'));
  await assert.rejects(service.transcribeUpload({ buffer: wav, mimeType: 'audio/wav' }, signal), /配对已关闭/);
  wav[20] = 3;
  await assert.rejects(service.transcribeUpload({ buffer: wav, mimeType: 'audio/wav' }), /PCM/);
});

test('实时字幕按 speaker 拆分，临时结果可修改，结束前刷出末句', async () => {
  let stream;
  class FakeSocket {
    constructor(url, protocols) { this.url=url; this.protocols=protocols; this.bufferedAmount=0; this.sent=[]; stream=this; }
    send(value) { this.sent.push(value); }
    close() { this.readyState=3; queueMicrotask(() => this.onclose()); }
    result(options, transcript, words) {
      this.onmessage({data:JSON.stringify({type:'Results',...options,channel:{alternatives:[{transcript,words}]}})});
    }
  }
  let current = '', committed=[];
  const live=openLive({ key:'test-live-credential', language:'zh-CN', endpointing:500,
    Socket:FakeSocket, onInterim:text=>{current=text;},onFinal:segment=>committed.push(segment),onFailure:assert.fail });
  assert.equal(stream.url.host,'api.deepgram.com');assert.equal(stream.url.searchParams.get('diarize'),'true');
  assert.equal(stream.url.searchParams.get('interim_results'),'true');assert.deepEqual(stream.protocols,['token','test-live-credential']);
  assert.ok(!stream.url.href.includes('test-live-credential'));
  stream.readyState=1;stream.onopen();await live.ready;
  live.push(Float32Array.of(-1,0.5));assert.equal(new DataView(stream.sent[0]).getInt16(0,true),-32768);
  stream.result({is_final:false},'你为');assert.equal(current,'你为');assert.equal(committed.length,0);
  stream.result({is_final:true},'为什么？',[{speaker:0,word:'为'},{speaker:0,punctuated_word:'什么？'}]);
  stream.result({is_final:true,speech_final:true},'因为。',[{speaker:1,punctuated_word:'因为。'}]);
  assert.deepEqual(committed,[{speaker:0,text:'为什么？'},{speaker:1,text:'因为。'}]);
  const finish=live.close(true);assert.deepEqual(JSON.parse(stream.sent.at(-1)),{type:'CloseStream'});
  stream.result({is_final:true},'hello world',[{speaker:2,word:'hello'},{speaker:2,word:'world'}]);
  stream.close();await finish;assert.deepEqual(committed.at(-1),{speaker:2,text:'hello world'});
});
