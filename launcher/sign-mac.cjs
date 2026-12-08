// electron-builder afterSign hook: signs the Mac app with the local certificate «Drone Workbench Local Signing».
// macOS remembers permissions (removable volumes) per signature; ad-hoc builds get a new one every time,
// so the pilot had to allow card access again after each update. Without the certificate the build stays ad-hoc.
const { execFileSync } = require('node:child_process')
const path = require('node:path')

const IDENTITY = 'Drone Workbench Local Signing'

exports.default = async function sign(context) {
  if (context.electronPlatformName !== 'darwin') return
  const found = execFileSync('/usr/bin/security', ['find-identity', '-p', 'codesigning'], { encoding: 'utf8' })
  // The certificate is self-made (not trusted by Apple), so codesign is given its hash, not its name.
  const hash = found.split('\n').find((l) => l.includes(`"${IDENTITY}"`))?.match(/[0-9A-F]{40}/)?.[0]
  if (!hash) { console.log(`  • ${IDENTITY} not in keychain, app stays ad-hoc signed`); return }
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`)
  execFileSync('/usr/bin/xattr', ['-cr', app])
  execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', hash, app], { stdio: 'inherit' })
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', app], { stdio: 'inherit' })
  console.log(`  • signed with ${IDENTITY}`)
}
