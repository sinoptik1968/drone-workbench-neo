// The FC's SD card as a flash drive (Betaflight mass-storage mode): find the new disk, list its Blackbox logs,
// read one, eject the disk. A disk is a name in /Volumes on macOS and a drive letter («E:») on Windows; only
// paths inside that disk are reachable, read-only.
const { BrowserWindow, dialog, ipcMain, shell } = require('electron')
const { execFile } = require('node:child_process')
const fs = require('node:fs/promises')
const path = require('node:path')

const VOLUMES = '/Volumes'
const LOG = /\.(bfl|bbl|txt)$/i
const WIN = process.platform === 'win32'

function inVolume(volume, rel = '') {
  const ok = WIN ? /^[D-Z]:$/.test(volume ?? '') : !!volume && !volume.includes('/') && !volume.startsWith('.')
  if (!ok) throw new Error(`bad disk name: ${volume}`)
  const base = WIN ? `${volume}\\` : path.join(VOLUMES, volume)
  const full = path.resolve(base, rel)
  const root = base.endsWith(path.sep) ? base : base + path.sep
  if (full !== base && full !== root.slice(0, -1) && !full.startsWith(root)) throw new Error(`path outside the disk: ${rel}`)
  return full
}

async function logsIn(dir, rel) {
  // A missing folder is fine; anything else (macOS refusing access to the disk) must reach the pilot.
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch((e) => { if (e.code === 'ENOENT') return []; throw new Error(e.code || e.message) })
  const out = []
  for (const d of entries) {
    if (!d.isFile() || d.name.startsWith('.') || !LOG.test(d.name)) continue
    const st = await fs.stat(path.join(dir, d.name)).catch(() => null)
    // Betaflight leaves empty files when the card was busy; skip them.
    if (st && st.size > 0) out.push({ path: rel ? `${rel}/${d.name}` : d.name, size: st.size, mtime: st.mtimeMs })
  }
  return out
}

function register() {
  // Kernel version (Darwin 25 = macOS 26): the FC's mass-storage mode hangs the disk system on newer macOS.
  ipcMain.handle('dw:osRelease', () => require('node:os').release())
  // Mounted disks (names only), without the system disk.
  ipcMain.handle('dw:volumes', async () => {
    // Windows: every drive letter that answers, except the system drive (C:) and floppies.
    if (WIN) {
      const letters = 'DEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((l) => `${l}:`)
      const present = await Promise.all(letters.map((d) => fs.access(`${d}\\`).then(() => d, () => null)))
      return present.filter(Boolean)
    }
    const entries = await fs.readdir(VOLUMES, { withFileTypes: true }).catch(() => [])
    return entries.filter((d) => d.isDirectory() && !d.name.startsWith('.')).map((d) => d.name)
  })
  // Betaflight writes /LOGS/LOG00001.BFL; some boards put logs at the root.
  ipcMain.handle('dw:cardLogs', async (_e, volume) => {
    const root = inVolume(volume)
    return [...(await logsIn(path.join(root, 'LOGS'), 'LOGS')), ...(await logsIn(root, ''))]
  })
  ipcMain.handle('dw:cardRead', async (_e, volume, rel) => {
    if (!LOG.test(rel)) throw new Error(`not a log file: ${rel}`)
    return new Uint8Array(await fs.readFile(inVolume(volume, rel)))
  })
  // When macOS refuses direct access (its permission prompt can fail to appear), choosing the card's folder
  // in the system open dialog is the pilot's own consent, and macOS lets the app read it from then on.
  ipcMain.handle('dw:cardGrant', async (e, volume, title) => {
    const root = inVolume(volume)
    const logsDir = path.join(root, 'LOGS')
    const start = await fs.stat(logsDir).then(() => logsDir, () => root)
    const win = BrowserWindow.fromWebContents(e.sender)
    const { canceled } = await dialog.showOpenDialog(win, { title, message: title, defaultPath: start, properties: ['openDirectory'] })
    if (canceled) return null
    return [...(await logsIn(logsDir, 'LOGS')), ...(await logsIn(root, ''))]
  })
  ipcMain.handle('dw:cardOpen', async (_e, volume) => { const err = await shell.openPath(inVolume(volume)); if (err) throw new Error(err) })
  ipcMain.handle('dw:eject', (_e, volume) => new Promise((resolve, reject) => {
    const disk = inVolume(volume)
    const done = (err, _out, stderr) => (err ? reject(new Error(stderr || err.message)) : resolve())
    // Windows: the same «Eject» as in Explorer's right-click menu.
    if (WIN) execFile('powershell.exe', ['-NoProfile', '-Command', `(New-Object -ComObject Shell.Application).Namespace(17).ParseName('${volume}').InvokeVerb('Eject')`], done)
    else execFile('/usr/sbin/diskutil', ['eject', disk], done)
  }))
}

module.exports = { register }
