// The chat's AI mode: Claude Code, installed and signed in on this computer, answers with the pilot's own
// subscription. Without it the page uses the offline commands. The answer is only a proposal: the page
// checks every `set` line against the app's list and the pilot writes it with the usual confirmation.
const { execFile } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { ipcMain } = require('electron')

const home = os.homedir()
// Apps started from Finder get a short PATH, so the usual install places are tried by name.
function candidates() {
  const dirs = [path.join(home, '.local', 'bin'), path.join(home, '.claude', 'local'), '/opt/homebrew/bin', '/usr/local/bin',
    path.join(home, '.npm-global', 'bin'), ...(process.env.PATH ?? '').split(path.delimiter)]
  const exe = process.platform === 'win32' ? ['claude.exe', 'claude.cmd'] : ['claude']
  const out = dirs.flatMap((d) => exe.map((e) => path.join(d, e)))
  // The copy bundled with the Claude desktop app works once Claude Code is signed in on this Mac.
  const bundled = path.join(home, 'Library', 'Application Support', 'Claude', 'claude-code')
  try {
    for (const v of fs.readdirSync(bundled).sort().reverse()) {
      for (const h of fs.readdirSync(path.join(bundled, v))) out.push(path.join(bundled, v, h, 'claude.app', 'Contents', 'MacOS', 'claude'))
    }
  } catch { /* no desktop app */ }
  return [...new Set(out)].filter((f) => { try { return fs.statSync(f).isFile() } catch { return false } })
}

const run = (bin, args, input, timeout) => new Promise((resolve) => {
  const child = execFile(bin, args, { cwd: os.tmpdir(), timeout, maxBuffer: 4 << 20, env: { ...process.env, PATH: `${path.dirname(bin)}${path.delimiter}${process.env.PATH ?? ''}` } },
    (err, stdout, stderr) => resolve({ err, stdout: String(stdout), stderr: String(stderr) }))
  if (input !== undefined) { child.stdin.end(input) }
})

let found = null
/** The first Claude Code that says it is signed in, or null. Checked once per app start. */
async function claude() {
  if (found !== null) return found || null
  for (const bin of candidates()) {
    const { stdout } = await run(bin, ['auth', 'status'], undefined, 15000)
    try { if (JSON.parse(stdout).loggedIn) { found = bin; return bin } } catch { /* older output or not signed in */ }
  }
  found = ''
  return null
}

const SCHEMA = JSON.stringify({
  type: 'object',
  properties: { reply: { type: 'string' }, cli: { type: 'array', items: { type: 'string' } } },
  required: ['reply', 'cli'],
})

function register() {
  ipcMain.handle('dw:aiStatus', async (_e, again) => { if (again) found = null; return !!(await claude()) })
  ipcMain.handle('dw:aiAsk', async (_e, system, prompt) => {
    const bin = await claude()
    if (!bin) return { error: 'not-signed-in' }
    const args = ['-p', '--output-format', 'json', '--json-schema', SCHEMA, '--system-prompt', system, '--tools', '',
      '--no-session-persistence', '--strict-mcp-config', '--setting-sources', '']
    const { err, stdout, stderr } = await run(bin, args, prompt, 180000)
    try {
      const d = JSON.parse(stdout)
      if (d.is_error) return { error: String(d.result ?? 'error') }
      const out = d.structured_output ?? JSON.parse(String(d.result).replace(/^```(?:json)?\s*|\s*```$/g, ''))
      return { reply: String(out.reply ?? ''), cli: Array.isArray(out.cli) ? out.cli.map(String) : [] }
    } catch {
      return { error: (err?.killed ? 'timeout' : stderr || err?.message || stdout || 'no answer').slice(0, 400) }
    }
  })
}

module.exports = { register }
