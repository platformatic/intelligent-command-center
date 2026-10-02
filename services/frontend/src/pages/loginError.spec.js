import { test, expect } from 'vitest'
import { loginErrorMessage } from './loginError'

test('no error code, no message', () => {
  expect(loginErrorMessage(null, null)).toBe(null)
})

test('an account that was never invited', () => {
  const message = loginErrorMessage('unknown_user', 'alice@example.com')
  expect(message.title).toBe('This account is not registered in ICC')
  expect(message.text).toContain('You signed in as alice@example.com')
  expect(message.text).toContain('Ask a super-admin to invite alice@example.com')
  expect(loginErrorMessage('unknown_user', null).text).toContain('Ask a super-admin to invite you')
})

test('GitHub email and unknown codes', () => {
  expect(loginErrorMessage('github_email_failed').title).toBe('Could not read your email from GitHub')
  expect(loginErrorMessage('something_else').title).toBe('Login failed')
})
