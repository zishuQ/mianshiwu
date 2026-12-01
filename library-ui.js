(() => {
  const root = document.getElementById('libraryControls');
  if (!root) return;
  root.innerHTML = `
    <details><summary>岗位与简历</summary>
      <label>目标岗位<input data-id="role" maxlength="400" placeholder="例如：后端工程师"></label>
      <label>个人背景<textarea data-id="background" maxlength="6000" rows="3"></textarea></label>
      <label class="inline"><input type="checkbox" data-id="include">回答时把岗位、背景和简历相关片段发送给配置的模型</label>
      <button type="button" data-act="profile">保存个人资料</button>
      <p data-id="resume"></p>
      <button type="button" data-act="import">导入简历</button>
      <button type="button" data-act="removeResume">移除简历</button>
    </details>
    <details><summary>个人题库</summary>
      <label>关联题库条数（1–10）<input data-id="retrieval" type="number" min="1" max="10" step="1"></label>
      <button type="button" data-act="setRetrieval">保存关联条数</button>
      <button type="button" data-act="importCards">导入个人题库</button>
      <p>JSON 使用 question、answer 字段的数组。TXT 可用“问：”和“答：”分行，Markdown 可用标题作问题、正文作答案。</p>
      <label>搜索题目或答案<input data-id="query" type="search" maxlength="500"></label>
      <label>检索结果<select data-id="cards" size="4"></select></label>
      <label>问题<input data-id="question" maxlength="1000"></label>
      <label>参考答案<textarea data-id="answer" maxlength="8000" rows="4"></textarea></label>
      <button type="button" data-act="newCard">清空编辑框</button>
      <button type="button" data-act="saveCard">保存题目</button>
      <button type="button" data-act="deleteCard">删除题目</button>
    </details>
    <details><summary>岗位模拟练习</summary>
      <label>练习方向<select data-id="track"></select></label>
      <label>起始题<select data-id="seed"></select></label>
      <button type="button" data-act="practice">开始模拟面试</button>
    </details>
    <details data-id="history"><summary>面试记录与复盘</summary>
      <label>新会话名称<input data-id="name" maxlength="120" placeholder="留空按时间命名"></label>
      <button type="button" data-act="newSession">开始新会话</button>
      <label>历史会话<select data-id="sessions"></select></label>
      <button type="button" data-act="activate">继续此会话</button>
      <button type="button" data-act="export">导出 Markdown</button>
      <button type="button" data-act="review">用模型复盘</button>
      <button type="button" data-act="removeSession">删除会话</button>
      <pre data-id="transcript" style="max-height:220px;overflow:auto"></pre>
    </details>
    <p data-id="notice" role="status"></p>`;
  const el = Object.fromEntries([...root.querySelectorAll('[data-id]')].map(node => [node.dataset.id, node]));
  const run = (action, value) => window.libraryBridge.run(action, value);
  let practiceBank = {};
  function showSeeds() {
    el.seed.replaceChildren(...(practiceBank[el.track.value] || []).map(question => option(question, question)));
  }
  el.track.addEventListener('change', showSeeds);
  let cardId = null;
  let cards = [];
  let queryVersion = 0;
  function option(value, label) {
    const node = document.createElement('option');
    node.value = value;
    node.textContent = label;
    return node;
  }
  function setResume(profile) {
    el.resume.textContent = profile.resumeName ? profile.resumeName + ' · ' + profile.resumeLength + ' 字' : '尚未导入简历';
  }
  async function search() {
    const version = ++queryVersion;
    const result = await run('search', el.query.value);
    if (version !== queryVersion) return;
    cards = result;
    el.cards.replaceChildren(...cards.map(card => option(card.id, card.question)));
    el.cards.value = cardId || '';
  }
  async function transcript() {
    const id = el.sessions.value;
    const content = id ? await run('transcript', id) : '';
    if (id === el.sessions.value) el.transcript.textContent = content;
  }
  async function refreshHistory(data) {
    const db = data || await run('summary');
    const last = el.sessions.value;
    el.sessions.replaceChildren(...db.sessions.map(s => option(s.id,
      (db.active === s.id ? '当前 · ' : '') + s.name + '（' + s.count + '）')));
    if (db.sessions.some(s => s.id === last)) el.sessions.value = last;
    else if (db.active) el.sessions.value = db.active;
    await transcript();
  }
  function resetCard() {
    cardId = null;
    el.cards.value = '';
    el.question.value = '';
    el.answer.value = '';
  }
  function report(error) {
    el.notice.textContent = String(error.message || error).replace(/^Error invoking remote method '[^']+': Error: /, '');
  }
  el.query.addEventListener('input', () => search().catch(report));
  el.cards.addEventListener('change', () => {
    const card = cards.find(row => row.id === el.cards.value);
    if (card) {
      cardId = card.id;
      el.question.value = card.question;
      el.answer.value = card.answer;
    }
  });
  el.sessions.addEventListener('change', () => transcript().catch(report));
  el.history.addEventListener('toggle', () => { if (el.history.open) refreshHistory().catch(report); });
  window.llmBridge.onResult(result => { if (result.ok && el.history.open) refreshHistory().catch(report); });
  root.addEventListener('click', async event => {
    const button = event.target.closest('button[data-act]');
    if (!button) return;
    el.notice.textContent = '';
    button.disabled = true;
    try {
      const id = el.sessions.value;
      switch (button.dataset.act) {
        case 'profile':
          await run('saveProfile', { role: el.role.value, background: el.background.value, include: el.include.checked });
          el.notice.textContent = '个人资料已保存'; break;
        case 'import': {
          const profile = await run('importResume');
          if (profile) setResume(profile);
          break;
        }
        case 'removeResume':
          if (confirm('移除已导入的简历文字？')) {
            await run('removeResume'); setResume((await run('summary')).profile);
          }
          break;
        case 'setRetrieval':
          await run('setRetrieval', Number(el.retrieval.value));
          el.notice.textContent = '关联检索条数已保存'; break;
        case 'importCards': {
          const result = await run('importCards');
          if (result) {
            await search();
            el.notice.textContent = '已导入 ' + result.added + ' 题，跳过 ' + result.skipped + ' 道重复题';
          }
          break;
        }
        case 'practice': {
          const question = el.seed.value;
          if (!question) throw Error('请选择练习题');
          await run('newSession', el.track.value + '模拟练习');
          el.sessions.value = '';
          await refreshHistory();
          const result = await window.interview.ask('请以这道题开始模拟面试，等待我作答再追问：' + question, 'practice');
          if (!result?.ok) throw Error(result?.error || '启动模拟面试失败');
          el.notice.textContent = '首题已生成，请回到问答台作答并使用模拟面试模式继续'; break;
        }
        case 'saveCard':
          cardId = await run('saveCard', { id: cardId, question: el.question.value, answer: el.answer.value });
          await search(); el.notice.textContent = '题目已保存'; break;
        case 'newCard': resetCard(); break;
        case 'deleteCard':
          if (!cardId) throw Error('请先选中要删除的题目');
          if (confirm('删除所选题目？')) { await run('deleteCard', cardId); resetCard(); await search(); }
          break;
        case 'newSession':
          await run('newSession', el.name.value); el.sessions.value = ''; el.name.value = ''; await refreshHistory(); break;
        case 'activate':
          if (!id) throw Error('请选择会话');
          await run('activate', id); await refreshHistory(); break;
        case 'export':
          if (!id) throw Error('请选择会话');
          if (await run('export', id)) el.notice.textContent = '记录已导出';
          break;
        case 'review': {
          if (!id) throw Error('请选择要复盘的会话');
          const session = (await run('summary')).sessions.find(s => s.id === id);
          if (!session?.count) throw Error('该会话还没有问答记录');
          const result = await window.interview.ask(id, 'review');
          if (!result?.ok) throw Error(result?.error || '生成复盘失败');
          await transcript();
          el.notice.textContent = '复盘已生成，可在本页记录末尾查看'; break;
        }
        case 'removeSession':
          if (!id) throw Error('请选择会话');
          if (confirm('删除所选会话及其全部记录？')) { await run('removeSession', id); await refreshHistory(); }
          break;
      }
    } catch (error) { report(error); }
    finally { button.disabled = false; }
  });
  (async () => {
    const data = await run('summary');
    practiceBank = data.practiceBank;
    el.track.replaceChildren(...Object.keys(practiceBank).map(track => option(track, track)));
    showSeeds();
    el.retrieval.value = data.retrieval;
    el.role.value = data.profile.role;
    el.background.value = data.profile.background;
    el.include.checked = data.profile.include;
    setResume(data.profile);
    await Promise.all([refreshHistory(data), search()]);
  })().catch(report);
})();
