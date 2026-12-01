(() => {
  function createSegmenter(sampleRate, pauseMs, onSegment) {
    // Keep a short pre-roll so the start of a question survives the voice threshold.
    let lead = [], frames = [], samples = 0, quiet = 0, voiced = 0;
    function flush() {
      if (voiced >= sampleRate * 0.12) onSegment(frames, samples, sampleRate);
      lead = []; frames = []; samples = 0; quiet = 0; voiced = 0;
    }
    function push(block) {
      let energy = 0;
      for (const sample of block) energy += sample * sample;
      const speaking = Math.sqrt(energy / block.length) >= 0.012;
      const frame = new Float32Array(block);
      if (!frames.length && !speaking) {
        lead.push(frame);
        if (lead.length * frame.length > sampleRate * 0.24) lead.shift();
        return;
      }
      if (!frames.length) {
        frames = lead; lead = [];
        samples = frames.reduce((count, item) => count + item.length, 0);
      }
      frames.push(frame);
      samples += frame.length;
      if (speaking) { voiced += frame.length; quiet = 0; }
      else quiet += frame.length;
      if (quiet * 1000 >= pauseMs * sampleRate || samples >= sampleRate * 25) flush();
    }
    return { push, flush };
  }

  function encodeWav(frames, samples, rate) {
    const buffer = new ArrayBuffer(44 + samples * 2);
    const view = new DataView(buffer);
    function label(offset, str) {
      for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
    }
    label(0, 'RIFF'); view.setUint32(4, buffer.byteLength - 8, true);
    label(8, 'WAVE'); label(12, 'fmt '); view.setUint32(16, 16, true);
    view.setUint16(20, 1, true); view.setUint16(22, 1, true);
    view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true);
    view.setUint16(32, 2, true); view.setUint16(34, 16, true);
    label(36, 'data'); view.setUint32(40, samples * 2, true);
    let pos = 44;
    for (const frame of frames) {
      for (const value of frame) {
        view.setInt16(pos, Math.max(-1, Math.min(1, value)) * (value < 0 ? 32768 : 32767), true);
        pos += 2;
      }
    }
    return new Uint8Array(buffer);
  }

  function isQuestion(text) {
    return /[?？]|为什么|怎么|怎样|如何|什么|哪些|请问|请解释|能否|能不能|请介绍|介绍一下|谈谈|说说|说一下|讲讲|区别|^(?:tell me|describe|explain|what|why|how|when|where|which|can you|could you|do you|have you)\b/i.test(text);
  }

  function correctTerms(text, rules) {
    const substitutions = new Map();
    for (const line of rules.slice(0, 4000).split(/\r?\n/)) {
      const at = line.indexOf('=');
      if (at < 1) continue;
      const from = line.slice(0, at).trim(), to = line.slice(at + 1).trim();
      if (from && to) substitutions.set(from, to);
    }
    if (!substitutions.size) return text;
    const pattern = [...substitutions.keys()].sort((a, b) => b.length - a.length)
      .map(value => [...value].map(c => '.+*?^${}()|[]\\'.includes(c) ? '\\' + c : c).join('')).join('|');
    return text.replace(new RegExp(pattern, 'gu'), match => substitutions.get(match));
  }

  function openLive({ key, language, endpointing, onInterim, onFinal, onFailure, Socket = WebSocket }) {
    if (!key?.trim()) throw Error('请填写独立的 Deepgram API Key');
    const url = new URL('wss://api.deepgram.com/v1/listen');
    url.search = new URLSearchParams({ model:'nova-3', language, encoding:'linear16',
      sample_rate:'16000', channels:'1', interim_results:'true', diarize:'true',
      punctuate:'true', endpointing:String(endpointing) }).toString();
    const socket = new Socket(url, ['token', key.trim()]);
    let pendingParts = [], opened = false, closing = false, ending;
    let readyResolve, readyReject, endResolve;
    const ready = new Promise((yes, no) => { readyResolve = yes; readyReject = no; });
    const ended = new Promise(resolve => { endResolve = resolve; });
    const dialTimeout = setTimeout(() => fail('连接语音服务超时'), 12000);
    function flush() {
      for (const part of pendingParts) onFinal(part);
      pendingParts = [];
      onInterim('');
    }
    function fail(reason) {
      if (closing) return;
      closing = true; clearTimeout(dialTimeout); clearTimeout(ending);
      readyReject(new Error(reason));
      if (opened) { flush(); onFailure(reason); }
      socket.close(); endResolve();
    }
    function append(speaker, word) {
      if (!word) return;
      const previous = pendingParts.at(-1);
      if (previous && previous.speaker === speaker) {
        const space = /[\p{Script=Latin}\d][.,?!:]?$/u.test(previous.text) && /^[\p{Script=Latin}\d]/u.test(word);
        previous.text += (space ? ' ' : '') + word;
      } else pendingParts.push({ speaker, text: word });
    }
    socket.onopen = () => { clearTimeout(dialTimeout); opened = true; readyResolve(); };
    socket.onerror = () => fail('实时字幕连接失败，请检查网络和 Deepgram 凭据');
    socket.onclose = () => {
      clearTimeout(dialTimeout); clearTimeout(ending);
      if (!closing) {
        closing = true; readyReject(Error('实时字幕连接中断'));
        if (opened) onFailure('实时字幕连接中断，请重新开始收音');
      }
      flush(); endResolve();
    };
    socket.onmessage = event => {
      let data;
      try { data = JSON.parse(event.data); } catch { return fail('实时字幕响应格式异常'); }
      if (data.type === 'Error') return fail('实时字幕服务返回错误，请检查模型和凭据');
      if (data.type !== 'Results') return;
      const result = data.channel?.alternatives?.[0];
      if (!result) return;
      if (data.is_final) {
        if (result.words?.length) {
          for (const word of result.words) append(Number.isInteger(word.speaker) ? word.speaker : null,
            word.punctuated_word || word.word);
        } else append(null, result.transcript);
      }
      onInterim([...pendingParts.map(p => p.text), !data.is_final && result.transcript].filter(Boolean).join(' '));
      if (data.speech_final || data.from_finalize) flush();
    };
    return {
      ready,
      push(block) {
        if (socket.readyState !== 1 || closing) return;
        if (socket.bufferedAmount > 1024 * 1024) return fail('实时字幕上行积压，收音已停止');
        const pcm = new ArrayBuffer(block.length * 2), view = new DataView(pcm);
        for (let i = 0; i < block.length; i++) view.setInt16(i * 2,
          Math.max(-1, Math.min(1, block[i])) * (block[i] < 0 ? 32768 : 32767), true);
        socket.send(pcm);
      },
      close(gracefully) {
        if (closing) return ended;
        closing = true; clearTimeout(dialTimeout);
        readyReject(Error('收音已结束'));
        if (gracefully && socket.readyState === 1) {
          socket.send(JSON.stringify({ type:'CloseStream' }));
          ending = setTimeout(() => { flush(); socket.close(); endResolve(); }, 1800);
        } else {
          pendingParts = []; socket.close(); endResolve();
        }
        return ended;
      }
    };
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { createSegmenter, encodeWav, isQuestion, correctTerms, openLive };
    return;
  }
  const root = document.getElementById('voiceControls');
  if (!root) return;
  root.innerHTML = `
    <label>转写方式 <select data-voice="engine">
      <option value="batch">兼容接口 · 停顿转写</option><option value="live">Deepgram · 实时字幕与说话人分离</option></select></label>
    <div data-voice="liveOptions" hidden>
      <label>Deepgram API Key（仅当前窗口）<input type="password" data-voice="liveKey" autocomplete="off"></label>
      <label>对话语言 <select data-voice="language"><option value="zh-CN">普通话</option><option value="en">英语</option><option value="multi">多语种</option></select></label>
      <label>面试官对应的说话人 <select data-voice="interviewer"><option value="">未指定</option><option value="0">说话人 1</option><option value="1">说话人 2</option><option value="2">说话人 3</option></select></label>
      <p data-voice="interim" aria-live="polite"></p>
    </div>
    <div class="voice-source"><label>收音设备 <select data-voice="device"><option value="default">默认麦克风</option></select></label>
      <button type="button" data-voice="refresh">刷新设备</button></div>
    <div><label>断句停顿 <select data-voice="pause"><option value="350">0.35 秒</option>
      <option value="750" selected>0.75 秒</option><option value="1200">1.2 秒</option><option value="2000">2 秒</option></select></label>
      <label><input data-voice="auto" type="checkbox" checked>自动回答识别到的问题</label></div>
    <label>当前发言人 <select data-voice="speaker"><option>面试官</option><option>候选人</option></select></label>
    <p data-voice="destination"></p>
    <button data-voice="record" type="button" disabled>开始收音</button>
    <button type="button" data-voice="pauseSession" hidden>暂停收音</button>
    <time data-voice="elapsed">00:00</time> <span data-voice="state" role="status"></span><p data-voice="error" role="alert"></p>
    <ol data-voice="segments" aria-label="本次语音转写"></ol>
    <details><summary>语音服务设置</summary>
      <label>接口地址 <input data-voice="url" type="url" spellcheck="false"></label>
      <label>转写模型 <input data-voice="model" spellcheck="false"></label>
      <label>语音 API Key <input data-voice="key" type="password" autocomplete="off"></label>
      <label><input data-voice="removeKey" type="checkbox">清除已存语音密钥</label>
      <label>热词纠正（每行一组）<textarea data-voice="terms" maxlength="4000" placeholder="杰森=JSON"></textarea></label>
      <button type="button" data-voice="save">保存语音设置</button>
    </details>`;
  const control = name => root.querySelector('[data-voice="' + name + '"]');
  const api = window.voiceBridge;
  let recording = null, busy = false, pending = 0, jobs = Promise.resolve(), configured = false;
  let loopback = false, paused = false, elapsed = 0, started = null, timer;
  const terms = control('terms');
  try { terms.value = localStorage.getItem('voice-corrections') || ''; } catch {}
  function showTime() {
    const seconds = Math.floor((elapsed + (started === null ? 0 : performance.now() - started)) / 1000);
    control('elapsed').textContent = [Math.floor(seconds / 60), seconds % 60]
      .map(value => String(value).padStart(2, '0')).join(':');
  }
  function pauseClock() {
    if (started !== null) elapsed += performance.now() - started;
    started = null; clearInterval(timer); showTime();
  }
  const state = message => { control('state').textContent = message; };
  const showError = error => { control('error').textContent = error?.message || String(error); };

  let batchDestination = '';
  function showEngine() {
    const live = control('engine').value === 'live';
    control('liveOptions').hidden = !live;
    control('destination').textContent = live ? '开始后，音频将持续发送至 api.deepgram.com。' : batchDestination;
  }
  control('engine').onchange = showEngine;
  function renderButtons() {
    control('record').disabled = busy || !configured;
    control('record').textContent = (recording || paused) ? '结束收音' : '开始收音';
    control('pauseSession').hidden = !recording && !paused;
    control('pauseSession').disabled = busy;
    control('pauseSession').textContent = paused ? '继续收音' : '暂停收音';
    control('device').disabled = control('pause').disabled = control('engine').disabled = busy || !!recording || paused;
    control('save').disabled = busy || !!recording || pending > 0;
  }
  async function devices() {
    const select = control('device');
    const preferred = select.value;
    const available = await navigator.mediaDevices.enumerateDevices();
    select.replaceChildren(new Option('默认麦克风', 'default'));
    if (loopback) select.add(new Option('系统声音（Windows）', 'system'));
    let count = 0;
    for (const device of available) {
      if (device.kind === 'audioinput' && device.deviceId && device.deviceId !== 'default')
        select.add(new Option(device.label || '麦克风 ' + (++count), device.deviceId));
    }
    if ([...select.options].some(option => option.value === preferred)) select.value = preferred;
  }
  async function loadSettings() {
    const config = await api.get();
    control('url').value = config.baseUrl;
    control('model').value = config.model;
    control('key').value = '';
    control('key').placeholder = config.hasApiKey ? '已保存；更换地址后请重填' : '无鉴权服务可留空';
    control('removeKey').checked = false;
    batchDestination = '开始后，语音片段将发送到 ' + new URL(config.baseUrl).host + '。'; showEngine();
    loopback = config.loopback;
    configured = true;
    renderButtons();
    await devices();
  }
  control('save').onclick = async () => {
    try {
      busy = true; renderButtons();
      await api.save({ baseUrl: control('url').value.trim(), model: control('model').value.trim(),
        apiKey: control('key').value.trim(), removeApiKey: control('removeKey').checked });
      localStorage.setItem('voice-corrections', terms.value);
      await loadSettings(); control('error').textContent = ''; state('语音设置已保存');
    } catch (err) { showError(err); } finally { busy = false; renderButtons(); }
  };
  control('refresh').onclick = () => devices().catch(showError);

  async function ask(text) {
    const response = await api.ask(text);
    if (response?.ok === false) throw new Error(response.error || '提问失败，请重试');
  }
  async function showSegment(text, speaker) {
    const row = document.createElement('li');
    const label = document.createElement('select');
    label.setAttribute('aria-label', '此段发言人');
    for (const name of ['面试官', '候选人']) label.add(new Option(name, name));
    if (speaker.startsWith('说话人')) label.add(new Option(speaker, speaker));
    label.value = speaker;
    row.append(label, document.createTextNode(' ' + text + ' '));
    const button = document.createElement('button');
    button.type = 'button'; button.textContent = '提问';
    button.onclick = () => ask(text).catch(showError);
    row.append(button);
    const list = control('segments');
    list.prepend(row);
    while (list.children.length > 120) list.lastChild.remove();
    if (speaker !== '候选人' && control('auto').checked && isQuestion(text)) await ask(text);
  }
  function queueSegment(frames, count, rate) {
    if (pending >= 6) {
      showError('语音服务处理积压，本次收音已停止。请等待已有片段处理完成。');
      queueMicrotask(() => stop(false));
      return;
    }
    const speaker = control('speaker').value;
    const rules = terms.value;
    const data = encodeWav(frames, count, rate);
    pending++;
    renderButtons();
    jobs = jobs.then(async () => {
      const text = correctTerms(await api.transcribe(data), rules);
      if (!text) return;
      await showSegment(text, speaker);
    }).catch(showError).finally(() => {
      pending--;
      if (!recording && !pending) state(paused ? '已暂停' : '收音已结束');
      renderButtons();
    });
  }
  async function stop(flush = true, pause = false) {
    paused = pause; pauseClock();
    const session = recording;
    if (!session) { state(paused ? '已暂停' : '收音已结束'); renderButtons(); return; }
    recording = null;
    if (session.processor) {
      session.processor.onaudioprocess = null;
      session.processor.disconnect();
    }
    session.source?.disconnect();
    session.gain?.disconnect();
    for (const track of session.stream.getTracks()) { track.onended = null; track.stop(); }
    if (session.context) await session.context.close().catch(() => {});
    if (session.live) await session.live.close(flush);
    else if (flush) session.detector?.flush();
    state(paused ? '已暂停' : pending ? '正在完成转写…' : '收音已结束'); renderButtons();
  }
  async function start() {
    const input = control('device').value;
    const liveMode = control('engine').value === 'live';
    if (liveMode && !control('liveKey').value.trim()) throw Error('请填写 Deepgram 专用 Key');
    const stream = input === 'system'
      ? await navigator.mediaDevices.getDisplayMedia({ audio: true, video: true })
      : await navigator.mediaDevices.getUserMedia({
          audio: { deviceId: input !== 'default' ? { exact: input } : undefined,
            echoCancellation: true, noiseSuppression: true }, video: false
        });
    const active = recording = { stream };
    try {
      const audio = stream.getAudioTracks()[0];
      if (!audio) throw new Error('没有收到音轨，请检查设备与系统录音权限');
      for (const video of stream.getVideoTracks()) { stream.removeTrack(video); video.stop(); }
      const context = active.context = new AudioContext({ sampleRate: 16000 });
      await context.resume();
      active.source = context.createMediaStreamSource(stream);
      if (liveMode) {
        active.live = openLive({
          key:control('liveKey').value, language:control('language').value, endpointing:Number(control('pause').value),
          onInterim:text => { control('interim').textContent = correctTerms(text, terms.value); },
          onFinal:part => {
            const interviewer = control('interviewer').value;
            const speaker = part.speaker === null ? control('speaker').value :
              interviewer === '' ? '说话人 ' + (part.speaker + 1) :
                String(part.speaker) === interviewer ? '面试官' : '候选人';
            const text = correctTerms(part.text, terms.value);
            jobs = jobs.then(() => showSegment(text, speaker)).catch(showError);
          },
          onFailure:message => { showError(message); if (recording === active) void stop(false); }
        });
        await active.live.ready;
        active.detector = active.live;
      } else active.detector = createSegmenter(context.sampleRate, Number(control('pause').value), queueSegment);
      active.processor = context.createScriptProcessor(1024, 1, 1);
      active.processor.onaudioprocess = event => active.detector.push(event.inputBuffer.getChannelData(0));
      active.gain = context.createGain(); active.gain.gain.value = 0;
      active.source.connect(active.processor).connect(active.gain).connect(context.destination);
      audio.onended = () => stop().catch(showError);
      if (!paused) elapsed = 0;
      paused = false; started = performance.now(); timer = setInterval(showTime, 1000); showTime();
      state('收音中'); devices().catch(showError);
    } catch (err) { await stop(false); throw err; }
  }
  control('pauseSession').onclick = async () => {
    busy = true; renderButtons();
    try { if (paused) await start(); else await stop(true, true); }
    catch (err) { showError(err); } finally { busy = false; renderButtons(); }
  };
  control('record').onclick = async () => {
    busy = true; renderButtons(); control('error').textContent = '';
    try { if (recording || paused) await stop(); else await start(); }
    catch (err) { showError(err); } finally { busy = false; renderButtons(); }
  };
  window.addEventListener('pagehide', () => { void stop(false); });
  loadSettings().catch(showError);
})();
