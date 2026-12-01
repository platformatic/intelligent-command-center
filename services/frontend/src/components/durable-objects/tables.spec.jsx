import React from 'react'
import { describe, test, expect } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import DeploymentsTable from './DeploymentsTable'
import ObjectsTable from './ObjectsTable'
import { membersByPod } from './utils'

function render (element) {
  return renderToStaticMarkup(<MemoryRouter>{element}</MemoryRouter>)
}

describe('ObjectsTable', () => {
  const objects = [
    { id: 'a'.repeat(64), name: 'cart-42', state: 'active', podId: 'pod-a', versionLabel: 'v7', storageBytes: 12288, webSockets: 0 },
    { id: 'b'.repeat(64), name: null, state: 'idle', podId: null, versionLabel: null, storageBytes: 4096, webSockets: 0 }
  ]

  test('the objects of a class lead to their pod, and an idle one is on none', () => {
    const html = render(<ObjectsTable applicationId='app-1' objects={objects} showPod />)

    expect(html).toContain('href="/watts/app-1/durable-objects/pods/pod-a"')
    expect(html).toContain('cart-42')
    expect(html).toContain('unnamed')
    expect(html).toContain('IDLE')
    expect(html).toContain('12 KB')
    expect(html).not.toContain('Last used')
  })

  test('the objects of a pod lead to their class, of their application', () => {
    const held = [{ application: 'objects', className: 'Counter', internal: false, id: 'c'.repeat(64), name: 'a', state: 'hibernated', storageBytes: null, webSockets: 2 }]
    const html = render(<ObjectsTable applicationId='app-1' objects={held} showNamespace />)

    expect(html).toContain('href="/watts/app-1/durable-objects/Counter?service=objects"')
    expect(html).toContain('HIBERNATED')
  })
})

describe('DeploymentsTable', () => {
  const versions = [
    { versionLabel: 'v7', status: 'active', approvalGeneration: 7, createdAt: null, drainStatus: null, pods: [{ id: 'pod-a', status: 'running', promoted: true }, { id: 'pod-b', status: 'running', promoted: true }] },
    { versionLabel: 'v6', status: 'expired', approvalGeneration: 6, createdAt: null, drainStatus: null, pods: [] }
  ]
  const pods = [{ id: 'pod-a', active: 7, hibernated: 3, storageBytes: 1024, callsPerSecond: 0.02 }, { id: 'pod-b', active: 4, hibernated: 1, storageBytes: 2048, callsPerSecond: 5.94 }]
  const members = membersByPod([
    { podId: 'pod-a', application: 'objects', placed: 4120, inMemory: 7, promoted: true, draining: false, room: 690, saturation: 0.3 },
    { podId: 'pod-b', application: 'objects', placed: 12, inMemory: 4, promoted: true, draining: true, room: null, saturation: null }
  ])

  test('a version has the objects placed on its pods, and a pod of the active version which is removed is draining', () => {
    const html = render(<DeploymentsTable applicationId='app-1' versions={versions} pods={pods} members={members} orchestrated />)

    // Placed and active, of the version
    expect(html).toContain('>4,132<')
    expect(html).toContain('>11<')
    expect(html).toContain('2 / 2 promoted')
    expect(html).toContain(', 1 draining')
    expect(html).toContain('DRAINING')
    expect(html).toContain('href="/watts/app-1/durable-objects/pods/pod-a"')
    // The expired versions are listed, closed
    expect(html).toContain('v6')
    expect(html).toContain('EXPIRED')
  })

  test('without the members the objects placed are missing, not zero', () => {
    const html = render(<DeploymentsTable applicationId='app-1' versions={versions} pods={pods} members={null} orchestrated />)

    expect(html).not.toContain('4,132')
    expect(html).toContain('PROMOTED')
    expect(html).not.toContain('DRAINING')
  })
})
