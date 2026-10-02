/// <reference path="../global.d.ts" />
'use strict'

const fp = require('fastify-plugin')
const errors = require('../lib/errors')
const { computeGrantDetails, computeGrantSummaries } = require('../lib/grants')
const { recordTeamActivity } = require('../lib/activities')

const TEAM_ROLES = ['admin', 'viewer']
const uuid = { type: 'string', format: 'uuid' }

const teamSchema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    name: { type: 'string' },
    description: { type: 'string', nullable: true },
    allApplications: { type: 'boolean' },
    membersCount: { type: 'integer' },
    applicationsCount: { type: 'integer' },
    role: { type: 'string', nullable: true },
    createdAt: { type: 'string', nullable: true },
    updatedAt: { type: 'string', nullable: true }
  }
}

const memberSchema = {
  type: 'object',
  properties: {
    userId: { type: 'string' },
    email: { type: 'string', nullable: true },
    username: { type: 'string', nullable: true },
    joined: { type: 'boolean', nullable: true },
    globalRole: { type: 'string', nullable: true },
    role: { type: 'string' },
    createdAt: { type: 'string', nullable: true }
  }
}

const grantsSchema = {
  type: 'object',
  properties: {
    all: { type: 'string', nullable: true },
    apps: { type: 'object', additionalProperties: { type: 'string' } }
  }
}

function requestOf (ctx) {
  return ctx?.reply?.request ?? ctx?.req ?? null
}

// Team management is super-admin only. A request without `x-user` comes
// from another ICC service and is trusted.
function assertTeamsManager (req) {
  if (req?.user && req.user.role !== 'super-admin') {
    throw new errors.SuperAdminRequiredError('manage teams')
  }
}

function toIso (value) {
  if (!value) return null
  return value instanceof Date ? value.toISOString() : String(value)
}

function teamRow (row) {
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? null,
    allApplications: row.all_applications ?? row.allApplications,
    membersCount: row.members_count !== undefined ? Number(row.members_count) : undefined,
    applicationsCount: row.applications_count !== undefined ? Number(row.applications_count) : undefined,
    role: row.member_role ?? null,
    createdAt: toIso(row.created_at ?? row.createdAt),
    updatedAt: toIso(row.updated_at ?? row.updatedAt)
  }
}

function normalizeTeamName (name) {
  if (typeof name !== 'string') return name
  return name.trim()
}

