/// <reference types="vitest" />
import { defineConfig, mergeConfig } from 'vite'
import viteConfig from './vite.config.js'

// Component and store tests (`*.spec.js(x)`), rendered with react-dom/server
// in Node. The node:test suites (`*.test.js` under src/ and test/) run with
// borp instead.
export default mergeConfig(viteConfig, defineConfig({
  test: {
    include: ['src/**/*.spec.{js,jsx}'],
    environment: 'node',
    env: {
      VITE_API_BASE_URL: 'http://icc.test'
    },
    server: {
      deps: {
        // Published as untranspiled JSX with extensionless imports.
        inline: ['@platformatic/ui-components']
      }
    }
  }
}))
