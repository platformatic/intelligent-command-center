'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createServer } = require('node:http')
const { createVersionRPS } = require('../lib/version-rps')

async function captureRequest (t) {
  let requestedUrl = null
  const server = createServer((req, res) => {
    requestedUrl = req.url
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ rps: 1.5 }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))

  const getVersionRPS = createVersionRPS({
    metricsUrl: `http://127.0.0.1:${server.address().port}`,
    trafficWindowMs: 120000
  })
  const rps = await getVersionRPS({
    applicationId: 'app-id',
    versionLabel: 'v 1'
  })
  assert.equal(rps, 1.5)
  return requestedUrl
}

test('queries metrics using ICC application id and resolved version', async (t) => {
  const url = await captureRequest(t)
  assert.equal(url, '/versions/v%201/rps?window=2m&applicationId=app-id')
})
