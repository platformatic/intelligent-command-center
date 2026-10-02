import React from 'react'
import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter, createStaticHandler, createStaticRouter, StaticRouterProvider } from 'react-router-dom'
import useICCStore, { resetAccessRefresh } from '~/useICCStore'
import ActuationModeConfiguration from '~/components/application/settings/ActuationModeConfiguration'
import DeployTokensConfiguration from '~/components/application/settings/DeployTokensConfiguration'
import ApplicationSettings from '~/components/application/settings/Settings'
import SuggestionCard from '~/components/application/autoscaler/v2/SuggestionCard'
import DetailView from '~/components/recommendations/DetailView'
import AllWatts from '~/components/applications/all/AllWatts'
import { WattsGridView, filterWatts } from '~/components/applications/all/WattsGrid'
import RouteError from '~/components/errors/RouteError'
import WattContainer from '~/layout/WattContainer'
import SuperAdminRoute from '~/layout/SuperAdminRoute'
import { MyAccessView } from '~/components/profile/MyAccess'
import TableUsers from '~/components/settings/users/TableUsers'
import { wattLoader } from '~/loaders'
import { effectiveAccessLines } from '~/permissions'

const viewer = { id: 'u-viewer', username: 'viewer', role: 'user', grants: { all: null, apps: { app1: 'viewer' } } }
const appAdmin = { id: 'u-admin', username: 'admin', role: 'user', grants: { all: null, apps: { app1: 'admin' } } }
const allViewer = { id: 'u-all', username: 'all', role: 'user', grants: { all: 'viewer', apps: {} } }
const allAdmin = { id: 'u-all-admin', username: 'alladmin', role: 'user', grants: { all: 'admin', apps: {} } }
const superAdmin = { id: 'u-super', username: 'root', role: 'super-admin', grants: { all: 'admin', apps: {} } }

function setUser (user) {
  useICCStore.setState({ user, forbiddenApplicationIds: [], accessVersion: 0, config: {} })
}

function render (ui) {
  return renderToStaticMarkup(<MemoryRouter>{ui}</MemoryRouter>)
}

// The <button> whose label (rendered as `alt`) is `label`.
function buttonTag (html, label) {
  const match = html.match(new RegExp(`<button[^>]*alt="${label}"[^>]*>`))
  return match ? match[0] : null
}

async function renderRoutes (routes, url) {
  const handler = createStaticHandler(routes)
  const context = await handler.query(new Request(`http://localhost${url}`))
  const router = createStaticRouter(handler.dataRoutes, context)
  return renderToStaticMarkup(<StaticRouterProvider router={router} context={context} hydrate={false} />)
}

function jsonResponse (status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => 'application/json', forEach: () => {} },
    json: async () => body,
    text: async () => JSON.stringify(body)
  }
}

beforeEach(() => {
  resetAccessRefresh()
})

afterEach(() => {
  resetAccessRefresh()
  vi.unstubAllGlobals()
})

