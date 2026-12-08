// Standalone Drone Workbench: the same web app in an Electron window, with Web Serial enabled.
const { app, BrowserWindow, dialog, ipcMain, Menu, session, shell } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const files = require('./files.cjs')
const card = require('./card.cjs')
const ai = require('./ai.cjs')
const update = require('./update.cjs')
const docs = require('./docs.cjs')

// USB vendors of flight-controller virtual COM ports (STM32, AT32, CP210x, CH34x, FTDI).
const FC_VENDORS = new Set(['0483', '2e3c', '10c4', '1a86', '0403'])

const vendorHex = (p) => Number(p.vendorId ?? 0).toString(16).padStart(4, '0')
// macOS can list a board twice: callout (cu.*) and dial-in (tty.*). Only cu.* opens without waiting for carrier.
const preferCallout = (ports) => ports.filter((p) => !(p.portName?.startsWith('tty.') && ports.some((q) => q.portName === `cu.${p.portName.slice(4)}`)))

// Port choices go to ~/Library/Logs/Drone Workbench/serial.log so a failed connect can be diagnosed remotely.
function logLine(text) {
  try {
    fs.mkdirSync(app.getPath('logs'), { recursive: true })
    fs.appendFileSync(path.join(app.getPath('logs'), 'serial.log'), `${new Date().toISOString()} ${text}\n`)
  } catch { /* logging must never block connecting */ }
}

function logPorts(all, chosen) {
  logLine(`ports=${JSON.stringify(all.map((p) => ({ name: p.portName, vid: vendorHex(p), pid: Number(p.productId ?? 0).toString(16), label: p.displayName })))} chosen=${chosen ?? '-'}`)
}

// Logs double-clicked in Finder (.bfl / .bbl). macOS can send them before the window exists, so they wait
// until the page asks for them; after that each one goes straight to the page.
const LOG_FILE = /\.(bfl|bbl)$/i
const opened = []
let pageReady = null

async function openLog(file) {
  if (!LOG_FILE.test(file)) return
  try {
    const log = { name: path.basename(file), bytes: new Uint8Array(await fs.promises.readFile(file)) }
    if (!pageReady || pageReady.isDestroyed()) return void opened.push(log)
    pageReady.send('dw:openLog', log)
    BrowserWindow.fromWebContents(pageReady)?.focus()
  } catch (e) { logLine(`open ${file}: ${e.message}`) }
}

app.on('open-file', (e, file) => { e.preventDefault(); void openLog(file) })

// Windows passes a double-clicked log on the command line: at start, or to the running copy.
const logsInArgs = (argv) => argv.slice(1).filter((a) => LOG_FILE.test(a))
if (process.platform !== 'darwin') {
  if (!app.requestSingleInstanceLock()) app.quit()
  else {
    for (const f of logsInArgs(process.argv)) void openLog(f)
    app.on('second-instance', (_e, argv) => {
      const win = BrowserWindow.getAllWindows()[0]
      if (win) { if (win.isMinimized()) win.restore(); win.focus() }
      for (const f of logsInArgs(argv)) void openLog(f)
    })
  }
}

const label = (p) => p.displayName || p.portName || `${vendorHex(p)}:${Number(p.productId ?? 0).toString(16)}`

function createWindow() {
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#070b10',
    title: app.getName(),
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    autoHideMenuBar: process.platform !== 'darwin',
    webPreferences: { contextIsolation: true, sandbox: true, preload: path.join(__dirname, 'preload.cjs') },
  })

  // Chrome shows its own port chooser; Electron leaves it to the app.
  win.webContents.session.on('select-serial-port', async (event, portList, _webContents, callback) => {
    event.preventDefault()
    const ports = preferCallout(portList.filter((p) => FC_VENDORS.has(vendorHex(p))))
    const pick = (p) => { logPorts(portList, p?.portName); callback(p ? p.portId : '') }
    if (ports.length <= 1) return pick(ports[0])
    const { response } = await dialog.showMessageBox(win, {
      type: 'question',
      message: app.getName(),
      detail: 'Оберіть польотник / Выберите полётник / Choose the flight controller',
      buttons: [...ports.map(label), 'Cancel'],
      cancelId: ports.length,
    })
    pick(ports[response])
  })

  // External links open in the system browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('file://')) { e.preventDefault(); if (/^https?:/.test(url)) void shell.openExternal(url) }
  })

  void win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'))
}

/**
 * Opened straight from the zip or the flash drive instead of «Программы»: it is not installed and is gone with
 * the drive. Offer to move it into «Программы», replacing the old version there (logs and passports stay).
 * Returns true when the app is being moved and relaunched from there.
 */
function offerInstall() {
  if (process.platform !== 'darwin' || !app.isPackaged || app.isInApplicationsFolder()) return false
  const answer = dialog.showMessageBoxSync({
    type: 'question', buttons: ['Установить в «Программы»', 'Не сейчас'], defaultId: 0, cancelId: 1,
    message: `${app.getName()} открыт не из «Программ»`,
    detail: 'Программа запущена прямо из архива или с флешки — так она не установлена и пропадёт, когда флешку вынут. '
      + 'Установить её в «Программы»? Старая версия там заменится; логи, паспорта дронов и настройки не трогаются.',
  })
  if (answer !== 0) return false
  try {
    return app.moveToApplicationsFolder({
      conflictHandler: (type) => {
        if (type !== 'existsAndRunning') return true
        dialog.showMessageBoxSync({ type: 'warning', message: `Старая версия ${app.getName()} сейчас открыта`, detail: 'Закройте её (⌘Q) и откройте эту ещё раз.' })
        return false
      },
    })
  } catch (e) {
    dialog.showErrorBox('Не получилось установить в «Программы»', String(e?.message ?? e))
    return false
  }
}

app.whenReady().then(() => {
  if (offerInstall()) return
  files.register()
  card.register()
  ai.register()
  update.register()
  docs.register()
  ipcMain.handle('dw:takeOpened', (e) => { pageReady = e.sender; return opened.splice(0) })
  // The microphone buttons start the system dictation (Edit → Start Dictation) in the focused field:
  // offline on Apple Silicon, no microphone access of our own, no Fn key needed.
  ipcMain.handle('dw:dictate', (e) => {
    if (process.platform !== 'darwin') return false
    BrowserWindow.fromWebContents(e.sender)?.focus()
    Menu.sendActionToFirstResponder('startDictation:')
    return true
  })
  const ses = session.defaultSession
  // Serial access is the app's purpose; everything else stays denied.
  ses.setPermissionCheckHandler((_wc, permission) => permission === 'serial' || permission === 'clipboard-sanitized-write')
  ses.setDevicePermissionHandler((details) => {
    // The chooser gets camelCase ports, but this handler gets the raw device record (vendor_id).
    const vid = details.device?.vendor_id ?? details.device?.vendorId ?? 0
    const ok = details.deviceType === 'serial' && FC_VENDORS.has(Number(vid).toString(16).padStart(4, '0'))
    if (!ok) logLine(`permission denied: ${details.deviceType} ${JSON.stringify(details.device)}`)
    return ok
  })
  ses.setPermissionRequestHandler((_wc, permission, callback) => callback(permission === 'clipboard-sanitized-write'))
  createWindow()
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) { pageReady = null; createWindow() } })
})

app.on('window-all-closed', () => app.quit())
