/// <reference path="../../global.d.ts" />
'use strict'

const { request } = require('undici')
const { PermissionDeniedError } = require('../../../../lib/errors')

/** @param {import('fastify').FastifyInstance} app */
module.exports = async function (app) {
  const workflowUrl = app.config.PLT_WORKFLOW_URL

  if (!workflowUrl) {
    app.log.info('PLT_WORKFLOW_URL not set, workflow proxy disabled')
    return
  }

  // getK8SJWTToken reloads the projected SA token when it expires; a token
  // cached once at startup expires within a day and the workflow service 401s.
  // Workflow routes address a Watt by name, so the gateway cannot scope them.
  // Reads need app:read and run actions need app:write on that Watt.
  async function checkAccess (req, permission) {
    if (!req.user) return
    const applicationId = await app.applicationIdByName(req.params.appId)
    if (!applicationId) {
      throw new PermissionDeniedError(permission, req.params.appId)
    }
    req.assertCan(permission, applicationId)
  }

  app.addHook('preHandler', async (req) => {
    if (!req.params?.appId) return
    await checkAccess(req, req.method === 'GET' ? 'app:read' : 'app:write')
  })

  async function authHeaders () {
    const token = await app.getK8SJWTToken()
    return token ? { authorization: `Bearer ${token}` } : {}
  }

  app.get('/workflow/apps/:appId/runs', {
    handler: async (req, reply) => {
      const { appId } = req.params
      const target = `${workflowUrl}/api/v1/apps/${encodeURIComponent(appId)}/runs`
      const { statusCode, body } = await request(target, {
        method: 'GET',
        query: req.query,
        headers: await authHeaders()
      })

      reply.code(statusCode)
      return body.json()
    }
  })

  app.get('/workflow/apps/:appId/runs/:runId', {
    handler: async (req, reply) => {
      const { appId, runId } = req.params
      const target = `${workflowUrl}/api/v1/apps/${encodeURIComponent(appId)}/runs/${encodeURIComponent(runId)}`
      const { statusCode, body } = await request(target, {
        method: 'GET',
        query: req.query,
        headers: await authHeaders()
      })

      reply.code(statusCode)
      return body.json()
    }
  })

  app.get('/workflow/apps/:appId/runs/:runId/steps', {
    handler: async (req, reply) => {
      const { appId, runId } = req.params
      const target = `${workflowUrl}/api/v1/apps/${encodeURIComponent(appId)}/runs/${encodeURIComponent(runId)}/steps`
      const { statusCode, body } = await request(target, {
        method: 'GET',
        query: req.query,
        headers: await authHeaders()
      })

      reply.code(statusCode)
      return body.json()
    }
  })

  app.get('/workflow/apps/:appId/runs/:runId/events', {
    handler: async (req, reply) => {
      const { appId, runId } = req.params
      const target = `${workflowUrl}/api/v1/apps/${encodeURIComponent(appId)}/runs/${encodeURIComponent(runId)}/events`
      const { statusCode, body } = await request(target, {
        method: 'GET',
        query: req.query,
        headers: await authHeaders()
      })

      reply.code(statusCode)
      return body.json()
    }
  })

  app.get('/workflow/apps/:appId/hooks', {
    handler: async (req, reply) => {
      const { appId } = req.params
      const target = `${workflowUrl}/api/v1/apps/${encodeURIComponent(appId)}/hooks`
      const { statusCode, body } = await request(target, {
        method: 'GET',
        query: req.query,
        headers: await authHeaders()
      })

      reply.code(statusCode)
      return body.json()
    }
  })

  app.get('/workflow/apps/:appId/template', {
    handler: async (req, reply) => {
      const { appId } = req.params
      const { workflowName, ...rest } = req.query
      const target = `${workflowUrl}/api/v1/apps/${encodeURIComponent(appId)}/workflows/${encodeURIComponent(workflowName)}/template`
      const { statusCode, body } = await request(target, {
        method: 'GET',
        query: rest,
        headers: await authHeaders()
      })

      reply.code(statusCode)
      return body.json()
    }
  })

  // List streams for a run
  app.get('/workflow/apps/:appId/runs/:runId/streams', {
    handler: async (req, reply) => {
      const { appId, runId } = req.params
      const target = `${workflowUrl}/api/v1/apps/${encodeURIComponent(appId)}/runs/${encodeURIComponent(runId)}/streams`
      const { statusCode, body } = await request(target, {
        method: 'GET',
        headers: await authHeaders()
      })

      reply.code(statusCode)
      return body.json()
    }
  })

  // Read stream content
  app.get('/workflow/apps/:appId/streams/:name', {
    handler: async (req, reply) => {
      const { appId, name } = req.params
      const target = `${workflowUrl}/api/v1/apps/${encodeURIComponent(appId)}/streams/${encodeURIComponent(name)}`
      const { statusCode, body, headers } = await request(target, {
        method: 'GET',
        headers: await authHeaders()
      })

      reply.code(statusCode)
      reply.header('content-type', headers['content-type'] || 'application/octet-stream')
      return body
    }
  })

  // Run actions: replay, cancel, wake-up
  for (const action of ['replay', 'cancel', 'wake-up']) {
    app.post(`/workflow/apps/:appId/runs/:runId/${action}`, {
      handler: async (req, reply) => {
        const { appId, runId } = req.params
        const target = `${workflowUrl}/api/v1/apps/${encodeURIComponent(appId)}/runs/${encodeURIComponent(runId)}/${action}`
        const { statusCode, body } = await request(target, {
          method: 'POST',
          headers: { ...(await authHeaders()), 'content-type': 'application/json' },
          body: JSON.stringify(req.body || {})
        })

        reply.code(statusCode)
        return body.json()
      }
    })
  }
}
