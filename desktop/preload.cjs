const { contextBridge, ipcRenderer } = require('electron');
const network = ipcRenderer.sendSync('network:info');
if (network) contextBridge.exposeInMainWorld('blinkflowNetwork', network);
contextBridge.exposeInMainWorld('blinkflowStorage', {
  info: () => ipcRenderer.invoke('storage:info'),
  open: () => ipcRenderer.invoke('storage:open'),
  clear: () => ipcRenderer.invoke('storage:clear'),
});

contextBridge.exposeInMainWorld('blinkflowDesktop', {
  exportDirectoryBundle: (folders) => ipcRenderer.invoke('fs:export-directory-bundle', folders),
  saveJsonFile: (suggestedName, json) => ipcRenderer.invoke('fs:save-json-file', suggestedName, json),
});

contextBridge.exposeInMainWorld('blinkflowDownloads', { saveImages: (files) => ipcRenderer.invoke('downloads:images', files) });

contextBridge.exposeInMainWorld('blinkflowClipboard', {
  write: (payload) => ipcRenderer.invoke('clipboard:write', payload),
  read: () => ipcRenderer.invoke('clipboard:read'),
  peek: () => ipcRenderer.sendSync('clipboard:peek'),
});

contextBridge.exposeInMainWorld('blinkflowTheme', { set: (theme) => ipcRenderer.invoke('theme:set', theme) });

contextBridge.exposeInMainWorld('blinkflowUpdater', {
  hot: (version) => ipcRenderer.invoke('update:hot', version),
  install: (version) => ipcRenderer.invoke('update:install', version),
  onProgress: (handler) => { const listener = (_event, progress) => handler(progress); ipcRenderer.on('update:progress', listener); return () => ipcRenderer.removeListener('update:progress', listener); },
});

contextBridge.exposeInMainWorld('blinkflowApp', {
  onCloseRequest: (handler) => { const listener = () => handler(); ipcRenderer.on('app:close-request', listener); return () => ipcRenderer.removeListener('app:close-request', listener); },
  confirmClose: () => ipcRenderer.send('app:confirm-close'),
});

contextBridge.exposeInMainWorld('blinkflowHarness', {
  open: (options) => ipcRenderer.invoke('harness:open', options),
  addReferences: (options) => ipcRenderer.invoke('harness:references-add', options),
  publishSelection: (state) => ipcRenderer.send('harness:selection', state),
  publishModels: (state) => ipcRenderer.send('harness:models', state),
  onImageModel: (handler) => { const listener = (_event, value) => handler(value); ipcRenderer.on('harness:image-model', listener); return () => ipcRenderer.removeListener('harness:image-model', listener); },
  onTool: (handler) => { const listener = (_event, request) => handler(request); ipcRenderer.on('harness:tool', listener); return () => ipcRenderer.removeListener('harness:tool', listener); },
  onCancel: (handler) => { const listener = (_event, id) => handler(id); ipcRenderer.on('harness:cancel', listener); return () => ipcRenderer.removeListener('harness:cancel', listener); },
  respond: (id, result) => ipcRenderer.send('harness:response', id, result),
});

contextBridge.exposeInMainWorld('blinkflowBrowser', {
  openTab: (payload) => ipcRenderer.invoke('browser:open-tab', payload),
  closeTab: (payload) => ipcRenderer.invoke('browser:close-tab', payload),
  listTabs: () => ipcRenderer.invoke('browser:list-tabs'),
  setLayout: (payload) => ipcRenderer.invoke('browser:set-layout', payload),
  navigate: (payload) => ipcRenderer.invoke('browser:navigate', payload),
  control: (payload) => ipcRenderer.invoke('browser:control', payload),
  setTaskActive: (payload) => ipcRenderer.invoke('browser:set-task-active', payload),
  evalScript: (payload) => ipcRenderer.invoke('browser:eval', payload),
  cdpInput: (payload) => ipcRenderer.invoke('browser:cdp-input', payload),
  writeTempFiles: (payload) => ipcRenderer.invoke('browser:write-temp-files', payload),
  cleanupTempFiles: (payload) => ipcRenderer.invoke('browser:cleanup-temp-files', payload),
  armDownload: (payload) => ipcRenderer.invoke('browser:arm-download', payload),
  waitDownload: (payload) => ipcRenderer.invoke('browser:wait-download', payload),
  cancelDownload: (payload) => ipcRenderer.invoke('browser:cancel-download', payload),
  sessionFetch: (payload) => ipcRenderer.invoke('browser:session-fetch', payload),
  checkCookies: (payload) => ipcRenderer.invoke('browser:check-cookies', payload),
  onTabEvent: (handler) => {
    const listener = (_event, data) => handler(data);
    ipcRenderer.on('browser:tab-event', listener);
    return () => ipcRenderer.removeListener('browser:tab-event', listener);
  },
});

contextBridge.exposeInMainWorld('channelWebview', {
  getEngineInfo: () => ipcRenderer.invoke('channel:engine-info'),
  openSite: (payload) => ipcRenderer.invoke('channel:open-site', payload),
  setLayout: (payload) => ipcRenderer.invoke('channel:set-layout', payload),
  navigate: (payload) => ipcRenderer.invoke('channel:navigate', payload),
  reload: (payload) => ipcRenderer.invoke('channel:reload', payload),
  checkHealth: (payload) => ipcRenderer.invoke('channel:check-health', payload),
  captureVisibleDropdownOptions: (payload) => ipcRenderer.invoke('channel:capture-dropdowns', payload),
  captureLatestBatchImages: (payload) => ipcRenderer.invoke('channel:capture-latest-images', payload),
  fillPrompt: (payload) => ipcRenderer.invoke('channel:fill-prompt', payload),
  uploadImages: (payload) => ipcRenderer.invoke('channel:upload-images', payload),
  readModelOverrides: () => ipcRenderer.invoke('channel:read-model-overrides'),
  writeModelOverrides: (data) => ipcRenderer.invoke('channel:write-model-overrides', data),
  flushProfiles: () => ipcRenderer.invoke('channel:flush-profiles'),
  onHealthChanged: (handler) => {
    const listener = (_event, data) => handler(data);
    ipcRenderer.on('channel:health-changed', listener);
    return () => ipcRenderer.removeListener('channel:health-changed', listener);
  },
  onDropdownDetected: (handler) => {
    const listener = (_event, data) => handler(data);
    ipcRenderer.on('channel:dropdown-detected', listener);
    return () => ipcRenderer.removeListener('channel:dropdown-detected', listener);
  },
  onDownloadBatchCompleted: (handler) => {
    const listener = (_event, data) => handler(data);
    ipcRenderer.on('channel:download-batch-completed', listener);
    return () => ipcRenderer.removeListener('channel:download-batch-completed', listener);
  },
});
