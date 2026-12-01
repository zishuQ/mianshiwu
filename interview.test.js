const { test } = require('node:test');
const assert = require('node:assert/strict');
const { messagesFor, readAnswer, searchWeb } = require('./interview');

test('图像与文字请求、历史和检索来源分别写入对应位置', () => {
  const args = { cfg:{}, options:{language:'中文', style:'口述'}, mode:'vision',
    library:{context:'目标岗位',messages:[{role:'assistant',content:'上一题'}]}, question:'第 2 题', image:'data:image/png;base64,AA' };
  const messages = messagesFor(args);
  assert.match(messages[0].content, /目标岗位/);
  assert.deepEqual(messages[1], args.library.messages[0]);
  assert.equal(messages[2].content[1].image_url.url, args.image);
  const plain = messagesFor({...args, image:undefined, mode:'search', sources:[{title:'资料',excerpt:'例子',url:'https://example.org'}]});
  assert.match(plain.at(-1).content, /资料[\s\S]*example.org/);
});

test('流式回复处理任意网络分块及 UTF-8 字符边界', async () => {
  const bytes = Buffer.from('data: {"choices":[{"delta":{"content":"你好"}}]}\r\n\r\ndata: [DONE]\n\n');
  const chunks = new ReadableStream({start(c){ for(const byte of bytes)c.enqueue(Uint8Array.of(byte)); c.close(); }});
  const resp = new Response(chunks,{headers:{'Content-Type':'text/event-stream'}});
  const emitted = [];
  assert.equal(await readAnswer(resp, text => emitted.push(text)), '你好');
  assert.deepEqual(emitted,['你好']);
  await assert.rejects(readAnswer(new Response('data: {"choices":[]}\n', {headers:{'Content-Type':'text/event-stream'}}),()=>{}), /中断/);
  assert.equal(await readAnswer(Response.json({choices:[{message:{content:'JSON 回答'}}]}),()=>{}),'JSON 回答');
});

test('联网搜索向指定服务提交问题并筛选 HTTP(S) 来源', async t => {
  const http = require('node:http');
  let query;
  const server = http.createServer((req, res) => {
    query = new URL(req.url, 'http://localhost');
    res.setHeader('Content-Type','application/json');
    res.end(JSON.stringify({results:[{url:'https://example.org/doc',title:'文档',content:'参考'},
      {url:'javascript:alert(1)',title:'无效'}]}));
  });
  await new Promise((resolve,reject) => { server.once('error',reject); server.listen(0,'127.0.0.1',resolve); });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const result = await searchWeb('http://127.0.0.1:' + server.address().port, '测试词', AbortSignal.timeout(3000));
  assert.equal(query.pathname, '/search');
  assert.equal(query.searchParams.get('q'), '测试词');
  assert.equal(query.searchParams.get('format'), 'json');
  assert.deepEqual(result, [{title:'文档',url:'https://example.org/doc',excerpt:'参考'}]);
});
