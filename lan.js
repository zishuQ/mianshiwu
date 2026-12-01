const http = require('node:http');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes, randomInt } = require('node:crypto');

function isPrivateIp(address) {
  const [first, second] = address.split('.').map(Number);
  return first === 10 || first === 127 || (first === 192 && second === 168) ||
    (first === 172 && second >= 16 && second <= 31) || (first === 169 && second === 254);
}

function localAddresses() {
  const addresses = Object.values(os.networkInterfaces()).flat()
    .filter(net => net && net.family === 'IPv4' && !net.internal && isPrivateIp(net.address))
    .map(net => net.address);
  return [...new Set(addresses)];
}

async function readCode(req) {
  if (req.headers['content-type'] !== 'text/plain') return '';
  let bytes = 0;
  const chunks = [];
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > 40) return '';
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString().trim().toUpperCase();
}

function validMedia(bytes, type) {
  if (type === 'audio/wav') return bytes.length >= 46 && bytes.toString('ascii', 0, 4) === 'RIFF' &&
    bytes.toString('ascii', 8, 12) === 'WAVE';
  if (type === 'image/png') return bytes.length >= 33 && bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a','hex')) &&
    bytes.toString('ascii', 12, 16) === 'IHDR';
  return bytes.length >= 4 && bytes.readUInt16BE(0) === 0xffd8 && bytes.readUInt16BE(bytes.length - 2) === 0xffd9;
}

