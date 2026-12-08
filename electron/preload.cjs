// Exposes the data-folder calls (electron/files.cjs) to the page as window.dwFiles.
const { contextBridge, ipcRenderer } = require('electron')

// System dictation exists on macOS only; elsewhere the microphone buttons are hidden.
if (process.platform === 'darwin') contextBridge.exposeInMainWorld('dwDictate', () => ipcRenderer.invoke('dw:dictate'))
contextBridge.exposeInMainWorld('dwPlatform', process.platform)
contextBridge.exposeInMainWorld('dwFiles', {
  root: () => ipcRenderer.invoke('dw:root'),
  list: (rel) => ipcRenderer.invoke('dw:list', rel),
  read: (rel) => ipcRenderer.invoke('dw:read', rel),
  readBytes: (rel) => ipcRenderer.invoke('dw:readBytes', rel),
  write: (rel, data) => ipcRenderer.invoke('dw:write', rel, data),
  exists: (rel) => ipcRenderer.invoke('dw:exists', rel),
  trash: (rel) => ipcRenderer.invoke('dw:trash', rel),
  open: (rel) => ipcRenderer.invoke('dw:open', rel),
  openFile: (rel) => ipcRenderer.invoke('dw:openFile', rel),
  rename: (from, to) => ipcRenderer.invoke('dw:rename', from, to),
})
contextBridge.exposeInMainWorld('dwCard', {
  volumes: () => ipcRenderer.invoke('dw:volumes'),
  logs: (volume) => ipcRenderer.invoke('dw:cardLogs', volume),
  read: (volume, rel) => ipcRenderer.invoke('dw:cardRead', volume, rel),
  eject: (volume) => ipcRenderer.invoke('dw:eject', volume),
  open: (volume) => ipcRenderer.invoke('dw:cardOpen', volume),
  grant: (volume, title) => ipcRenderer.invoke('dw:cardGrant', volume, title),
  osRelease: () => ipcRenderer.invoke('dw:osRelease'),
})
// Chat AI mode: Claude Code signed in on this computer (electron/ai.cjs).
contextBridge.exposeInMainWorld('dwAi', {
  status: (again) => ipcRenderer.invoke('dw:aiStatus', again),
  ask: (system, prompt) => ipcRenderer.invoke('dw:aiAsk', system, prompt),
})
// «Инструкция»: opens the bundled HTML manual for the given interface language (electron/docs.cjs).
contextBridge.exposeInMainWorld('dwDocs', { open: (lang) => ipcRenderer.invoke('dw:openDocs', lang) })
contextBridge.exposeInMainWorld('dwOpened', {
  take: () => ipcRenderer.invoke('dw:takeOpened'),
  on: (cb) => ipcRenderer.on('dw:openLog', (_e, log) => cb(log)),
})
// «Обновить приложение» (electron/update.cjs).
contextBridge.exposeInMainWorld('dwUpdate', {
  check: () => ipcRenderer.invoke('dw:updateCheck'),
  install: () => ipcRenderer.invoke('dw:updateInstall'),
  onProgress: (cb) => { const f = (_e, p) => cb(p); ipcRenderer.on('dw:updateProgress', f); return () => ipcRenderer.removeListener('dw:updateProgress', f) },
})
