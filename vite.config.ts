import react from '@vitejs/plugin-react'
import { readFileSync } from 'node:fs'
import { defineConfig } from 'vite'

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'))
const version = pkg.version as string

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  // Relative asset paths: the build is opened from file:// in the standalone app.
  base: './',
  // The version under the name in the sidebar, so the pilot always knows which build is open.
  // Where feedback and support go (package.json "links"; an empty link hides its button).
  define: { __APP_VERSION__: JSON.stringify(version), __LINKS__: JSON.stringify(pkg.links ?? {}) },
})
