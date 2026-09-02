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
