import React from 'react'
import { test, expect, afterEach, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import LoginPage from './LoginPage'

// LoginPage and BuildInfo read `window` when the module loads.
vi.hoisted(() => {
  globalThis.window = { location: { search: '', pathname: '/', hash: '' } }
})

afterEach(() => {
  vi.unstubAllEnvs()
})

function render (logins) {
  vi.stubEnv('VITE_SUPPORTED_LOGINS', logins)
  return renderToStaticMarkup(<LoginPage />)
}

test('the provider buttons come first, the development login on its own row', () => {
  const html = render('google,dev,github')

  const google = html.indexOf('alt="Log in with Google"')
  const github = html.indexOf('alt="Log in with GitHub"')
  const devRow = html.indexOf('data-testid="dev-login"')
  expect(google).toBeGreaterThan(-1)
  expect(github).toBeGreaterThan(google)
  expect(devRow).toBeGreaterThan(github)
  expect(html.indexOf('name="devLoginEmail"')).toBeGreaterThan(devRow)
})

test('without dev there is no development row', () => {
  const html = render('github')

  expect(html).toContain('alt="Log in with GitHub"')
  expect(html).not.toContain('data-testid="dev-login"')
  expect(html).not.toContain('Development only')
})
