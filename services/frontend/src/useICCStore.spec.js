import { test, expect, vi, beforeEach, afterEach } from 'vitest'
import useICCStore, { resetAccessRefresh } from './useICCStore'

const viewer = { id: 'u1', username: 'marco', role: 'user', grants: { all: null, apps: { app1: 'viewer' } } }
const admin = { ...viewer, grants: { all: null, apps: { app1: 'admin', app2: 'viewer' } } }

function meResponse (body) {
  return { ok: true, status: 200, json: async () => body }
}

beforeEach(() => {
  vi.useFakeTimers()
  resetAccessRefresh()
  useICCStore.setState({ user: null, accessVersion: 0, forbiddenApplicationIds: [] })
})

afterEach(async () => {
  // Let any trailing refresh window expire so tests do not share a throttle.
  await vi.advanceTimersByTimeAsync(60000)
  resetAccessRefresh()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

test('selectors follow the user grants', () => {
  useICCStore.getState().setUser(viewer)
  const state = useICCStore.getState()
  expect(state.can('app:read', 'app1')).toBe(true)
  expect(state.canWriteApp('app1')).toBe(false)
  expect(state.can('app:read', 'app2')).toBe(false)
  expect(state.isSuperAdmin()).toBe(false)
  expect(state.canReadAllApps()).toBe(false)

  useICCStore.getState().setUser({ ...viewer, role: 'super-admin' })
  expect(useICCStore.getState().isSuperAdmin()).toBe(true)
  expect(useICCStore.getState().canWriteApp('anything')).toBe(true)
})

test('the first load is not a grant change, a later change is', () => {
  useICCStore.getState().setUser(viewer)
  expect(useICCStore.getState().accessVersion).toBe(0)
  useICCStore.getState().setUser({ ...viewer, username: 'renamed' })
  expect(useICCStore.getState().accessVersion).toBe(0)
  useICCStore.getState().setUser(admin)
  expect(useICCStore.getState().accessVersion).toBe(1)
})

test('a grant change is picked up by refreshAccess without logging out', async () => {
  const fetchMock = vi.fn(async () => meResponse(admin))
  vi.stubGlobal('fetch', fetchMock)
  useICCStore.getState().setUser(viewer)
  expect(useICCStore.getState().canWriteApp('app1')).toBe(false)

  await useICCStore.getState().refreshAccess()

  expect(fetchMock).toHaveBeenCalledTimes(1)
  expect(String(fetchMock.mock.calls[0][0])).toMatch(/\/api\/me$/)
  expect(useICCStore.getState().canWriteApp('app1')).toBe(true)
  expect(useICCStore.getState().can('app:read', 'app2')).toBe(true)
  expect(useICCStore.getState().accessVersion).toBe(1)
})

test('refresh triggers are coalesced with a trailing refresh', async () => {
  const fetchMock = vi.fn(async () => meResponse(viewer))
  vi.stubGlobal('fetch', fetchMock)
  useICCStore.getState().setUser(viewer)

  await useICCStore.getState().refreshAccess()
  // Navigation, focus and a 403 in quick succession.
  useICCStore.getState().refreshAccess()
  useICCStore.getState().refreshAccess()
  useICCStore.getState().refreshAccess()
  await vi.advanceTimersByTimeAsync(1000)
  expect(fetchMock).toHaveBeenCalledTimes(1)

  await vi.advanceTimersByTimeAsync(5000)
  expect(fetchMock).toHaveBeenCalledTimes(2)
  // Same payload: no re-render trigger for the lists.
  expect(useICCStore.getState().accessVersion).toBe(0)
})

test('a 403 hides the Watt at once and clears it once readable again', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => meResponse({ ...viewer, grants: { all: null, apps: {} } })))
  useICCStore.getState().setUser(viewer)

  useICCStore.getState().markApplicationForbidden('app1')
  expect(useICCStore.getState().isApplicationForbidden('app1')).toBe(true)
  await vi.advanceTimersByTimeAsync(0)
  expect(useICCStore.getState().can('app:read', 'app1')).toBe(false)
  expect(useICCStore.getState().isApplicationForbidden('app1')).toBe(true)

  // Access granted again: the Watt is no longer hidden.
  useICCStore.getState().setUser(admin)
  expect(useICCStore.getState().isApplicationForbidden('app1')).toBe(false)
})

test('a 401 on /api/me ends the session, a 401 elsewhere is checked first', async () => {
  useICCStore.setState({ user: { id: 'u1', role: 'user', grants: { all: null, apps: {} } }, isAuthenticated: true })
  const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ id: 'u1', role: 'user', grants: { all: null, apps: {} } }) }))
  vi.stubGlobal('fetch', fetchMock)

  // Another route answered 401: the session is verified with /api/me.
  useICCStore.getState().handleUnauthorized('https://icc/user-manager/teams')
  await vi.advanceTimersByTimeAsync(10)
  expect(fetchMock).toHaveBeenCalledTimes(1)
  expect(useICCStore.getState().isAuthenticated).toBe(true)

  // /api/me itself answered 401: logged out.
  useICCStore.getState().handleUnauthorized('https://icc/api/me')
  expect(useICCStore.getState().isAuthenticated).toBe(false)
  expect(useICCStore.getState().user).toEqual({})

  // Not logged in: nothing to end.
  fetchMock.mockClear()
  useICCStore.getState().handleUnauthorized('https://icc/user-manager/teams')
  await vi.advanceTimersByTimeAsync(10)
  expect(fetchMock).not.toHaveBeenCalled()
})
