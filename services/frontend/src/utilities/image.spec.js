import { test, expect } from 'vitest'
import { imageTag } from './image'

test('returns the tag of an ECR image', () => {
  expect(imageTag('591821300000.dkr.ecr.eu-west-1.amazonaws.com/org/app:v1.2.3')).toBe('v1.2.3')
})

test('ignores the registry port', () => {
  expect(imageTag('registry:5000/app:1.0.0')).toBe('1.0.0')
  expect(imageTag('registry:5000/app')).toBe('latest')
})

test('defaults to latest', () => {
  expect(imageTag('nginx')).toBe('latest')
})

test('prefers the tag over the digest', () => {
  expect(imageTag('ghcr.io/org/app:main@sha256:0123456789abcdef0123')).toBe('main')
})

test('falls back to a short digest', () => {
  expect(imageTag('ghcr.io/org/app@sha256:0123456789abcdef0123')).toBe('sha256:0123456789ab')
})

test('handles a missing image', () => {
  expect(imageTag(undefined)).toBe(null)
  expect(imageTag('')).toBe(null)
})
