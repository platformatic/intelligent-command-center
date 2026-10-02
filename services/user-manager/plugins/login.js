/// <reference path="../global.d.ts" />
'use strict'

const { UnknownUserError } = require('../lib/errors')
const { normalizeEmail } = require('../lib/normalize-email')

// The session keeps only the identity. Role and grants are reloaded on every
// request by /authorize, so changes apply without a new login.
function sessionUserOf (user) {
  return { id: user.id, email: user.email, username: user.username }
}

/** @param {import('fastify').FastifyInstance} fastify */
module.exports = async function (fastify, opts) {
  fastify.post('/login', async (req, res) => {
    const { username, externalId } = req.body
    const email = normalizeEmail(req.body.email)
    const found = await fastify.platformatic.entities.user.find({
      where: {
        email: {
          eq: email
        }
      }
    })

    if (found.length > 0) {
      const loggedInUser = found[0]
      if (loggedInUser.joined === false) {
        // update the user with the data
        const updatedUser = await fastify.platformatic.entities.user.save({
          fields: ['id', 'username', 'email', 'externalId', 'role', 'joined'],
          input: {
            id: loggedInUser.id,
            username,
            externalId,
            joined: true
          }
        })
        req.session.set('user', sessionUserOf(updatedUser))
        return updatedUser
      } else {
        // the user already joined, we can return it
        req.session.set('user', sessionUserOf(loggedInUser))
        return loggedInUser
      }
    }
    throw new UnknownUserError(email)
  })
}
