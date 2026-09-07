import { join, resolve } from 'path'
import { readFileSync } from 'node:fs'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const envDir = join(__dirname, '..', '..')
const { version } = JSON.parse(readFileSync(join(__dirname, 'package.json'), 'utf8'))

// https://vitejs.dev/config/
export default defineConfig({
  envDir,
  define: {
    'import.meta.env.VITE_ICC_VERSION': JSON.stringify(version)
  },
  plugins: [react()],
  resolve: {
    // Some dependencies require('react') without declaring it as a dependency
    // or peer dependency (react-use-websocket does). Under pnpm's strict
    // layout react is therefore not linked next to them and there is no
    // hoisted copy, so the dev server's esbuild pre-bundle fails with
    // "Could not resolve react" and the frontend worker crash-loops.
    // dedupe resolves them to the single copy in this package. Do not alias
    // them to a directory instead: that bypasses the packages' exports map,
    // so subpaths like react-dom/server resolve to the Node build and break
    // in the browser.
    dedupe: ['react', 'react-dom'],
    alias: {
      '~': resolve(__dirname, 'src')
    }
  },
  build: {
    sourcemap: true
  },
  server: {
    host: process.env.DEV_K8S === 'true' ? '0.0.0.0' : 'localhost',
    allowedHosts: ['frontend.plt.local']
  }
})
