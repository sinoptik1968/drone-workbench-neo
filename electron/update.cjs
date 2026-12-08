// «Обновить приложение»: the newest release of this program on GitHub, downloaded, checked against GitHub's
// SHA-256 of the file, then installed over this copy once the app has closed, and opened again.
//
// package.json says where: "updateRepo" (owner/name) and "updateTag" (tag prefix of this program's releases,
// e.g. "check-v" or "next-v": the three programs share one repository). A private repository is read with the
// GitHub sign-in already on this computer (the `gh` tool); its token goes only to api.github.com.
const { app, ipcMain } = require('electron')
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { spawn, execFileSync } = require('node:child_process')
const semver = require('semver')

const pkg = require('../package.json')
const REPO = pkg.updateRepo
const TAG = pkg.updateTag ?? 'v'
const API = 'https://api.github.com'
const UA = 'drone-workbench-updater'

/** GitHub sign-in of this computer, if the gh tool is there and signed in (private repositories need it). */
function token() {
  // Homebrew on Apple silicon / Intel, or ~/.local/bin where the flash drive's «Подключить обновления» puts it.
  for (const gh of ['/opt/homebrew/bin/gh', '/usr/local/bin/gh', require('node:path').join(require('node:os').homedir(), '.local', 'bin', 'gh'), 'gh']) {
    try { return execFileSync(gh, ['auth', 'token'], { encoding: 'utf8', timeout: 5000 }).trim() || null } catch { /* next */ }
  }
  return null
}

const apiHeaders = (auth) => ({ 'User-Agent': UA, Accept: 'application/vnd.github+json', ...(auth ? { Authorization: `Bearer ${auth}` } : {}) })

/** The file of a release meant for this computer. */
const assetFor = (assets) => assets.find((a) => process.platform === 'darwin' ? /mac\.zip$/i.test(a.name) : /windows-setup\.exe$/i.test(a.name))

/** The file found by the last check: install uses only this, never an address from the page. */
let found = null

async function check() {
  found = null
  const current = app.getVersion()
  if (!REPO) return { current, error: 'no-repo' }
  const auth = token()
  let res
  try { res = await fetch(`${API}/repos/${REPO}/releases?per_page=50`, { headers: apiHeaders(auth) }) } catch { return { current, error: 'offline' } }
  if (res.status === 404) return { current, error: auth ? 'none' : 'private' }
  if (!res.ok) return { current, error: `http-${res.status}` }
  const releases = (await res.json()).filter((r) => !r.draft && String(r.tag_name).startsWith(TAG))
  // Newest version of this program (not the newest release of the repository).
  let best = null, bestV = null
  for (const r of releases) {
    const v = semver.valid(String(r.tag_name).slice(TAG.length))
    if (v && (!bestV || semver.gt(v, bestV))) { best = r; bestV = v }
  }
  if (!best) return { current, error: 'none' }
  const asset = assetFor(best.assets ?? [])
  const newer = semver.gt(bestV, current)
  if (newer && asset) found = { name: path.basename(asset.name), api: asset.url, size: asset.size, digest: asset.digest ?? null, auth }
  return { current, latest: bestV, notes: String(best.body ?? ''), newer, asset: asset ? { name: asset.name, size: asset.size } : null }
}

/** Downloads the file, reporting progress 0..1, and checks its SHA-256 when GitHub gives one. */
async function download(asset, onProgress) {
  const dir = path.join(app.getPath('temp'), 'dw-update')
  fs.rmSync(dir, { recursive: true, force: true })
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, asset.name)
  // The API answers with a redirect to the file storage; the sign-in must not travel there.
  const first = await fetch(asset.api, { headers: { ...apiHeaders(asset.auth), Accept: 'application/octet-stream' }, redirect: 'manual' })
  const res = first.status >= 300 && first.status < 400 && first.headers.get('location')
    ? await fetch(first.headers.get('location'), { headers: { 'User-Agent': UA } })
    : first
  if (!res.ok || !res.body) throw new Error(`download ${res.status}`)
  const out = fs.createWriteStream(file)
  const hash = crypto.createHash('sha256')
  const reader = res.body.getReader()
  let got = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    hash.update(value); got += value.length
    if (!out.write(value)) await new Promise((ok) => out.once('drain', ok))
    onProgress(asset.size ? got / asset.size : 0)
  }
  await new Promise((ok, fail) => out.end((e) => (e ? fail(e) : ok())))
  if (asset.digest && asset.digest !== `sha256:${hash.digest('hex')}`) throw new Error('checksum')
  return file
}

/** The .app bundle this copy runs from. */
const bundlePath = () => path.resolve(app.getPath('exe'), '..', '..', '..')

/** Mac: unpack, then after the app quits copy the new bundle over this one and open it. */
function installMac(zip) {
  const dir = path.dirname(zip), unpacked = path.join(dir, 'new')
  execFileSync('/usr/bin/ditto', ['-x', '-k', zip, unpacked])
  const name = fs.readdirSync(unpacked).find((f) => f.endsWith('.app'))
  if (!name) throw new Error('no app in the archive')
  const source = path.join(unpacked, name)
  execFileSync('/usr/bin/xattr', ['-dr', 'com.apple.quarantine', source])
  const target = bundlePath()
  const script = path.join(dir, 'install.sh')
  fs.writeFileSync(script, [
    '#!/bin/sh',
    `while kill -0 ${process.pid} 2>/dev/null; do sleep 0.3; done`,
    `/usr/bin/rsync -a --delete "${source}/" "${target}/" && /usr/bin/open "${target}"`,
  ].join('\n'))
  spawn('/bin/sh', [script], { detached: true, stdio: 'ignore' }).unref()
  app.quit()
}

/** Windows: the installer replaces this copy by itself (silent, then starts the app). */
function installWin(exe) {
  spawn(exe, ['/S', '--force-run'], { detached: true, stdio: 'ignore' }).unref()
  app.quit()
}

exports.register = () => {
  ipcMain.handle('dw:updateCheck', () => check())
  ipcMain.handle('dw:updateInstall', async (e) => {
    if (!app.isPackaged) return { error: 'dev' }
    if (!found || !found.api.startsWith(`${API}/repos/${REPO}/releases/assets/`)) return { error: 'no-update' }
    try {
      const file = await download(found, (p) => { if (!e.sender.isDestroyed()) e.sender.send('dw:updateProgress', p) })
      if (process.platform === 'darwin') installMac(file); else installWin(file)
      return { ok: true }
    } catch (err) {
      return { error: err?.message === 'checksum' ? 'checksum' : String(err?.message ?? err) }
    }
  })
}