describe('mutating controls on a visible Watt', () => {
  test('settings form: disabled with a notice for a viewer, available for an admin', () => {
    setUser(viewer)
    const asViewer = render(<ActuationModeConfiguration applicationId='app1' />)
    expect(asViewer).toContain('data-testid="read-only-notice"')
    expect(buttonTag(asViewer, 'Observe')).toContain('disabled')
    expect(buttonTag(asViewer, 'Advise')).toContain('disabled')

    setUser(appAdmin)
    const asAdmin = render(<ActuationModeConfiguration applicationId='app1' />)
    expect(asAdmin).not.toContain('read-only-notice')
    expect(buttonTag(asAdmin, 'Observe')).not.toContain('disabled')
    expect(buttonTag(asAdmin, 'Advise')).not.toContain('disabled')
  })

  test('controls with no read-only use are hidden from viewers', () => {
    setUser(viewer)
    expect(render(<DeployTokensConfiguration applicationId='app1' />)).not.toContain('New token')
    setUser(appAdmin)
    expect(render(<DeployTokensConfiguration applicationId='app1' />)).toContain('New token')
  })

  test('row actions: disabled for a viewer, enabled for an admin', () => {
    const suggestion = { id: 's1', status: 'candidate', minPods: 3, details: { title: 'Every Monday' } }
    setUser(viewer)
    const asViewer = render(<SuggestionCard appId='app1' suggestion={suggestion} />)
    expect(asViewer).toMatch(/<button[^>]*disabled=""[^>]*>Accept<\/button>/)

    setUser(appAdmin)
    const asAdmin = render(<SuggestionCard appId='app1' suggestion={suggestion} />)
    expect(asAdmin).toMatch(/<button[^>]*>Accept<\/button>/)
    expect(asAdmin).not.toMatch(/<button[^>]*disabled=""[^>]*>Accept<\/button>/)
  })

  test('a grant change is reflected without logging out', async () => {
    const suggestion = { id: 's1', status: 'candidate', minPods: 3, details: { title: 'Every Monday' } }
    setUser(viewer)
    expect(render(<SuggestionCard appId='app1' suggestion={suggestion} />)).toMatch(/disabled=""[^>]*>Accept/)

    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, { ...viewer, grants: appAdmin.grants })))
    await useICCStore.getState().refreshAccess()

    expect(useICCStore.getState().accessVersion).toBe(1)
    expect(render(<SuggestionCard appId='app1' suggestion={suggestion} />)).not.toMatch(/disabled=""[^>]*>Accept/)
  })

  test('the Watt settings hide the Danger Zone from viewers and list the teams with access', async () => {
    const routes = [{
      id: 'appRoot',
      path: '/watts/:applicationId',
      loader: () => ({ application: { id: 'app1', name: 'billing', isDeployed: false } }),
      children: [{ path: 'settings', element: <ApplicationSettings /> }]
    }]
    setUser(viewer)
    const asViewer = await renderRoutes(routes, '/watts/app1/settings')
    expect(asViewer).toContain('Teams with access')
    expect(asViewer).not.toContain('Danger Zone')

    setUser(appAdmin)
    const asAdmin = await renderRoutes(routes, '/watts/app1/settings')
    expect(asAdmin).toContain('Danger Zone')
  })
})

describe('global controls', () => {
  test('recommendation status actions follow the server write decision', () => {
    const recommendation = { id: 'rec1', type: 'system', count: 1, status: 'new', data: { steps: [] } }
    setUser(allViewer)
    expect(render(<DetailView recommendation={recommendation} canManage={false} />)).not.toContain('What would you like to do with this recommendation?')
    setUser(superAdmin)
    expect(render(<DetailView recommendation={recommendation} canManage />)).toContain('What would you like to do with this recommendation?')
  })

  test('create Watt follows app:create', () => {
    setUser(allViewer)
    expect(buttonTag(render(<AllWatts />), 'Create a new Watt')).toContain('disabled')
    setUser(viewer)
    expect(buttonTag(render(<AllWatts />), 'Create a new Watt')).toContain('disabled')
    setUser(allAdmin)
    expect(buttonTag(render(<AllWatts />), 'Create a new Watt')).not.toContain('disabled')
    setUser(superAdmin)
    expect(buttonTag(render(<AllWatts />), 'Create a new Watt')).not.toContain('disabled')
  })

  test('settings are super-admin only', () => {
    setUser(allAdmin)
    const html = render(<SuperAdminRoute><p>settings content</p></SuperAdminRoute>)
    expect(html).not.toContain('settings content')
    expect(html).toContain('super-admins only')
    setUser(superAdmin)
    expect(render(<SuperAdminRoute><p>settings content</p></SuperAdminRoute>)).toContain('settings content')
  })
})