// Keep all pairing credentials and shared text in RAM for the lifetime of this session.
function createLanShare({ onCapture, onQuestion, onAudio, onImage } = {}) {
  let active;
  let changes = Promise.resolve();

  function info() {
    if (!active) return { enabled: false, urls: [], code: '', clients: 0, allowCapture: false, allowInput: false };
    const now = Date.now();
    const clients = [...active.tokens.values()].filter(last => now - last < 15000).length;
    return { enabled: true, urls: [...active.urls], code: active.code, clients, allowCapture: active.allowCapture, allowInput: active.allowInput };
  }

  function setAllowCapture(enabled) {
    if (active) {
      active.allowCapture = enabled === true && typeof onCapture === 'function';
      if (!active.allowCapture) active.captureJob?.abort();
    }
    return info();
  }

  function setAllowInput(enabled) {
    if (active) {
      active.allowInput = enabled === true && [onQuestion, onAudio, onImage].some(fn => typeof fn === 'function');
      if (!active.allowInput) active.inputJob?.abort();
    }
    return info();
  }

  function control(action) {
    if (!active || !['prev','next','pin','pause','replay'].includes(action)) return false;
    active.commands.push({ seq:++active.commandSeq, action });
    if (active.commands.length > 32) active.commands.shift();
    active.revision++;
    return true;
  }

  function publish(patch = {}) {
    if (!active) return;
    if (typeof patch.question === 'string' && patch.question && patch.question !== active.snapshot.question) active.snapshot.turn++;
    for (const key of ['question', 'answer', 'status']) {
      if (typeof patch[key] === 'string') active.snapshot[key] = patch[key];
    }
    active.revision++;
  }

  function enqueue(action) {
    const result = changes.then(action);
    changes = result.catch(() => {});
    return result;
  }

  function start({ allowCapture = false, allowInput = false } = {}) {
    return enqueue(async () => {
      if (active) return info();
      const page = fs.readFileSync(path.join(__dirname, 'lan-client.html'));
      const addresses = localAddresses();
      const bind = addresses.length ? '0.0.0.0' : '127.0.0.1';
      const state = {
        code: Array.from({ length: 8 }, () => '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'[randomInt(32)]).join(''),
        snapshot: { turn: 0, question: '', answer: '', status: '' }, revision: 0,
        tokens: new Map(), urls: [], allowCapture: false, allowInput: false, inputJob: null, nextInput: 0,
        attempts: 0, windowStart: 0, captureJob: null, nextCapture: 0, commands: [], commandSeq: 0
      };
      const hosts = new Set();
      async function handle(req, res) {
        const send = (code, data) => {
          res.statusCode = code;
          res.end(data ? JSON.stringify(data) : undefined);
        };
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Referrer-Policy', 'no-referrer');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        if (active !== state || !isPrivateIp(req.socket.remoteAddress || '') || !hosts.has(req.headers.host) ||
            (req.headers.origin && req.headers.origin !== 'http://' + req.headers.host)) return send(403);
        if (req.url === '/' && req.method === 'GET') {
          res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
          return res.end(page);
        }
        const now = Date.now();
        if (req.url === '/pair' && req.method === 'POST') {
          if (now - state.windowStart >= 60000) {
            state.attempts = 0;
            state.windowStart = now;
          }
          if (state.attempts >= 40) return send(429);
          state.attempts++;
          const code = await readCode(req);
          if (active !== state || code !== state.code) return send(403);
          for (const [token, seen] of state.tokens) {
            if (now - seen > 86400000) state.tokens.delete(token);
          }
          if (state.tokens.size >= 80) return send(429);
          const token = randomBytes(32).toString('hex');
          state.tokens.set(token, now);
          return send(200, { token });
        }
        const bearer = req.headers.authorization || '';
        const token = bearer.startsWith('Bearer ') ? bearer.slice(7) : '';
        if (!state.tokens.has(token)) return send(401);
        state.tokens.set(token, now);
        if (req.url === '/snapshot' && req.method === 'GET') {
          const tag = '"' + state.revision + '-' + Number(state.allowCapture) + Number(state.allowInput).toString() + '"';
          res.setHeader('ETag', tag);
          if (req.headers['if-none-match'] === tag) return send(304);
          const snapshot = { ...state.snapshot, allowCapture: state.allowCapture, allowInput: state.allowInput };
          const cursor = req.headers['x-control-cursor'];
          if (cursor !== undefined) {
            const from = Number(cursor);
            snapshot.controls = Number.isSafeInteger(from) && from >= 0 ?
              state.commands.filter(command => command.seq > from) : [];
            snapshot.controlCursor = state.commandSeq;
          }
          return send(200, snapshot);
        }
        if (req.url === '/leave' && req.method === 'POST') {
          state.tokens.delete(token);
          return send(204);
        }
        if (['/question', '/audio', '/image'].includes(req.url) && req.method === 'POST') {
          if (!state.allowInput) return send(403);
          const type = (req.headers['content-type'] || '').split(';')[0].toLowerCase();
          const route = req.url;
          const handler = { '/question':onQuestion, '/audio':onAudio, '/image':onImage }[route];
          if (typeof handler !== 'function') return send(403);
          const types = { '/question':['text/plain'], '/audio':['audio/wav'], '/image':['image/jpeg','image/png'] };
          if (!types[route].includes(type)) return send(415);
          const limit = route === '/question' ? 32000 : 6 * 1024 * 1024;
          if (Number(req.headers['content-length']) > limit) return send(413);
          if (state.inputJob || state.captureJob || now < state.nextInput) return send(429);
          const job = new AbortController();
          state.inputJob = job;
          state.nextInput = now + 2000;
          try {
            const chunks = [];
            let length = 0;
            for await (const chunk of req) {
              if (job.signal.aborted) return send(403);
              length += chunk.length;
              if (length > limit) return send(413);
              chunks.push(chunk);
            }
            if (active !== state || !state.allowInput || job.signal.aborted || !state.tokens.has(token)) return send(403);
            const buffer = Buffer.concat(chunks);
            let input;
            if (route === '/question') {
              input = buffer.toString('utf8').trim();
              if (!input || Array.from(input).length > 8000) return send(400);
            } else {
              if (!validMedia(buffer, type)) return send(415);
              input = { buffer, mimeType:type };
            }
            send(202);
            try { await handler(input, job.signal); }
            catch { if (state === active && !job.signal.aborted) publish({ status:'副端提交未完成，请检查主机提示' }); }
          } finally { if (state.inputJob === job) state.inputJob = null; }
          return;
        }
        if (req.url === '/capture' && req.method === 'POST') {
          if (!state.allowCapture) return send(403);
          if (state.captureJob || state.inputJob || now < state.nextCapture) return send(429);
          const job = new AbortController();
          state.captureJob = job;
          state.nextCapture = now + 3000;
          send(202);
          try { await onCapture(job.signal); }
          catch { if (active === state && !job.signal.aborted) publish({ status: '主机截图答题失败' }); }
          finally { if (state.captureJob === job) state.captureJob = null; }
          return;
        }
        return send(404);
      }
      const server = http.createServer((req, res) => {
        handle(req, res).catch(() => {
          if (!res.headersSent) res.writeHead(500);
          res.end();
        });
      });
      server.requestTimeout = 10000;
      server.headersTimeout = 10000;
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, bind, () => {
          server.removeListener('error', reject);
          resolve();
        });
      });
      const port = server.address().port;
      for (const address of ['127.0.0.1', ...addresses]) hosts.add(address + ':' + port);
      state.urls = (addresses.length ? addresses : ['127.0.0.1']).map(ip => 'http://' + ip + ':' + port);
      state.server = server;
      active = state;
      setAllowCapture(allowCapture);
      return setAllowInput(allowInput);
    });
  }

  function stop() {
    return enqueue(async () => {
      if (active) {
        const server = active.server;
        active.tokens.clear();
        active.inputJob?.abort();
        active.captureJob?.abort();
        active = undefined;
        await new Promise(resolve => {
          server.close(resolve);
          server.closeAllConnections();
        });
      }
      return info();
    });
  }

  return { info, start, stop, publish, control, setAllowCapture, setAllowInput };
}
module.exports = { createLanShare };
