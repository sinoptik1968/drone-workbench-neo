// Data folder of the standalone app: ~/Drone Workbench, one subfolder per drone. Local to this computer
// (the home folder is not part of iCloud "Desktop & Documents"). Every path is relative to the root and
// may not leave it.
const { app, ipcMain, shell } = require('electron')
const fs = require('node:fs/promises')
const path = require('node:path')

const root = () => path.join(app.getPath('home'), 'Drone Workbench')

function resolve(rel) {
  const full = path.resolve(root(), rel ?? '')
  if (full !== root() && !full.startsWith(root() + path.sep)) throw new Error(`path outside the data folder: ${rel}`)
  return full
}

const missing = (e) => e && e.code === 'ENOENT'

function register() {
  ipcMain.handle('dw:root', async () => { await fs.mkdir(root(), { recursive: true }); return root() })
  ipcMain.handle('dw:list', async (_e, rel) => {
    try {
      const entries = await fs.readdir(resolve(rel), { withFileTypes: true })
      return entries.filter((d) => !d.name.startsWith('.')).map((d) => ({ name: d.name, dir: d.isDirectory() }))
    } catch (e) { if (missing(e)) return []; throw e }
  })
  ipcMain.handle('dw:read', async (_e, rel) => {
    try { return await fs.readFile(resolve(rel), 'utf8') } catch (e) { if (missing(e)) return null; throw e }
  })
  ipcMain.handle('dw:readBytes', async (_e, rel) => {
    try { return new Uint8Array(await fs.readFile(resolve(rel))) } catch (e) { if (missing(e)) return null; throw e }
  })
  ipcMain.handle('dw:write', async (_e, rel, data) => {
    const file = resolve(rel)
    await fs.mkdir(path.dirname(file), { recursive: true })
    // Write then rename, so a crash never leaves a half-written history or passport.
    const tmp = `${file}.tmp`
    await fs.writeFile(tmp, typeof data === 'string' ? data : Buffer.from(data))
    await fs.rename(tmp, file)
  })
  ipcMain.handle('dw:exists', async (_e, rel) => fs.access(resolve(rel)).then(() => true, () => false))
  // Removal always goes to the Trash, so the pilot can still change their mind.
  ipcMain.handle('dw:trash', async (_e, rel) => {
    const full = resolve(rel)
    if (full === root()) throw new Error('refusing to trash the data folder itself')
    if (await fs.access(full).then(() => true, () => false)) await shell.trashItem(full)
  })
  ipcMain.handle('dw:rename', async (_e, from, to) => {
    const src = resolve(from), dst = resolve(to)
    if (src === root() || dst === root()) throw new Error('refusing to rename the data folder itself')
    if (await fs.access(dst).then(() => true, () => false)) throw new Error(`already exists: ${to}`)
    await fs.rename(src, dst)
  })
  // A file in the data folder, in its usual app (the pilot memo opens in TextEdit / Notepad).
  ipcMain.handle('dw:openFile', async (_e, rel) => {
    const err = await shell.openPath(resolve(rel))
    if (err) throw new Error(err)
  })
  ipcMain.handle('dw:open', async (_e, rel) => {
    const full = resolve(rel)
    await fs.mkdir(full, { recursive: true })
    const err = await shell.openPath(full)
    if (err) throw new Error(err)
  })
}

module.exports = { register }
