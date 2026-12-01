const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('ocrBridge', {
  onStatus(cb) {
    ipcRenderer.on('ocr-status', (_event, payload) => cb(payload));
  },
  onResult(cb) {
    ipcRenderer.on('ocr-result', (_event, payload) => cb(payload));
  }
});

contextBridge.exposeInMainWorld('llmBridge', {
  sendSelection: selection => ipcRenderer.invoke('llm:selection', selection),
  onStatus(cb) {
    ipcRenderer.on('llm-status', (_event, payload) => cb(payload));
  },
  onResult(cb) {
    ipcRenderer.on('llm-result', (_event, payload) => cb(payload));
  },
  onScroll(cb) {
    ipcRenderer.on('answer-scroll', (_event, payload) => cb(payload));
  }
});

contextBridge.exposeInMainWorld('uiBridge', {
  info: () => ipcRenderer.invoke('ui:info'),
  onOpacity(cb) {
    ipcRenderer.on('opacity', (_event, payload) => cb(payload));
  },
  onToggleSettings(cb) {
    ipcRenderer.on('settings-toggle', () => cb());
  }
});

contextBridge.exposeInMainWorld('configBridge', {
  get: () => ipcRenderer.invoke('config:get'),
  save: (cfg) => ipcRenderer.invoke('config:save', cfg)
});

contextBridge.exposeInMainWorld('interview', {
  ask: (text, mode) => ipcRenderer.invoke('interview:ask', text, mode),
  read: () => ipcRenderer.invoke('interview:ocr'),
  cancel: () => ipcRenderer.invoke('interview:cancel'),
  cameraSettings: () => ipcRenderer.invoke('interview:cameraSettings'),
  get: () => ipcRenderer.invoke('interview:get'),
  save: (prefs, display) => ipcRenderer.invoke('interview:settings', prefs, display),
  onChunk: cb => ipcRenderer.on('llm:chunk', (_e, result) => cb(result))
});
contextBridge.exposeInMainWorld('lanBridge', {
  info: () => ipcRenderer.invoke('lan:info'),
  start: (allow, input) => ipcRenderer.invoke('lan:start', allow, input),
  stop: () => ipcRenderer.invoke('lan:stop'),
  allowCapture: value => ipcRenderer.invoke('lan:permission', value),
  allowInput: value => ipcRenderer.invoke('lan:input', value),
  control: name => ipcRenderer.invoke('lan:control', name),
  copy: url => ipcRenderer.invoke('lan:copy', url)
});
contextBridge.exposeInMainWorld('libraryBridge', {
  run: (action, payload) => ipcRenderer.invoke('library:run', action, payload)
});
contextBridge.exposeInMainWorld('voiceBridge', {
  get: () => ipcRenderer.invoke('voice:get'),
  save: cfg => ipcRenderer.invoke('voice:save', cfg),
  transcribe: bytes => ipcRenderer.invoke('voice:transcribe', bytes),
  ask: text => ipcRenderer.invoke('interview:ask', text, 'interview')
});
