// «Инструкция»: opens the bundled HTML manual (docs/instruction-<lang>.html) in a separate window.
// The files are self-contained (inline CSS, no local assets); links inside open in the system browser.
const { app, BrowserWindow, ipcMain, shell } = require('electron')
const fs = require('node:fs')
const path = require('node:path')

// Languages that have an instruction file (same codes as the interface, src/i18n.tsx).
const LANGS = new Set(['uk', 'ru', 'en', 'pl', 'de', 'es', 'pt', 'fr', 'it', 'zh', 'ja'])
const docsDir = () => path.join(__dirname, '..', 'docs')

// The asked language, then English, then Russian — whichever file is actually present.
function fileFor(lang) {
  for (const l of [String(lang || ''), 'en', 'ru']) {
    if (!LANGS.has(l)) continue
    const f = path.join(docsDir(), `instruction-${l}.html`)
    if (fs.existsSync(f)) return f
  }
  return null
}

let winRef = null

function register() {
  ipcMain.handle('dw:openDocs', (_e, lang) => {
    const file = fileFor(lang)
    if (!file) throw new Error('instruction file not found')
    if (winRef && !winRef.isDestroyed()) { void winRef.loadFile(file); winRef.focus(); return }
    const win = new BrowserWindow({
      width: 860,
      height: 980,
      minWidth: 480,
      minHeight: 400,
      title: app.getName(),
      backgroundColor: '#ffffff',
      autoHideMenuBar: true,
      webPreferences: { contextIsolation: true, sandbox: true },
    })
    // Links inside the manual (Telegram, GitHub, Monobank) open in the system browser, never in this window.
    win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) void shell.openExternal(url); return { action: 'deny' } })
    win.webContents.on('will-navigate', (e, url) => {
      if (!url.startsWith('file://')) { e.preventDefault(); if (/^https?:/.test(url)) void shell.openExternal(url) }
    })
    winRef = win
    win.on('closed', () => { if (winRef === win) winRef = null })
    void win.loadFile(file)
  })
}

module.exports = { register }