/** @param {import('fastify').FastifyInstance} app */
async function teamsPlugin (app) {
  const { entities, db, sql } = app.platformatic

  // Guards on the entities themselves, so every caller goes through the same
  // rules. The tables have no generated REST or GraphQL routes; the custom
  // routes below are their only public API.
  function guardWrites (validate) {
    return {
      save: async (save, opts) => {
        assertTeamsManager(requestOf(opts.ctx))
        if (validate) validate(opts.input)
        const result = await save(opts)
        app.invalidateGrants('*')
        return result
      },
      insert: async (insert, opts) => {
        assertTeamsManager(requestOf(opts.ctx))
        if (validate) {
          for (const input of opts.inputs) validate(input)
        }
        const result = await insert(opts)
        app.invalidateGrants('*')
        return result
      },
      delete: async (del, opts) => {
        assertTeamsManager(requestOf(opts.ctx))
        const result = await del(opts)
        app.invalidateGrants('*')
        return result
      },
      updateMany: async (updateMany, opts) => {
        assertTeamsManager(requestOf(opts.ctx))
        if (validate) validate(opts.input)
        const result = await updateMany(opts)
        app.invalidateGrants('*')
        return result
      }
    }
  }

  app.platformatic.addEntityHooks('team', guardWrites((input) => {
    if (input.name !== undefined) {
      input.name = normalizeTeamName(input.name)
      if (!input.name) throw new errors.InvalidTeamError('name must not be empty')
    }
  }))

  app.platformatic.addEntityHooks('teamMember', guardWrites((input) => {
    if (input.role !== undefined && !TEAM_ROLES.includes(input.role)) {
      throw new errors.InvalidRoleError(input.role, TEAM_ROLES.join(', '))
    }
  }))

  app.platformatic.addEntityHooks('teamApplication', guardWrites())

  async function getTeam (teamId) {
    const rows = await db.query(sql`
      SELECT t.*,
        (SELECT count(*) FROM team_members m WHERE m.team_id = t.id) AS members_count,
        (SELECT count(*) FROM team_applications a WHERE a.team_id = t.id) AS applications_count
      FROM teams t WHERE t.id = ${teamId}
    `)
    if (rows.length === 0) throw new errors.TeamNotFoundError(teamId)
    return teamRow(rows[0])
  }

  async function getMember (teamId, userId) {
    const rows = await db.query(sql`
      SELECT m.user_id, m.role, m.created_at, u.email, u.username, u.joined, u.role AS global_role
      FROM team_members m JOIN users u ON u.id = m.user_id
      WHERE m.team_id = ${teamId} AND m.user_id = ${userId}
    `)
    return rows[0] ? memberRow(rows[0]) : null
  }

  function memberRow (row) {
    return {
      userId: row.user_id,
      email: row.email,
      username: row.username,
      joined: row.joined,
      globalRole: row.global_role,
      role: row.role,
      createdAt: toIso(row.created_at)
    }
  }

  async function assertUserExists (userId) {
    const user = await app.loadUser(userId)
    if (!user) throw new errors.UserNotFoundError(userId)
    return user
  }

  // Adds or updates a membership in the given transaction. Returns what
  // changed so repeated calls report `unchanged` instead of failing.
  async function upsertMembership (tx, teamId, userId, role) {
    const rows = await tx.query(sql`
      INSERT INTO team_members (team_id, user_id, role)
      VALUES (${teamId}, ${userId}, ${role})
      ON CONFLICT (team_id, user_id) DO UPDATE SET role = EXCLUDED.role
      RETURNING (xmax = 0) AS inserted
    `)
    return rows[0].inserted ? 'created' : 'updated'
  }

  app.decorate('teams', {
    getTeam,
    getMember,
    upsertMembership,
    assertTeamsManager,
    TEAM_ROLES
  })

  // ---------------------------------------------------------------- teams

  app.get('/teams', {
    schema: { response: { 200: { type: 'array', items: teamSchema } } }
  }, async (req) => {
    const user = req.user
    const everything = !user || user.role === 'super-admin'
    const rows = await db.query(sql`
      SELECT t.*,
        (SELECT count(*) FROM team_members m WHERE m.team_id = t.id) AS members_count,
        (SELECT count(*) FROM team_applications a WHERE a.team_id = t.id) AS applications_count,
        ${everything ? sql`NULL` : sql`me.role`} AS member_role
      FROM teams t
      ${everything ? sql`` : sql`JOIN team_members me ON me.team_id = t.id AND me.user_id = ${user.id}`}
      ORDER BY t.name
    `)
    const teams = []
    for (const row of rows) teams.push(teamRow(row))
    return teams
  })

  app.get('/teams/:id', {
    schema: {
      params: { type: 'object', properties: { id: uuid }, required: ['id'] },
      response: { 200: teamSchema }
    }
  }, async (req) => {
    const team = await getTeam(req.params.id)
    if (req.user && req.user.role !== 'super-admin') {
      const member = await getMember(team.id, req.user.id)
      if (!member) throw new errors.TeamNotFoundError(req.params.id)
      team.role = member.role
    }
    return team
  })

  // -------------------------------------------------------------- members

  app.get('/teams/:id/members', {
    schema: {
      params: { type: 'object', properties: { id: uuid }, required: ['id'] },
      response: { 200: { type: 'array', items: memberSchema } }
    }
  }, async (req) => {
    assertTeamsManager(req)
    await getTeam(req.params.id)
    const rows = await db.query(sql`
      SELECT m.user_id, m.role, m.created_at, u.email, u.username, u.joined, u.role AS global_role
      FROM team_members m JOIN users u ON u.id = m.user_id
      WHERE m.team_id = ${req.params.id}
      ORDER BY coalesce(u.username, u.email)
    `)
    const members = []
    for (const row of rows) members.push(memberRow(row))
    return members
  })

  app.post('/teams/:id/members', {
    schema: {
      params: { type: 'object', properties: { id: uuid }, required: ['id'] },
      body: {
        type: 'object',
        properties: {
          userId: uuid,
          role: { type: 'string', enum: TEAM_ROLES }
        },
        required: ['userId', 'role'],
        additionalProperties: false
      },
      response: { 200: memberSchema }
    }
  }, async (req, reply) => {
    assertTeamsManager(req)
    const team = await getTeam(req.params.id)
    const user = await assertUserExists(req.body.userId)
    const before = await getMember(team.id, user.id)

    await db.tx((tx) => upsertMembership(tx, team.id, user.id, req.body.role))
    app.invalidateGrants(user.id)

    if (!before) {
      await recordTeamActivity(req.log, req, 'TEAM_MEMBER_ADD', {
        teamId: team.id,
        data: { teamName: team.name, memberId: user.id, memberEmail: user.email, role: req.body.role }
      })
    } else if (before.role !== req.body.role) {
      await recordTeamActivity(req.log, req, 'TEAM_MEMBER_ROLE_CHANGE', {
        teamId: team.id,
        data: { teamName: team.name, memberId: user.id, memberEmail: user.email, role: req.body.role, previousRole: before.role }
      })
    }
    return getMember(team.id, user.id)
  })

  app.put('/teams/:id/members/:userId', {
    schema: {
      params: { type: 'object', properties: { id: uuid, userId: uuid }, required: ['id', 'userId'] },
      body: {
        type: 'object',
        properties: { role: { type: 'string', enum: TEAM_ROLES } },
        required: ['role'],
        additionalProperties: false
      },
      response: { 200: memberSchema }
    }
  }, async (req, reply) => {
    assertTeamsManager(req)
    const team = await getTeam(req.params.id)
    const before = await getMember(team.id, req.params.userId)
    if (!before) throw new errors.MembershipNotFoundError(req.params.userId, team.id)

    if (before.role !== req.body.role) {
      await entities.teamMember.updateMany({
        where: { teamId: { eq: team.id }, userId: { eq: before.userId } },
        input: { role: req.body.role },
        ctx: { reply }
      })
      await recordTeamActivity(req.log, req, 'TEAM_MEMBER_ROLE_CHANGE', {
        teamId: team.id,
        data: { teamName: team.name, memberId: before.userId, memberEmail: before.email, role: req.body.role, previousRole: before.role }
      })
    }
    return getMember(team.id, before.userId)
  })

  app.delete('/teams/:id/members/:userId', {
    schema: {
      params: { type: 'object', properties: { id: uuid, userId: uuid }, required: ['id', 'userId'] },
      response: { 200: memberSchema }
    }
  }, async (req, reply) => {
    assertTeamsManager(req)
    const team = await getTeam(req.params.id)
    const member = await getMember(team.id, req.params.userId)
    if (!member) throw new errors.MembershipNotFoundError(req.params.userId, team.id)

    await entities.teamMember.delete({
      where: { teamId: { eq: team.id }, userId: { eq: member.userId } },
      ctx: { reply }
    })
    await recordTeamActivity(req.log, req, 'TEAM_MEMBER_REMOVE', {
      teamId: team.id,
      data: { teamName: team.name, memberId: member.userId, memberEmail: member.email, role: member.role }
    })
    return member
  })

  // --------------------------------------------------------------- lookups

  app.get('/users/:id/grants', {
    schema: {
      params: { type: 'object', properties: { id: uuid }, required: ['id'] },
      response: {
        200: {
          type: 'object',
          properties: {
            userId: { type: 'string' },
            role: { type: 'string' },
            grants: grantsSchema,
            teams: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string' },
                  name: { type: 'string' },
                  role: { type: 'string' },
                  allApplications: { type: 'boolean' },
                  applicationIds: { type: 'array', items: { type: 'string' } }
                }
              }
            },
            sources: {
              type: 'object',
              properties: {
                all: { type: 'array', items: { type: 'string' } },
                apps: { type: 'object', additionalProperties: { type: 'array', items: { type: 'string' } } }
              }
            }
          }
        }
      }
    }
  }, async (req) => {
    if (req.user && req.user.role !== 'super-admin' && req.user.id !== req.params.id) {
      throw new errors.ForbiddenError('You can only read your own grants')
    }
    const user = await assertUserExists(req.params.id)
    const details = await computeGrantDetails(db, sql, user)
    return { userId: user.id, role: user.role, ...details }
  })

  app.get('/users/grants-summary', {
    schema: {
      response: {
        200: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              email: { type: 'string', nullable: true },
              username: { type: 'string', nullable: true },
              joined: { type: 'boolean', nullable: true },
              role: { type: 'string' },
              teamsCount: { type: 'integer' },
              all: { type: 'string', nullable: true },
              appAdminCount: { type: 'integer' },
              appViewerCount: { type: 'integer' },
              invitation: { type: 'string', nullable: true }
            }
          }
        }
      }
    }
  }, async (req) => {
    if (req.user && req.user.role !== 'super-admin') {
      throw new errors.SuperAdminRequiredError('list user access')
    }
    const users = await db.query(sql`
      SELECT u.id, u.email, u.username, u.joined, u.role, d.status AS invitation
      FROM users u LEFT JOIN invitation_deliveries d ON d.user_id = u.id
      ORDER BY coalesce(u.username, u.email)
    `)
    const summaries = await computeGrantSummaries(db, sql, users)
    const out = []
    for (const user of users) {
      out.push({
        id: user.id,
        email: user.email,
        username: user.username,
        joined: user.joined,
        role: user.role,
        invitation: user.invitation ?? null,
        ...summaries[user.id]
      })
    }
    return out
  })
}

module.exports = fp(teamsPlugin, { name: 'teams', dependencies: ['grants', 'auth'] })
