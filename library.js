const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

function text(value, limit, label, required = true) {
  if (value == null && !required) return '';
  if (typeof value !== 'string' || (required && !value.trim())) throw Error('请填写' + label);
  if (value.length > limit) throw Error(label + '超过 ' + limit + ' 字');
  return value.trim();
}

function normalize(value) {
  return value.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim().replace(/[？?。！!]+$/gu, '');
}
function terms(value) {
  const tokens = value.toLowerCase().normalize('NFKC').match(/[\p{Script=Han}]+|[a-z0-9#+.]+/gu) || [];
  return new Set(tokens.flatMap(token => {
    if (!/^\p{Script=Han}/u.test(token) || token.length < 2) return token;
    return Array.from({ length: token.length - 1 }, (_, i) => token.slice(i, i + 2));
  }));
}
function ranked(entries, query, content) {
  const needles = terms(query);
  if (!needles.size) return entries;
  return entries.map(entry => {
    const tokens = terms(content(entry));
    let hits = 0;
    for (const term of needles) if (tokens.has(term)) hits++;
    return { entry, score: hits / Math.sqrt(tokens.size || 1) };
  }).filter(row => row.score > 0).sort((a, b) => b.score - a.score).map(row => row.entry);
}

async function readResume(file) {
  const stat = await fs.promises.stat(file);
  if (!stat.isFile() || stat.size > 12 * 1024 * 1024) throw Error('请选择 12 MB 以内的简历文件');
  let value = '';
  const ext = path.extname(file).toLowerCase();
  if (ext === '.pdf') {
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const assets = path.dirname(require.resolve('pdfjs-dist/package.json'));
    const task = getDocument({
      data: new Uint8Array(await fs.promises.readFile(file)),
      cMapUrl: path.join(assets, 'cmaps') + '/', cMapPacked: true,
      standardFontDataUrl: path.join(assets, 'standard_fonts') + '/',
      useSystemFonts: false, isEvalSupported: false
    });
    try {
      const document = await task.promise;
      if (document.numPages > 100) throw Error('简历最多支持 100 页');
      for (let n = 1; n <= document.numPages; n++) {
        const page = await document.getPage(n);
        const content = await page.getTextContent();
        value += content.items.map(item => (item.str || '') + (item.hasEOL ? '\n' : ' ')).join('') + '\n';
        page.cleanup();
        if (value.length > 120000) throw Error('简历正文超过 120000 字');
      }
    } finally { await task.destroy(); }
  } else if (ext === '.docx') {
    value = (await require('mammoth').extractRawText({ path: file })).value;
  } else if (ext === '.md' || ext === '.txt') {
    value = await fs.promises.readFile(file, 'utf8');
  } else throw Error('支持 PDF、DOCX、UTF-8 TXT 或 Markdown 文件');
  if (!value.trim()) throw Error('未提取到文字；扫描版 PDF 请先转为可复制的文本');
  return text(value, 120000, '简历正文');
}

const practiceBank = {
  '技术': ['一次接口延迟上升，你会从哪些信号开始排查？', '如何让可重试的支付回调保持幂等？', '你会怎样决定一个缓存何时失效？', '两种技术方案都可行时，你会怎样组织验证？'],
  '产品': ['新用户首周留存突然下降，你先验证哪个假设？', '两个客户提出相反需求时，你如何取舍？', '如果只能保留一个核心指标，你会怎么选？', '如何用低成本原型验证新功能的价值？'],
  '运营': ['一次活动带来很多注册却很少复访，你会如何复盘？', '面对活跃度分化的用户群体，你会如何制定策略？', '预算减半时如何选择继续投放的渠道？', '如何区分短期优惠带来的销量和长期增量？'],
  '通用': ['请介绍你独立推动过的一项改进，效果如何衡量？', '遇到目标不清或相互冲突时，你如何推进协作？', '请回顾一次判断失误，你随后调整了什么？', '如果重做最近一个项目，你最先改变什么？']
};

function parseCards(content, extension) {
  if (extension === '.json') {
    const input = JSON.parse(content.replace(/^\uFEFF/, ''));
    const cards = Array.isArray(input) ? input : input?.cards;
    if (!Array.isArray(cards)) throw Error('JSON 题库应为含 question 和 answer 字段的数组');
    return cards;
  }
  const cards = [];
  let card;
  let answerStarted = false;
  for (const line of content.split(/\r?\n/)) {
    const question = line.match(/^\s*(?:#{1,6}\s+|(?:Q|问|问题)\s*[:：]\s*)(.+)$/iu);
    if (question) {
      if (card) cards.push(card);
      card = {question: question[1], answer: ''};
      answerStarted = false;
      continue;
    }
    if (!card) continue;
    const answer = line.match(/^\s*(?:A|答|答案)\s*[:：]\s*(.*)$/iu);
    if (!answerStarted && answer) { card.answer = answer[1]; answerStarted = true; }
    else if (line.trim() || answerStarted) {
      card.answer += (card.answer ? '\n' : '') + line;
      answerStarted = true;
    }
  }
  if (card) cards.push(card);
  return cards;
}

function createLibrary(directory) {
  const file = path.join(directory, 'interview-library.json');
  let state;
  function load() {
    if (state) return state;
    if (!fs.existsSync(file)) {
      state = { profile: { role: '', background: '', include: false, resume: '', resumeName: '' }, cards: [], sessions: [], active: null };
    } else {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!saved.profile || !Array.isArray(saved.cards) || !Array.isArray(saved.sessions)) throw Error('面试资料文件格式异常');
      state = saved;
    }
    return state;
  }
  function change(edit) {
    const next = structuredClone(load());
    const result = edit(next);
    fs.mkdirSync(directory, { recursive: true });
    const tmp = file + '.' + randomUUID() + '.tmp';
    try {
      fs.writeFileSync(tmp, JSON.stringify(next), { flag: 'wx', mode: 0o600 });
      fs.renameSync(tmp, file);
      state = next;
    } finally { fs.rmSync(tmp, { force: true }); }
    return result;
  }
  function session(db, id) {
    const found = db.sessions.find(item => item.id === id);
    if (!found) throw Error('该会话已被删除');
    return found;
  }
  function newSession(name) {
    return change(db => {
      const title = name?.trim() || '面试 ' + new Date().toLocaleString('zh-CN', { hour12: false });
      const item = { id: randomUUID(), name: text(title, 120, '会话名称'), started: new Date().toISOString(), turns: [] };
      db.sessions.unshift(item);
      db.active = item.id;
      return item.id;
    });
  }
  function sessionMarkdown(id) {
    const s = session(load(), id);
    return '# ' + s.name + '\n\n' + s.started + '\n\n' +
      s.turns.map((t, i) => '## ' + (i+1) + '. ' + t.question + '\n\n' + t.answer).join('\n\n');
  }
  return {
    summary() {
      const db = load();
      const { resume, ...profile } = db.profile;
      return { profile: { ...profile, resumeLength: resume.length }, retrieval: db.retrieval || 3, practiceBank, active: db.active,
        sessions: db.sessions.map(({ id, name, started, turns }) => ({ id, name, started, count: turns.length })) };
    },
    saveProfile(p) {
      return change(db => {
        db.profile.role = text(p.role, 400, '目标岗位', false);
        db.profile.background = text(p.background, 6000, '个人背景', false);
        db.profile.include = p.include === true;
        return true;
      });
    },
    async importResume(filePath) {
      const resume = await readResume(filePath);
      change(db => Object.assign(db.profile, { resume, resumeName: path.basename(filePath) }));
      return this.summary().profile;
    },
    removeResume() { change(db => Object.assign(db.profile, { resume: '', resumeName: '' })); },
    saveCard(card) {
      return change(db => {
        const value = { id: card.id || randomUUID(), question: text(card.question, 1000, '问题'), answer: text(card.answer, 8000, '答案') };
        const index = db.cards.findIndex(c => c.id === value.id);
        if (card.id && index < 0) throw Error('题目已删除');
        if (db.cards.some(c => c.id !== value.id && normalize(c.question) === normalize(value.question))) throw Error('相同题目已存在');
        if (index < 0) db.cards.unshift(value);
        else db.cards[index] = value;
        return value.id;
      });
    },
    setRetrieval(value) {
      if (!Number.isInteger(value) || value < 1 || value > 10) throw Error('关联条数应在 1 到 10 之间');
      change(db => { db.retrieval = value; });
    },
    async importCards(filePath) {
      const stat = await fs.promises.stat(filePath);
      if (!stat.isFile() || stat.size > 2 * 1024 * 1024) throw Error('请选择 2 MB 以内的题库');
      const ext = path.extname(filePath).toLowerCase();
      if (!['.md','.txt','.json'].includes(ext)) throw Error('支持 JSON、Markdown 和 TXT 题库');
      const cards = parseCards(await fs.promises.readFile(filePath, 'utf8'), ext);
      if (!cards.length || cards.length > 3000) throw Error('每次可导入 1 到 3000 道题');
      return change(db => {
        const existing = new Set(db.cards.map(card => normalize(card.question)));
        const added = [];
        for (const item of cards) {
          const question = text(item?.question, 1000, '问题');
          const answer = text(item?.answer, 8000, '答案');
          const key = normalize(question);
          if (!existing.has(key)) {
            existing.add(key);
            added.push({ id: randomUUID(), question, answer });
          }
        }
        db.cards.unshift(...added);
        return { added: added.length, skipped: cards.length - added.length };
      });
    },
    deleteCard(id) { change(db => { db.cards = db.cards.filter(c => c.id !== id); }); },
    search(query = '') { return ranked(load().cards, query, c => c.question + ' ' + c.answer); },
    newSession,
    sessionMarkdown(id) {
      const review = session(load(), id).review;
      return sessionMarkdown(id) + (review ? '\n\n## 会话复盘\n\n' + review : '');
    },
    saveReview(id, answer) {
      if (!load().sessions.some(s => s.id === id)) return false;
      change(db => { session(db, id).review = answer; });
      return true;
    },
    reviewInput(id) {
      const selected = session(load(), id || load().active);
      const turns = selected.turns;
      if (!turns.length) throw Error('该会话还没有问答记录');
      const header = '请复盘以下面试记录并给出逐项改进建议。\n会话：' + selected.name + '\n';
      const full = turns.map((t, i) => (i+1) + '. 问：' + t.question + '\n答：' + t.answer).join('\n\n');
      let input = header + full;
      if (Array.from(input).length > 8000) {
        const sample = Math.min(turns.length, 24);
        const budget = Math.floor(7550 / sample);
        const excerpts = Array.from({length: sample}, (_, i) => {
          const index = sample < 2 ? 0 : Math.round(i * (turns.length - 1) / (sample - 1));
          const turn = turns[index];
          const q = Array.from(turn.question).slice(0, Math.floor(budget / 3)).join('');
          const a = Array.from(turn.answer).slice(0, budget - Array.from(q).length - 12).join('');
          return (index+1) + '. 问：' + q + '\n答：' + a;
        });
        input = header + '【长记录节选：共 ' + turns.length + ' 轮，均匀选取 ' + sample + ' 轮，部分问题及回答已截短】\n' + excerpts.join('\n\n');
      }
      return {text: input, sessionId: selected.id, context: '', exactAnswer: '', messages: []};
    },
    activate(id) { change(db => { db.active = session(db, id).id; }); },
    removeSession(id) { change(db => { db.sessions = db.sessions.filter(s => s.id !== id); if (db.active === id) db.active = null; }); },
    context(question) {
      const sessionId = load().active || newSession();
      const db = load();
      const { include, role, background, resume } = db.profile;
      const pieces = [];
      if (include) {
        if (role) pieces.push('目标岗位：' + role);
        if (background) pieces.push('个人背景：' + background);
        if (resume) {
          const chunks = resume.match(/[\s\S]{1,750}/g) || [];
          const relevant = ranked(chunks, question, value => value);
          pieces.push('简历内容：' + [...new Set([chunks[0], ...relevant, ...chunks])].slice(0, 4).join('\n'));
        }
      }
      const matches = ranked(db.cards, question, c => c.question);
      const exactAnswer = db.cards.find(c => normalize(c.question) === normalize(question))?.answer || '';
      for (const card of matches.slice(0, db.retrieval || 3)) pieces.push('个人题库：' + card.question + '\n' + card.answer.slice(0, 1400));
      const messages = session(db, sessionId).turns.slice(-3).flatMap(turn => [
        {role:'user', content:turn.question.slice(0, 1500)}, {role:'assistant', content:turn.answer.slice(0, 2500)}
      ]);
      return {context: pieces.join('\n\n'), exactAnswer, messages, sessionId};
    },
    record(id, question, answer) {
      if (!load().sessions.some(s => s.id === id)) return false;
      change(db => session(db, id).turns.push({ at: new Date().toISOString(), question, answer }));
      return true;
    }
  };
}

function registerLibraryIpc({ ipcMain, dialog, getWindow, library }) {
  ipcMain.handle('library:run', async (_event, action, value) => {
    switch (action) {
      case 'summary': return library.summary();
      case 'saveProfile': return library.saveProfile(value);
      case 'saveCard': return library.saveCard(value);
      case 'deleteCard': return library.deleteCard(value);
      case 'search': return library.search(value);
      case 'newSession': return library.newSession(value);
      case 'activate': return library.activate(value);
      case 'removeSession': return library.removeSession(value);
      case 'transcript': return library.sessionMarkdown(value);
      case 'removeResume': return library.removeResume();
      case 'importResume': {
        const result = await dialog.showOpenDialog(getWindow(), { properties: ['openFile'], filters: [{ name: '简历', extensions: ['pdf','docx','txt','md'] }] });
        if (!result.canceled) return library.importResume(result.filePaths[0]);
        return null;
      }
      case 'setRetrieval': return library.setRetrieval(value);
      case 'importCards': {
        const result = await dialog.showOpenDialog(getWindow(), { properties: ['openFile'], filters: [{ name: '个人题库', extensions: ['json','md','txt'] }] });
        return result.canceled ? null : library.importCards(result.filePaths[0]);
      }
      case 'export': {
        const markdown = library.sessionMarkdown(value);
        const result = await dialog.showSaveDialog(getWindow(), { defaultPath: '面试记录.md', filters: [{ name: 'Markdown', extensions:['md'] }] });
        if (!result.canceled) await fs.promises.writeFile(result.filePath, markdown, 'utf8');
        return !result.canceled;
      }
      default: throw Error('未知资料操作');
    }
  });
}
module.exports = { createLibrary, registerLibraryIpc, readResume };
