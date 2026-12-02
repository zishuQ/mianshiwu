// 仅创建 DOM 文本节点；模型返回的 HTML 不会被当作页面执行。
(() => {
  function inline(element, text) {
    const pattern = /(`[^`\n]+`|\*\*[^\n]+?\*\*|__[^\n]+?__|\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([^\n]+?\\\)|\$(?!\s)[^$\n]+?\$|\b[OΘΩ]\((?:[^()\n]|\([^()\n]*\))+\))/gu;
    let offset = 0;
    for (const match of text.matchAll(pattern)) {
      element.append(document.createTextNode(text.slice(offset, match.index)));
      const token = match[0];
      let node;
      if (token.startsWith('**') || token.startsWith('__')) {
        node = document.createElement('strong');
        inline(node, token.slice(2, -2));
      } else if (token.startsWith('$') || token.startsWith('\\')) {
        const display = token.startsWith('$$') || token.startsWith('\\[');
        const delimiter = token.startsWith('$') && !display ? 1 : 2;
        const math = token.slice(delimiter, -delimiter).trim();
        node = document.createElement('span');
        try {
          window.katex.render(math, node, { displayMode: display, trust: false, maxSize: 12 });
        } catch {
          node.textContent = math;
        }
      } else {
        node = document.createElement('code');
        node.textContent = token.startsWith('`') ? token.slice(1, -1) : token;
      }
      element.append(node);
      offset = match.index + match[0].length;
    }
    element.append(document.createTextNode(text.slice(offset)));
  }

  window.renderAnswer = (container, answer) => {
    const fragment = document.createDocumentFragment();
    const text = String(answer).replace(/\r\n?/g, '\n').trim();
    const wrapper = text.match(/^`{3,}(?:markdown|md)\s*\n([\s\S]*)\n`{3,}$/i);
    const lines = (wrapper ? wrapper[1] : text).split('\n');
    let paragraph = [];
    let list = null;
    function flush() {
      if (!paragraph.length) return;
      const p = document.createElement('p');
      inline(p, paragraph.join('\n'));
      fragment.append(p);
      paragraph = [];
    }
    for (let i = 0; i < lines.length; i++) {
      let line = lines[i];
      // Some responses use a bold label and put the formula on the same line.
      const label = line.match(/^\s*\*\*(思路|时间复杂度|代码)[：:]?\*\*\s*[：:]?\s*(.*)$/);
      if (label) {
        line = '## ' + label[1];
        if (label[2]) lines.splice(i + 1, 0, label[2]);
      }
      const fence = line.match(/^\s*```(.*)$/);
      if (fence) {
        flush(); list = null;
        const pre = document.createElement('pre');
        if (fence[1].trim()) {
          const label = document.createElement('span');
          label.className = 'code-language';
          label.textContent = fence[1].trim();
          pre.append(label);
        }
        const source = [];
        while (++i < lines.length && !/^\s*```\s*$/.test(lines[i])) source.push(lines[i]);
        const code = document.createElement('code');
        code.textContent = source.join('\n');
        pre.append(code); fragment.append(pre);
        continue;
      }
      if (!line.trim()) { flush(); list = null; continue; }
      const heading = line.match(/^(#{1,6})\s+(.+)$/);
      if (heading) {
        flush(); list = null;
        if (/^(?:思路|时间复杂度|代码)[：:]?$/.test(heading[2].trim().replace(/\*\*/g, ''))) continue;
        const h = document.createElement(`h${Math.max(2, Math.min(heading[1].length, 4))}`);
        inline(h, heading[2]); fragment.append(h);
        continue;
      }
      const item = line.match(/^\s*(?:([-*+])|\d+[.)])\s+(.+)$/);
      if (item) {
        flush();
        const kind = item[1] ? 'ul' : 'ol';
        if (!list || list.tagName.toLowerCase() !== kind) {
          list = document.createElement(kind);
          if (kind === 'ol') list.start = parseInt(line.trim(), 10);
          fragment.append(list);
        }
        const li = document.createElement('li');
        inline(li, item[2]); list.append(li);
        continue;
      }
      list = null; paragraph.push(line);
    }
    flush(); container.replaceChildren(fragment);
  };
})();
