import React from 'react'
import { describe, test, expect } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createStaticHandler, createStaticRouter, StaticRouterProvider } from 'react-router-dom'
import AllDeployments from './AllDeployments'

async function renderPage (url) {
  const routes = [{
    path: '/deployments',
    loader: ({ request }) => {
      const page = parseInt(new URL(request.url).searchParams.get('page') || '0')
      return {
        totalCount: 30,
        deployments: [{ id: `deployment-page-${page}`, applicationId: 'app-1', status: 'started', createdAt: '2026-10-20T10:00:00Z' }],
        applications: [{ id: 'app-1', name: 'app-1' }]
      }
    },
    element: <AllDeployments />
  }]
  const handler = createStaticHandler(routes)
  const context = await handler.query(new Request(`http://localhost${url}`))
  const router = createStaticRouter(handler.dataRoutes, context)
  return renderToStaticMarkup(<StaticRouterProvider router={router} context={context} hydrate={false} />)
}

// The paginator <button> whose label (rendered as `alt`) is `label`.
function pageButton (html, label) {
  return html.match(new RegExp(`<button[^>]*alt="${label}"[^>]*>`))?.[0] ?? null
}

describe('AllDeployments pagination', () => {
  test('selects the page in the URL', async () => {
    const html = await renderPage('/deployments?page=2')
    expect(pageButton(html, '3')).toMatch(/selected/)
    expect(pageButton(html, '1')).not.toMatch(/selected/)
  })

  test('defaults to the first page', async () => {
    const html = await renderPage('/deployments')
    expect(pageButton(html, '1')).toMatch(/selected/)
    expect(pageButton(html, '3')).not.toMatch(/selected/)
  })
})
