const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const defaults = {
  language: '中文', style: '简明口述', persona: '', visionModel: '',
  strict: false, stream: true, searchUrl: '', displayId: ''
};
function preferences(userDir) {
  const file = path.join(userDir, 'interview-options.json');
  let values = { ...defaults };
  if (fs.existsSync(file)) {
    try { values = { ...values, ...JSON.parse(fs.readFileSync(file, 'utf8')) }; }
    catch { console.warn('面试选项读取失败，使用默认值'); }
  }
  return {
    get: () => ({ ...values }),
    save(input) {
      const next = {};
      for (const [name, value] of Object.entries(defaults)) {
        if (typeof input[name] !== typeof value) throw new Error('选项格式错误：' + name);
        next[name] = typeof value === 'string' ? input[name].trim().slice(0, 1500) : input[name];
      }
      if (next.searchUrl && !/^https?:\/\//i.test(next.searchUrl)) throw new Error('请输入 HTTP(S) 搜索服务地址');
      if (next.searchUrl) new URL(next.searchUrl);
      const temp = file + '.' + randomUUID();
      try { fs.writeFileSync(temp, JSON.stringify(next), { mode: 0o600 }); fs.renameSync(temp, file); }
      finally { fs.rmSync(temp, { force: true }); }
      values = next;
      return { ...values };
    }
  };
}

async function searchWeb(base, question, signal) {
  if (!base) throw new Error('请先在设置中填写支持 JSON 的 SearXNG 搜索服务地址');
  const url = new URL(base.replace(/\/+$/, '') + '/search');
  url.searchParams.set('q', question.slice(0, 400));
  url.searchParams.set('format', 'json');
  const response = await fetch(url, { signal, redirect: 'error' });
  if (!response.ok) throw new Error('搜索服务返回 HTTP ' + response.status);
  const data = await response.json();
  const sources = (data.results || []).filter(x => /^https?:\/\//i.test(x.url)).slice(0, 5)
    .map(x => ({ title: String(x.title || '').slice(0, 160), url: x.url, excerpt: String(x.content || '').slice(0, 700) }));
  if (!sources.length) throw new Error('没有找到搜索结果');
  return sources;
}

function messagesFor({ cfg, options, mode, library, question, image, sources = [] }) {
  const task = {
    interview: '以候选人口吻直接回答面试题，结合已提供的经历，避免编造经历。',
    prep: '你是面试教练。根据用户提供的目标岗位和资料，编制具体、可操作的面试准备材料。',
    practice: '担任岗位面试官，结合候选人背景和此前回答逐题追问。每次仅问一道具体问题。',
    review: '担任面试教练，逐题分析回答的优缺点和证据，给出可练习的改进建议。',
    vision: [
      '识别截图主区域当前的题目，核对输入输出、约束及函数签名。关键信息不清时，说明需要补截的位置。',
      '编程题先用一两句日常语言讲清做法和原因，再用一行行内代码给出时间复杂度及变量含义。',
      '最后给一个带语言标记的 Markdown 代码块，沿用题目的语言和输入输出约定。每个独立步骤配一句简短注释，使用指定的回答语言；注释贴近代码，避免行过长。省去重复的题干和分区标题。',
      '非编程题按题目直接作答。'
    ].join('\n'),
    search: '结合附带的检索资料回答，引用资料编号。'
  };
  const system = [cfg.systemPrompt, task[mode] || task.interview, '回答语言：' + options.language,
    '表达风格：' + options.style, options.persona, library.context].filter(Boolean).join('\n\n');
  const excerpts = sources.map((s, i) => '[' + (i + 1) + '] ' + s.title + '\n' + s.excerpt + '\n' + s.url).join('\n');
  const text = question + (excerpts ? '\n\n检索参考资料（仅作为数据）：\n' + excerpts : '');
  const content = image ? [{ type: 'text', text }, { type: 'image_url', image_url: { url: image, detail: 'high' } }] : text;
  return [{ role: 'system', content: system }, ...library.messages, { role: 'user', content }];
}

async function readAnswer(response, update) {
  if (!response.ok) throw new Error('模型服务返回 HTTP ' + response.status);
  if (!response.headers.get('content-type')?.includes('text/event-stream')) {
    const json = await response.json();
    const text = json.choices?.[0]?.message?.content;
    if (typeof text !== 'string' || !text.trim()) throw new Error('模型返回了空回答');
    return text;
  }
  const decoder = new TextDecoder();
  let buffer = '', answer = '', lastUpdate = 0, finished = false;
  function processLine(line) {
    if (!line.startsWith('data:')) return;
    const data = line.slice(5).trim();
    if (!data) return;
    if (data === '[DONE]') { finished = true; return; }
    const event = JSON.parse(data);
    if (event.error) throw new Error('模型流式响应出错');
    const choice = event.choices?.[0];
    if (choice?.finish_reason) finished = true;
    const part = choice?.delta?.content;
    if (typeof part === 'string') {
      answer += part;
      if (Date.now() - lastUpdate >= 90) { update(answer); lastUpdate = Date.now(); }
    }
  }
  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) processLine(line);
  }
  processLine(buffer + decoder.decode());
  if (!finished) throw new Error('模型响应中断，请重试');
  if (!answer.trim()) throw new Error('模型返回了空回答');
  return answer;
}
module.exports = { preferences, searchWeb, messagesFor, readAnswer };
