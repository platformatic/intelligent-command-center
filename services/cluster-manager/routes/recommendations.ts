/// <reference path="../global.d.ts" />

import { InvalidStatus, InvalidStatusFlow } from '../lib/errors.ts'
import errors from '../../../lib/errors.js'

// Generated routes pass `{ app, reply }` as the hook context. Internal entity
// calls pass no context and are not restricted.
function requestOf (ctx) {
  return ctx?.reply?.request ?? ctx?.req ?? null
}

function assertCanReadAllApplications (req) {
  if (req && req.allowedApplicationIds() !== '*') {
    throw new errors.PermissionDeniedError('app:read', '*')
  }
}

// Recommendations describe the whole cluster: changing them is a global
// system write.
function assertSystemWrite (opts) {
  requestOf(opts?.ctx)?.assertCan('system:write')
}

/** @param {import('fastify').FastifyInstance} app */
export default async function (app, opts) {
  app.decorate('getRecommendationsCount', async () => {
    const { db, sql } = app.platformatic
    const queryCount = sql`SELECT COUNT(*) FROM recommendations`
    const res = await db.query(queryCount)
    return parseInt(res[0].count)
  })

  app.get('/recommendations/count', async (req) => {
    assertCanReadAllApplications(req)
    return await app.getRecommendationsCount()
  })

  app.platformatic.addEntityHooks('recommendation', {
    find: async (find, opts) => {
      assertCanReadAllApplications(requestOf(opts?.ctx))
      return find(opts)
    },
    count: async (count, opts) => {
      assertCanReadAllApplications(requestOf(opts?.ctx))
      return count(opts)
    },
    insert: async (insert, opts) => {
      assertSystemWrite(opts)
      return insert(opts)
    },
    updateMany: async (updateMany, opts) => {
      assertSystemWrite(opts)
      return updateMany(opts)
    },
    delete: async (del, opts) => {
      assertSystemWrite(opts)
      return del(opts)
    },
    save: async (save, opts) => {
      assertSystemWrite(opts)
      if (opts.input.id) {
        const recommendation = await app.getRecommendationById(opts.input.id)
        const newStatus = opts.input.status
        if (newStatus !== recommendation.status) {
          switch (newStatus) {
            case 'calculating':
              // Can not update status to "calculating", it can only begin there
              throw new InvalidStatus(newStatus)
            case 'new':
              // Can only transition to "new" from "calculating"
              if (recommendation.status !== 'calculating') {
                throw new InvalidStatusFlow(newStatus, recommendation.status)
              }
              break
            case 'expired':
              // Can only transition to "expired" from "new"
              if (recommendation.status !== 'new') {
                throw new InvalidStatus(newStatus)
              }
              break
            case 'skipped':
              // Can only transition to "skipped" from "new"
              if (recommendation.status !== 'new') {
                throw new InvalidStatusFlow(newStatus, recommendation.status)
              }
              break
            case 'in_progress':
              // Can only transition to "in_progress" from "new" or "skipped"
              if (recommendation.status !== 'skipped' && recommendation.status !== 'new') {
                throw new InvalidStatusFlow(newStatus, recommendation.status)
              }
              break
            case 'done':
            case 'aborted':
              // Can only transition to "done" or "aborted" from "in_progress"
              if (recommendation.status !== 'in_progress') {
                throw new InvalidStatusFlow(newStatus, recommendation.status)
              }
              break
            default:
              throw new InvalidStatus(newStatus)
          }
        }

        try {
          const result = await save({
            input: {
              id: recommendation.id,
              status: newStatus
            }
          })
          return result
        } catch (err) {
          if (err.message.startsWith('invalid input value for enum recommendation_status')) {
            throw new InvalidStatus(newStatus)
          }
          throw err
        }
      } else {
        console.log(opts)
        await save(opts)
      }
    }
  })
}
