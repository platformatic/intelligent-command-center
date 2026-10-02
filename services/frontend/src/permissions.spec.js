import { describe, test, expect } from 'vitest'
import {
  accessChanged,
  accessSummary,
  can,
  canReadAllApps,
  effectiveAccessLines,
  protectedAccountReason,
  teamScopeLabel
} from './permissions'

const superAdmin = { id: 's', role: 'super-admin', grants: { all: 'admin', apps: {} } }
const allViewer = { id: 'v', role: 'user', grants: { all: 'viewer', apps: { app2: 'admin' } } }
const allAdmin = { id: 'a', role: 'user', grants: { all: 'admin', apps: {} } }
const partial = { id: 'p', role: 'user', grants: { all: null, apps: { app1: 'viewer', app2: 'admin' } } }
const nobody = { id: 'n', role: 'user', grants: { all: null, apps: {} } }

describe('can', () => {
  test('super-admin can do everything', () => {
    for (const permission of ['app:read', 'app:write', 'app:create', 'users:manage', 'teams:manage', 'system:write']) {
      expect(can(superAdmin, permission, 'any')).toBe(true)
    }
  })

  test('app grants use the highest of the all-Watts and Watt role', () => {
    expect(can(allViewer, 'app:read', 'app1')).toBe(true)
    expect(can(allViewer, 'app:write', 'app1')).toBe(false)
    expect(can(allViewer, 'app:write', 'app2')).toBe(true)
    expect(can(partial, 'app:read', 'app1')).toBe(true)
    expect(can(partial, 'app:write', 'app1')).toBe(false)
    expect(can(partial, 'app:write', 'app2')).toBe(true)
    expect(can(partial, 'app:read', 'app3')).toBe(false)
    expect(can(nobody, 'app:read', 'app1')).toBe(false)
  })

  test('app:create needs an all-Watts admin grant', () => {
    expect(can(allAdmin, 'app:create')).toBe(true)
    expect(can(allViewer, 'app:create')).toBe(false)
    expect(can(partial, 'app:create')).toBe(false)
  })

  test('management permissions are super-admin only', () => {
    for (const permission of ['users:manage', 'teams:manage', 'system:write']) {
      expect(can(allAdmin, permission)).toBe(false)
    }
    expect(can(null, 'app:read', 'app1')).toBe(false)
  })

  test('canReadAllApps', () => {
    expect(canReadAllApps(superAdmin)).toBe(true)
    expect(canReadAllApps(allViewer)).toBe(true)
    expect(canReadAllApps(partial)).toBe(false)
  })
})

test('accessChanged compares role and grants only', () => {
  expect(accessChanged(partial, { ...partial, username: 'renamed' })).toBe(false)
  expect(accessChanged(partial, { ...partial, grants: { all: null, apps: { app1: 'admin', app2: 'admin' } } })).toBe(true)
  expect(accessChanged(partial, { ...partial, grants: { all: 'viewer', apps: partial.grants.apps } })).toBe(true)
  expect(accessChanged(partial, { ...partial, role: 'super-admin' })).toBe(true)
  expect(accessChanged(partial, { ...partial, grants: { all: null, apps: { app1: 'viewer' } } })).toBe(true)
})

test('accessSummary follows the Users table copy', () => {
  expect(accessSummary({ role: 'user', all: null, appAdminCount: 3, appViewerCount: 0 })).toBe('3 Watts: Admin')
  expect(accessSummary({ role: 'user', all: 'viewer', appAdminCount: 3, appViewerCount: 0 })).toBe('All Watts: Viewer + 3 Admin Watts')
  expect(accessSummary({ role: 'user', all: 'admin', appAdminCount: 0, appViewerCount: 0 })).toBe('All Watts: Admin')
  expect(accessSummary({ role: 'super-admin', all: 'admin', appAdminCount: 0, appViewerCount: 0 })).toBe('All Watts: Admin')
  expect(accessSummary({ role: 'user', all: null, appAdminCount: 1, appViewerCount: 2 })).toBe('1 Watt: Admin, 2 Watts: Viewer')
  expect(accessSummary({ role: 'user', all: null, appAdminCount: 0, appViewerCount: 0 })).toBe('No access')
})

test('effectiveAccessLines lists the all-Watts grant first, then upgrades', () => {
  const lines = effectiveAccessLines({
    role: 'user',
    grants: { all: 'viewer', apps: { b1: 'admin', b2: 'viewer' } },
    sources: { all: ['Operations'], apps: { b1: ['Billing'], b2: ['Billing'] } }
  }, { b1: 'billing-api' })
  expect(lines).toEqual([
    { key: 'all', label: 'All Watts', role: 'viewer', sources: ['Operations'] },
    { key: 'b1', label: 'billing-api', role: 'admin', sources: ['Billing'] }
  ])
  expect(effectiveAccessLines({ role: 'super-admin', grants: { all: 'admin', apps: {} } })[0].label).toBe('All Watts')
})

test('protectedAccountReason blocks the own row and the last super-admin', () => {
  expect(protectedAccountReason({ id: 's' }, superAdmin, 2)).toMatch(/your own account/)
  expect(protectedAccountReason({ id: 'x', role: 'super-admin' }, superAdmin, 1)).toMatch(/last super-admin/)
  expect(protectedAccountReason({ id: 'x', role: 'super-admin' }, superAdmin, 2)).toBe(null)
  expect(protectedAccountReason({ id: 'x', role: 'user' }, superAdmin, 1)).toBe(null)
})

test('teamScopeLabel', () => {
  expect(teamScopeLabel({ allApplications: true })).toBe('All Watts')
  expect(teamScopeLabel({ allApplications: false, applicationsCount: 3 })).toBe('3 Watts')
  expect(teamScopeLabel({ allApplications: false, applicationIds: ['a'] })).toBe('1 Watt')
})
