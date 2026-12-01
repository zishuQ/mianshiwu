// 本地模拟的 OpenAI 兼容服务,用于端到端验证(不访问外网)
const http = require('node:http');

const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    let userText = '';
    try {
      const parsed = JSON.parse(body);
      const content = parsed.messages?.at(-1)?.content;
      userText = typeof content === 'string' ? content : content?.find?.(part => part.type === 'text')?.text || '';
    } catch {}
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        choices: [
          {
            message: {
              role: 'assistant',
              content: `【模拟回答】已收到屏幕文字 ${userText.length} 字符。这是一条本地测试回复,用于验证 LLM 调用管线。`
            }
          }
        ]
      })
    );
  });
});

server.listen(8765, '127.0.0.1', () => console.log('mock llm listening on 127.0.0.1:8765'));
