(() => {
  const $ = id => document.getElementById(id);
  const setStatus = text => { $('status').textContent = text; };
  function openView(name) {
    for (const section of document.querySelectorAll('.view')) section.hidden = section.id !== name;
    for (const tab of document.querySelectorAll('#views button')) tab.setAttribute('aria-pressed', String(tab.dataset.view === name));
    if (name !== 'voice') stopPreview();
    if (name === 'devices') getDevices();
  }
  $('views').addEventListener('click', e => { if (e.target.dataset.view) openView(e.target.dataset.view); });
  let cameraStream, previewId = 0;
  function stopPreview() {
    previewId++;
    cameraStream?.getTracks().forEach(track => track.stop());
    cameraStream = null;
    $('cameraVideo').srcObject = null;
    $('cameraVideo').hidden = true;
    $('cameraPreview').textContent = '打开本机预览';
  }
  window.uiBridge.info().then(({platform}) => {
    $('cameraSettings').hidden = platform !== 'win32';
    if (platform === 'win32') $('cameraNote').textContent = '预览仅在本机显示。支持的设备可在 Windows 工作室效果中开启「眼神交流」，再用实际会议软件检查画面。';
  });
  $('cameraSettings').onclick = () => window.interview.cameraSettings().catch(e => { $('cameraNote').textContent = e.message; });
  $('cameraPreview').onclick = async () => {
    if (cameraStream) return stopPreview();
    const token = ++previewId;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({video:true, audio:false});
      if (token !== previewId) { stream.getTracks().forEach(track => track.stop()); return; }
      cameraStream = stream;
      $('cameraVideo').srcObject = stream;
      $('cameraVideo').hidden = false;
      $('cameraPreview').textContent = '关闭预览';
      stream.getVideoTracks()[0].addEventListener('ended', stopPreview, {once:true});
    } catch { $('cameraNote').textContent = '无法访问摄像头，请检查权限或其他应用是否占用。'; }
  };
  $('cameraTools').ontoggle = () => { if (!$('cameraTools').open) stopPreview(); };
  document.addEventListener('visibilitychange', () => { if (document.hidden) stopPreview(); });
  let latest = null, pinned = false, spokenAnswer = '';
  window.displayInterviewAnswer = (question, answer, complete = false, mode) => {
    latest = { question, answer, complete, mode };
    if (pinned) return;
    $('asked').textContent = question;
    spokenAnswer = answer;
    if (complete) window.renderAnswer($('answer'), answer);
    else $('answer').textContent = answer || '正在生成…';
    if (complete && mode === 'vision' && $('result').classList.contains('ph')) {
      $('desk').classList.add('compact-answer');
    }
    $('answer').classList.remove('ph');
  };
  window.interview.onChunk(({ question, answer }) => window.displayInterviewAnswer(question, answer));
  window.llmBridge.onStatus(({ running }) => { $('halt').hidden = !running; });
  $('halt').onclick = () => window.interview.cancel();
  $('pin').onclick = () => {
    pinned = !pinned;
    $('pin').textContent = pinned ? '解除固定' : '固定答案';
    $('pin').setAttribute('aria-pressed', String(pinned));
    if (!pinned && latest) window.displayInterviewAnswer(latest.question, latest.answer, latest.complete, latest.mode);
  };
  $('speak').onclick = () => {
    const speech = window.speechSynthesis;
    if (!speech) return setStatus('此设备没有语音朗读');
    if (speech.speaking) { speech.cancel(); return; }
    if (spokenAnswer) {
      const phrase = new SpeechSynthesisUtterance(spokenAnswer);
      phrase.lang = $('optLanguage').value === 'English' ? 'en-US' : 'zh-CN';
      phrase.onerror = () => setStatus('朗读未完成，请检查系统语音');
      speech.speak(phrase);
    }
  };
  async function ask(text, mode) {
    try {
      const result = await window.interview.ask(text, mode);
      if (!result.ok) setStatus(result.error);
    } catch (error) { setStatus(error.message); }
  }
  $('askOcr').onclick = () => ask('', 'interview');
  $('askImage').onclick = () => ask('', 'vision');
  $('captureText').onclick = () => window.interview.read().catch(error => setStatus(error.message));
  $('questionForm').onsubmit = e => {
    e.preventDefault();
    const text = $('questionText').value.trim();
    const mode = $('questionMode').value;
    ask(text || (mode === 'practice' ? '请开始或继续我的岗位模拟面试，提出下一题。' : ''), mode);
  };

  const optionFields = { language: 'optLanguage', style: 'optStyle', persona: 'optPersona',
    visionModel: 'optVision', strict: 'optStrict', stream: 'optStream', searchUrl: 'optSearch' };
  async function loadOptions() {
    const { options, displayId, displays } = await window.interview.get();
    for (const [name, id] of Object.entries(optionFields)) {
      const field = $(id);
      field[field.type === 'checkbox' ? 'checked' : 'value'] = options[name];
    }
    $('optDisplay').replaceChildren(new Option('主显示器', ''), ...displays.map(d => new Option(d.label, d.id)));
    $('optDisplay').value = displayId;
  }
  loadOptions().catch(e => { $('optionsStatus').textContent = e.message; });
  $('saveInterview').onclick = async () => {
    const values = {};
    for (const [name, id] of Object.entries(optionFields)) {
      const field = $(id);
      values[name] = field.type === 'checkbox' ? field.checked : field.value;
    }
    try {
      await window.interview.save(values, $('optDisplay').value);
      $('optionsStatus').textContent = '已保存面试选项';
    } catch (error) { $('optionsStatus').textContent = error.message; }
  };

  let enabled = false, changing = false;
  function renderDevices(info) {
    enabled = info.enabled;
    $('lanToggle').textContent = enabled ? '关闭同步并断开设备' : '开启局域网同步';
    $('deviceState').textContent = enabled ? info.clients + ' 台设备在线' : '未开启';
    $('pairDetails').hidden = !enabled;
    $('peerControls').hidden = !enabled;
    if (enabled) { $('remoteCapture').checked = info.allowCapture; $('remoteInput').checked = info.allowInput; }
    $('pairCode').textContent = info.code;
    const current = [...$('lanUrl').options].map(o => o.value);
    if (JSON.stringify(current) !== JSON.stringify(info.urls)) {
      $('lanUrl').replaceChildren(...info.urls.map(url => new Option(url, url)));
    }
  }
  async function getDevices() {
    if (changing) return;
    try { const info = await window.lanBridge.info(); if (!changing) renderDevices(info); }
    catch (error) { $('deviceState').textContent = error.message; }
  }
  $('lanToggle').onclick = async () => {
    changing = true; $('lanToggle').disabled = true;
    try {
      const info = enabled ? await window.lanBridge.stop() : await window.lanBridge.start($('remoteCapture').checked, $('remoteInput').checked);
      renderDevices(info);
      if (!enabled) { $('remoteCapture').checked = false; $('remoteInput').checked = false; }
    } catch (error) { $('deviceState').textContent = error.message; }
    finally { changing = false; $('lanToggle').disabled = false; }
  };
  $('remoteCapture').onchange = async () => {
    if (enabled) {
      try { renderDevices(await window.lanBridge.allowCapture($('remoteCapture').checked)); }
      catch (error) { $('deviceState').textContent = error.message; }
    }
  };
  $('remoteInput').onchange = async () => {
    if (enabled) {
      try { renderDevices(await window.lanBridge.allowInput($('remoteInput').checked)); }
      catch (error) { $('deviceState').textContent = error.message; }
    }
  };
  $('peerControls').onclick = async e => {
    if (!e.target.dataset.remote) return;
    try { await window.lanBridge.control(e.target.dataset.remote); }
    catch (error) { $('deviceState').textContent = error.message; }
  };
  $('copyUrl').onclick = () => window.lanBridge.copy($('lanUrl').value);
  setInterval(() => { if (!$('devices').hidden) getDevices(); }, 3000);
})();
