/// <reference path="../global.d.ts" />
'use strict'

const {
  UnknownUserError,
  SsoAccountBoundError,
  SsoNotAvailableError
} = require('../lib/errors')
const { normalizeEmail } = require('../lib/normalize-email')
const { loadLoginIdentity } = require('../lib/optional-login-identity')

// The session keeps only the identity. Role and grants are reloaded on every
// request by /authorize, so changes apply without a new login.
function sessionUserOf (user) {
  return { id: user.id, email: user.email, username: user.username }
}

/** @param {import('fastify').FastifyInstance} fastify */
module.exports = async function (fastify, opts) {
  const { db, sql, entities } = fastify.platformatic
  const loginIdentity = loadLoginIdentity()
  const loginWithIdentity = loginIdentity
    ? loginIdentity.createLoginWithIdentity(fastify)
    : async () => {
      throw new SsoNotAvailableError()
    }

  // GitHub and Google: the account is found by email. An account bound to an
  // OIDC identity is not: its email may have been reassigned since.
  async function loginWithEmail ({ username, externalId, email }) {
    const found = await entities.user.find({ where: { email: { eq: email } } })
    if (found.length === 0) throw new UnknownUserError(email)

    const user = found[0]
    const [bound] = await db.query(sql`SELECT 1 FROM user_identities WHERE user_id = ${user.id} LIMIT 1`)
    if (bound) throw new SsoAccountBoundError(email)
    if (user.joined !== false) return user
    return entities.user.save({
      fields: ['id', 'username', 'email', 'externalId', 'role', 'joined'],
      input: { id: user.id, username, externalId, joined: true }
    })
  }

  fastify.post('/login', {
    schema: {
      body: {
        type: 'object',
        properties: {
          email: { type: ['string', 'null'] },
          emailVerified: { type: 'boolean' },
          requireVerifiedEmail: { type: 'boolean' },
          username: { type: ['string', 'null'] },
          externalId: { type: ['string', 'null'] },
          role: { type: ['string', 'null'] },
          identity: {
            type: 'object',
            properties: {
              connectionId: { type: 'string', minLength: 1, maxLength: 64 },
              issuer: { type: 'string', minLength: 1 },
              subject: { type: 'string', minLength: 1, maxLength: 255 },
              loginId: { type: 'string' }
            },
            required: ['connectionId', 'issuer', 'subject']
          }
        }
      }
    }
  }, async (req) => {
    const body = { ...req.body, email: normalizeEmail(req.body.email) || undefined }
    const user = body.identity
      ? await loginWithIdentity(body)
      : await loginWithEmail(body)

    req.session.set('user', sessionUserOf(user))
    return user
  })
}
