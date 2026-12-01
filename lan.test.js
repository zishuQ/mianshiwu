const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLanShare } = require('./lan');

async function open(t, options = {}) {
  const service = createLanShare(options);
  t.after(() => service.stop());
  const info = await service.start();
  const base = 'http://127.0.0.1:' + new URL(info.urls[0]).port;
  const pair = async () => {
    const response = await fetch(base + '/pair', { method:'POST', headers:{ 'Content-Type':'text/plain' }, body:info.code });
    assert.equal(response.status, 200);
    const { token } = await response.json();
    return { Authorization:'Bearer ' + token };
  };
  return { service, info, base, pair };
}

test('局域网客户端配对、答案同步和刷新重连', async t => {
  const { service, base, pair, info } = await open(t);
  assert.match(info.code, /^[A-Z2-9]{8}$/);
  assert.equal(info.enabled, true);
  assert.equal((await fetch(base + '/snapshot')).status, 401);
  assert.match(await (await fetch(base)).text(), /输入主机显示的 8 位配对码/);
  const headers = await pair();
  service.publish({ question:'甲', answer:'乙', status:'完成', apiKey:'not-sent' });
  const first = await fetch(base + '/snapshot', { headers });
  assert.deepEqual(await first.json(), { turn:1, question:'甲', answer:'乙', status:'完成', allowCapture:false, allowInput:false });
  const cached = { ...headers, 'If-None-Match':first.headers.get('ETag') };
  assert.equal((await fetch(base + '/snapshot', { headers:cached })).status, 304);
  service.publish({ answer:'丙' });
  assert.equal((await (await fetch(base + '/snapshot', { headers:cached })).json()).answer, '丙');
  assert.equal(service.info().clients, 1);
  assert.equal((await fetch(base + '/leave', { method:'POST', headers })).status, 204);
  assert.equal((await fetch(base + '/snapshot', { headers })).status, 401);
});

test('只有主机授权后才接受远程截图，可撤销；重启清除配对和文字', async t => {
  let captures = 0;
  const { service, base, pair, info } = await open(t, { onCapture:() => { captures++; } });
  const headers = await pair();
  const capture = () => fetch(base + '/capture', { method:'POST', headers });
  assert.equal((await capture()).status, 403);
  service.setAllowCapture(true);
  assert.equal((await capture()).status, 202);
  assert.equal(captures, 1);
  assert.equal((await capture()).status, 429);
  service.setAllowCapture(false);
  assert.equal((await capture()).status, 403);
  service.publish({ answer:'上轮回答' });
  await service.stop();
  assert.equal(service.info().enabled, false);
  const next = await service.start();
  assert.notEqual(next.code, info.code);
  const address = 'http://127.0.0.1:' + new URL(next.urls[0]).port;
  assert.equal((await fetch(address + '/snapshot', { headers })).status, 401);
  const auth = await fetch(address + '/pair', { method:'POST', headers:{ 'Content-Type':'text/plain' }, body:next.code });
  const { token } = await auth.json();
  const snapshot = await fetch(address + '/snapshot', { headers:{ Authorization:'Bearer ' + token } });
  assert.equal((await snapshot.json()).answer, '');
});

test('手机文本需独立授权，接收后可取消任务并限制连续提交', async t => {
  let text, signal;
  const { service, base, pair } = await open(t, { onQuestion: (question, job) => {
    text = question; signal = job;
    return new Promise(resolve => job.addEventListener('abort', resolve, { once:true }));
  } });
  const headers = { ...await pair(), 'Content-Type':'text/plain' };
  const send = () => fetch(base + '/question', { method:'POST', headers, body:' 手机提问 ' });
  assert.equal((await send()).status, 403);
  service.setAllowInput(true);
  assert.equal((await send()).status, 202);
  assert.equal(text, '手机提问');
  assert.equal((await send()).status, 429);
  service.setAllowInput(false);
  assert.equal(signal.aborted, true);
  assert.equal((await send()).status, 403);
});

test('配对手机提交语音与题图，主机收到已验证的文件字节', async t => {
  for (const route of ['audio','image']) {
    let received;
    const handler = input => { received = input; };
    const { service, base, pair } = await open(t, { onAudio:handler, onImage:handler });
    service.setAllowInput(true);
    const mimeType = route === 'audio' ? 'audio/wav' : 'image/png';
    const body = route === 'audio' ? Buffer.concat([Buffer.from('RIFF....WAVE'),Buffer.alloc(36)]) :
      require('node:fs').readFileSync(require('node:path').join(__dirname,'ocr-test-image.png'));
    const headers = { ...await pair(), 'Content-Type':mimeType };
    assert.equal((await fetch(base + '/'+route, { method:'POST', headers, body })).status, 202);
    assert.deepEqual(received.buffer, body);
    assert.equal(received.mimeType, mimeType);
  }
});

test('撤权并重新授权也不能启动前一轮尚未上传完的请求', async t => {
  const http = require('node:http');
  let called = false;
  const { service, base, pair } = await open(t, { onQuestion:() => { called = true; } });
  service.setAllowInput(true);
  const headers = { ...await pair(), 'Content-Type':'text/plain' };
  const { promise, resolve, reject } = Promise.withResolvers();
  const request = http.request(base + '/question', { method:'POST', headers }, response => {
    response.resume(); resolve(response.statusCode);
  });
  request.on('error', reject);
  request.write('first ');
  // Requests issued after this point see the in-flight upload's concurrency slot.
  let locked = false;
  for (let i=0; i<15 && !locked; i++) {
    await new Promise(r=>setTimeout(r,15));
    const status = await fetch(base+'/question',{method:'POST',headers,body:''});
    locked = status.status === 429;
  }
  assert.ok(locked);
  service.setAllowInput(false);
  service.setAllowInput(true);
  request.end('question');
  assert.equal(await promise, 403);
  assert.equal(called, false);
});

test('主机控制有序送达，首次打开与刷新只取游标；对远程截图撤权会取消回调', async t => {
  let signal;
  const { service, base, pair } = await open(t, { onCapture: job => {
    signal = job;
    return new Promise(resolve => job.addEventListener('abort', resolve, { once:true }));
  } });
  const headers = await pair();
  const snapshot = async cursor => (await fetch(base+'/snapshot', {
    headers:{...headers,'X-Control-Cursor':String(cursor)}
  })).json();
  service.control('prev');
  const joined = await snapshot(-1);
  assert.deepEqual(joined.controls, []);
  service.control('next'); service.control('pin');
  const update = await snapshot(joined.controlCursor);
  assert.deepEqual(update.controls.map(cmd=>cmd.action), ['next','pin']);
  assert.deepEqual((await snapshot(update.controlCursor)).controls, []);
  assert.deepEqual((await snapshot(-1)).controls, []);
  service.setAllowCapture(true);
  assert.equal((await fetch(base+'/capture',{method:'POST',headers})).status, 202);
  assert.equal(signal.aborted, false);
  service.setAllowCapture(false);
  assert.equal(signal.aborted, true);
  await service.stop();
  assert.equal(service.control('pause'), false);
});