describe('lists and direct links with a partial grant', () => {
  const granted = [
    { id: 'app1', name: 'billing-api', state: { services: [{ id: 's' }] } },
    { id: 'app2', name: 'billing-ui', state: { services: [{ id: 's' }] } }
  ]

  test('the grid shows the Watts the backend returned and nothing else', () => {
    setUser(viewer)
    const html = render(<WattsGridView applications={granted} filteredApplications={filterWatts(granted)} canReadAllApps={false} />)
    expect(html).toContain('billing-api')
    expect(html).toContain('billing-ui')
    expect(html).not.toContain('secret-watt')
  })

  test('a Watt that answered 403 leaves the grid before the reload', () => {
    expect(filterWatts(granted, ['app2']).map(app => app.id)).toEqual(['app1'])
    expect(filterWatts(granted, [], 'UI').map(app => app.id)).toEqual(['app2'])
  })

  test('an empty list explains that no Watt is assigned', () => {
    setUser(viewer)
    const html = render(<WattsGridView applications={[]} filteredApplications={[]} canReadAllApps={false} />)
    expect(html).toContain('No Watts assigned to your teams')
  })

  test('a direct URL to an ungranted Watt shows the no-access page', async () => {
    setUser(viewer)
    const fetchMock = vi.fn(async (url) => {
      if (String(url).includes('/api/me')) return jsonResponse(200, viewer)
      return jsonResponse(403, { code: 'PLT_ICC_PERMISSION_DENIED', message: 'Missing permission app:read on application secret' })
    })
    vi.stubGlobal('fetch', fetchMock)

    const html = await renderRoutes([{
      path: '/watts/:applicationId',
      loader: wattLoader,
      errorElement: <RouteError />,
      element: <p>secret-watt details</p>
    }], '/watts/secret')

    expect(html).toContain('You do not have access to this Watt')
    expect(html).not.toContain('secret-watt details')
    // The Watt is dropped from the store at once and the grants are refreshed.
    expect(useICCStore.getState().forbiddenApplicationIds).toContain('secret')
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/api/me'))).toBe(true)
  })

  test('a loaded Watt whose grant was removed is replaced by the no-access page', async () => {
    const routes = [{
      id: 'appRoot',
      path: '/watts/:applicationId',
      loader: () => ({ application: { id: 'app1', name: 'billing-api', isDeployed: true } }),
      element: <WattContainer />,
      children: [{ path: '', element: <p>billing-api details</p> }]
    }]
    setUser(viewer)
    expect(await renderRoutes(routes, '/watts/app1')).toContain('billing-api details')

    setUser({ ...viewer, grants: { all: null, apps: {} } })
    const html = await renderRoutes(routes, '/watts/app1')
    expect(html).toContain('You do not have access to this Watt')
    expect(html).not.toContain('billing-api details')
  })
})

describe('Users table and Profile', () => {
  test('the Users table shows teams, status and the access summary', () => {
    setUser(superAdmin)
    const users = [
      { id: 'u-super', email: 'root@example.com', username: 'root', joined: true, role: 'super-admin', teamsCount: 0, all: 'admin', appAdminCount: 0, appViewerCount: 0 },
      { id: 'u2', email: 'alice@example.com', username: null, joined: false, role: 'user', teamsCount: 1, all: null, appAdminCount: 3, appViewerCount: 0, invitation: 'failed' },
      { id: 'u3', email: 'marco@example.com', username: 'marco', joined: true, role: 'user', teamsCount: 2, all: 'viewer', appAdminCount: 0, appViewerCount: 0 }
    ]
    const html = render(<TableUsers users={users} loggedUser={superAdmin} superAdminCount={1} />)
    expect(html).toContain('3 Watts: Admin')
    expect(html).toContain('All Watts: Viewer')
    expect(html).toContain('Pending')
    expect(html).toContain('Email failed')
    // Own row (and last super-admin): Remove is disabled with the reason.
    expect(html).toMatch(/title="You cannot change[^"]*"><button[^>]*disabled=""/)
  })

  test('Profile shows the same effective access as the grant response', () => {
    const grantsResponse = {
      userId: 'u3',
      role: 'user',
      grants: { all: 'viewer', apps: { b1: 'admin' } },
      teams: [
        { id: 't1', name: 'Billing', role: 'admin', allApplications: false, applicationIds: ['b1'] },
        { id: 't2', name: 'Operations', role: 'viewer', allApplications: true, applicationIds: [] }
      ],
      sources: { all: ['Operations'], apps: { b1: ['Billing'] } }
    }
    const names = { b1: 'billing-api' }
    const html = render(<MyAccessView grantsResponse={grantsResponse} applicationNames={names} />)

    expect(html).toContain('Global role: <span data-testid="global-role">User</span>')
    expect(html).toContain('Billing')
    expect(html).toContain('Operations')
    for (const line of effectiveAccessLines(grantsResponse, names)) {
      expect(html).toContain(line.label)
      for (const source of line.sources) expect(html).toContain(source)
    }
    expect(html).toContain('All Watts: Viewer')
    expect(html).toContain('billing-api: Admin')
    expect(html).toContain('Ask a super-admin to change your teams.')
  })
})
