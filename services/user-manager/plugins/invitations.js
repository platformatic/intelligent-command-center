/// <reference path="../global.d.ts" />
'use strict'

const fp = require('fastify-plugin')
const errors = require('../lib/errors')
const { normalizeEmail } = require('../lib/normalize-email')
const { initializeResend, sendInviteEmail } = require('../lib/email')
const { recordTeamActivity } = require('../lib/activities')

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

const invitationResultSchema = {
  type: 'object',
  properties: {
    email: { type: 'string' },
    userId: { type: 'string' },
    userCreated: { type: 'boolean' },
    joined: { type: 'boolean' },
    membership: { type: 'string', nullable: true },
    delivery: { type: 'string' },
    error: { type: 'string', nullable: true }
  }
}

// Invitation service shared by `POST /teams/:id/invitations` and
// `POST /users/invitations`.
//
// 1. In one transaction: create or reuse the user (the unique index on
//    lower(trim(email)) serialises concurrent requests), add the membership
//    and, for a user who has not joined, a delivery record.
// 2. After commit, send the email. A delivery moves pending -> sending ->
//    sent | failed through a conditional update, so concurrent requests send
//    it at most once. A record left in `sending` by a crash becomes
//    `unknown` on restart and is not sent again automatically.
/** @param {import('fastify').FastifyInstance} app */
async function invitationsPlugin (app) {
  const { db, sql } = app.platformatic

  const emailEnabled = (app.config.PLT_USER_MANAGER_SEND_INVITE_EMAILS ?? process.env.PLT_USER_MANAGER_SEND_INVITE_EMAILS) === 'true'
  const resendApiKey = app.config.PLT_RESEND_API_KEY ?? process.env.PLT_RESEND_API_KEY
  if (emailEnabled && resendApiKey) initializeResend(resendApiKey)

  // Tests replace the sender to simulate provider failures.
  let sender = sendInviteEmail
  app.decorate('setInviteEmailSender', (fn) => { sender = fn })

  async function findOrCreateUser (tx, email) {
    const inserted = await tx.query(sql`
      INSERT INTO users (email, role, joined)
      VALUES (${email}, 'user', false)
      ON CONFLICT ((lower(trim(email)))) WHERE email IS NOT NULL DO NOTHING
      RETURNING id, email, joined, role
    `)
    if (inserted.length > 0) return { user: inserted[0], created: true }

    const found = await tx.query(sql`
      SELECT id, email, joined, role FROM users WHERE lower(trim(email)) = ${email}
    `)
    return { user: found[0], created: false }
  }

  async function ensureDelivery (tx, user, inviterName) {
    await tx.query(sql`
      INSERT INTO invitation_deliveries (user_id, email, inviter_name)
      VALUES (${user.id}, ${user.email}, ${inviterName})
      ON CONFLICT (user_id) DO NOTHING
    `)
  }

  // Claims the delivery for sending. Returns the row when this caller must
  // send the email, or the current status otherwise.
  async function claimDelivery (userId, allowed) {
    const claimed = await db.query(sql`
      UPDATE invitation_deliveries
      SET status = 'sending', attempts = attempts + 1, updated_at = now()
      WHERE user_id = ${userId}
        AND status IN (${sql.join(allowed.map((s) => sql`${s}`), sql`, `)})
      RETURNING id, email, inviter_name
    `)
    if (claimed.length > 0) return { row: claimed[0] }
    const current = await db.query(sql`SELECT status FROM invitation_deliveries WHERE user_id = ${userId}`)
    return { status: current[0]?.status ?? 'none' }
  }

  async function deliver (userId, allowed = ['pending', 'failed']) {
    const { row, status } = await claimDelivery(userId, allowed)
    if (!row) return { delivery: status }

    let result
    try {
      result = await sender(row.email, row.inviter_name || 'Admin')
    } catch (err) {
      result = { success: false, error: err.message }
    }

    const next = result?.success ? 'sent' : 'failed'
    const lastError = result?.success ? null : String(result?.error ?? 'unknown error')
    await db.query(sql`
      UPDATE invitation_deliveries
      SET status = ${next}, last_error = ${lastError}, updated_at = now()
      WHERE id = ${row.id}
    `)
    if (next === 'failed') {
      app.log.warn({ userId, error: lastError }, 'invitation email failed')
    }
    return { delivery: next, error: lastError }
  }

  async function invite ({ email: rawEmail, teamId, role, inviterName, req }) {
    const email = normalizeEmail(rawEmail)
    if (!email || !EMAIL_RE.test(email)) throw new errors.InvalidEmailError(String(rawEmail))

    const team = teamId ? await app.teams.getTeam(teamId) : null
    const outcome = await db.tx(async (tx) => {
      const { user, created } = await findOrCreateUser(tx, email)
      const membership = team ? await app.teams.upsertMembership(tx, team.id, user.id, role) : null
      // A joined user gets the membership without another email.
      if (emailEnabled && !user.joined) await ensureDelivery(tx, user, inviterName)
      return { user, created, membership }
    })

    const { user, created, membership } = outcome
    if (team) app.invalidateGrants(user.id)
    else if (created) app.notifyAccessChanged()

    let delivery = { delivery: 'skipped' }
    if (!emailEnabled) {
      delivery = { delivery: 'disabled' }
    } else if (!user.joined) {
      delivery = await deliver(user.id)
    }

    if (team && membership === 'created') {
      await recordTeamActivity(req.log, req, 'TEAM_MEMBER_ADD', {
        teamId: team.id,
        data: { teamName: team.name, memberId: user.id, memberEmail: user.email, role }
      })
    }

    return {
      email,
      userId: user.id,
      userCreated: created,
      joined: user.joined,
      membership,
      delivery: delivery.delivery,
      error: delivery.error ?? null
    }
  }

  app.decorate('inviteUser', invite)
  app.decorate('deliverInvitation', deliver)

  function inviterNameOf (req) {
    return req.user?.username || req.user?.email || 'Admin'
  }

  app.post('/users/invitations', {
    schema: {
      body: {
        type: 'object',
        properties: { email: { type: 'string', minLength: 3, maxLength: 255 } },
        required: ['email'],
        additionalProperties: false
      },
      response: { 200: invitationResultSchema }
    }
  }, async (req) => {
    if (req.user && req.user.role !== 'super-admin') {
      throw new errors.SuperAdminRequiredError('invite users')
    }
    return invite({ email: req.body.email, inviterName: inviterNameOf(req), req })
  })

  app.post('/teams/:id/invitations', {
    schema: {
      params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } }, required: ['id'] },
      body: {
        type: 'object',
        properties: {
          email: { type: 'string', minLength: 3, maxLength: 255 },
          role: { type: 'string', enum: ['admin', 'viewer'] }
        },
        required: ['email', 'role'],
        additionalProperties: false
      },
      response: { 200: invitationResultSchema }
    }
  }, async (req) => {
    app.teams.assertTeamsManager(req)
    return invite({
      email: req.body.email,
      teamId: req.params.id,
      role: req.body.role,
      inviterName: inviterNameOf(req),
      req
    })
  })

  // Explicit resend by a super-admin: retries a failed delivery, or one whose
  // outcome is unknown. A delivery already sent is not repeated.
  app.post('/users/:id/invitation/resend', {
    schema: {
      params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } }, required: ['id'] },
      response: {
        200: {
          type: 'object',
          properties: {
            delivery: { type: 'string' },
            error: { type: 'string', nullable: true }
          }
        }
      }
    }
  }, async (req) => {
    if (req.user && req.user.role !== 'super-admin') {
      throw new errors.SuperAdminRequiredError('resend invitations')
    }
    const user = await app.loadUser(req.params.id)
    if (!user) throw new errors.UserNotFoundError(req.params.id)
    if (!emailEnabled) return { delivery: 'disabled', error: null }
    if (user.joined) return { delivery: 'skipped', error: null }

    await db.query(sql`
      INSERT INTO invitation_deliveries (user_id, email, inviter_name)
      VALUES (${user.id}, ${user.email}, ${inviterNameOf(req)})
      ON CONFLICT (user_id) DO NOTHING
    `)
    const result = await deliver(user.id, ['pending', 'failed', 'unknown'])
    return { delivery: result.delivery, error: result.error ?? null }
  })

  // Crash recovery. An interrupted send may or may not have reached the
  // provider, so it is reported rather than repeated. Pending deliveries
  // committed before the crash are sent once the server is ready.
  app.addHook('onReady', async () => {
    await db.query(sql`
      UPDATE invitation_deliveries SET status = 'unknown', updated_at = now()
      WHERE status = 'sending'
    `)
    if (!emailEnabled) return

    const pending = await db.query(sql`SELECT user_id FROM invitation_deliveries WHERE status = 'pending'`)
    if (pending.length === 0) return
    setImmediate(async () => {
      for (const row of pending) {
        try {
          await deliver(row.user_id, ['pending'])
        } catch (err) {
          app.log.warn({ err, userId: row.user_id }, 'failed to resume invitation delivery')
        }
      }
    })
  })
}

module.exports = fp(invitationsPlugin, { name: 'invitations', dependencies: ['teams', 'grants', 'config'] })
