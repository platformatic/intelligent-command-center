'use strict'

const { join } = require('node:path')
const { readFile } = require('node:fs/promises')
const { randomBytes } = require('node:crypto')
const Fastify = require('fastify')
const platformaticDb = require('@platformatic/db')

const DEFAULT_TEAM_ID = '00000000-0000-0000-0000-000000000001'
const connectionString = 'postgres://postgres:postgres@127.0.0.1:5433/user_manager'

process.env.PLT_ICC_SESSION_SECRET ||= 'test-secret'

async function getServer (t, users = []) {
  process.env.PLT_USER_MANAGER_SESSION_SECRET_KEY = randomBytes(32).toString('base64url')

  const config = JSON.parse(await readFile(join(__dirname, '..', 'platformatic.json'), 'utf8'))
  // Add your config customizations here. For example you want to set
  // all things that are set in the config file to read from an env variable
  config.server ||= {}
  config.server.logger = {
    level: 'error'
  }

  config.plugins = {
    paths: [
      {
        path: join(__dirname, '..', 'plugins'),
        encapsulate: false
      }
    ]
  }
  config.watch = false

  config.migrations.dir = join(__dirname, '..', 'migrations')
  config.migrations.autoApply = true
  config.types.autogenerate = true
  config.db.connectionString = connectionString

  // Add your config customizations here
  const capability = await platformaticDb.create(join(__dirname, '..'), config)
  await capability.init()
  const server = capability.getApplication()
  const { db, sql } = server.platformatic
  if (process.env.PLT_USER_MANAGER_SUPER_ADMIN_EMAIL || process.env.PLT_SSO_SUPER_ADMIN_EMAILS) {
    // do not delete the databases, the test will fail
  } else {
    await clearUserDb(db, sql)
  }
  t && t.after(async () => {
    await clearUserDb(db, sql)
    await capability.stop()
    delete process.env.PLT_USER_MANAGER_SESSION_SECRET_KEY
    delete process.env.PLT_USER_MANAGER_SUPER_ADMIN_EMAIL
    delete process.env.PLT_SSO_SUPER_ADMIN_EMAILS
  })

  if (users.length > 0) {
    await server.platformatic.entities.user.insert({
      inputs: users,
      skipAuth: true
    })
  }
  return server
}

/**
 * Generate the cookie to be sent to simulate a user authenticated and logged in.
 * The session holds only the identity; /authorize and /me reload the user
 * from the database by id.
 * @param {*} serverInstance the server instance
 * @param {*} user an user object with at least `id`, `email`, `username`
 * @returns {string} the cookie value
 */
function createUserSessionCookie (serverInstance, user) {
  const session = serverInstance.createSecureSession({
    user: { id: user.id, email: user.email, username: user.username }
  })
  const cookieString = serverInstance.encodeSecureSession(session)
  return `auth-cookie-name=${encodeURIComponent(cookieString)}; Path=/; HttpOnly`
}

async function createUser (server, opts) {
  const { email, role = 'user', joined = true } = opts
  const username = 'username' in opts ? opts.username : email.split('@')[0]
  const [user] = await server.platformatic.entities.user.insert({
    inputs: [{ email, role, username, joined }],
    skipAuth: true
  })
  return user
}

async function createTeam (server, { name, allApplications = false, members = [], applicationIds = [] }) {
  const { db, sql } = server.platformatic
  const [team] = await db.query(sql`
    INSERT INTO teams (name, all_applications) VALUES (${name}, ${allApplications}) RETURNING id, name
  `)
  for (const { user, role } of members) {
    await db.query(sql`INSERT INTO team_members (team_id, user_id, role) VALUES (${team.id}, ${user.id}, ${role})`)
  }
  for (const applicationId of applicationIds) {
    await db.query(sql`INSERT INTO team_applications (team_id, application_id) VALUES (${team.id}, ${applicationId})`)
  }
  server.invalidateGrants('*')
  return team
}

// The `x-user` header the gateway sets after /authorize.
function xUser (principal) {
  return JSON.stringify(principal)
}

function superAdminPrincipal (user) {
  return { id: user.id, email: user.email, username: user.username, role: 'super-admin', grants: { all: 'admin', apps: {} } }
}

function userPrincipal (user, grants = { all: null, apps: {} }) {
  return { id: user.id, email: user.email, username: user.username, role: 'user', grants }
}

// Mock control-plane (application checks) and activities (team events).
async function startMocks (t, { activeApplicationIds = [] } = {}) {
  const events = []

  const controlPlane = Fastify()
  controlPlane.get('/applications/', async (req) => {
    const id = req.query['where.id.eq']
    return activeApplicationIds.includes(id) ? [{ id }] : []
  })
  const activities = Fastify()
  activities.post('/events', async (req) => {
    events.push(req.body)
    return { id: 'x' }
  })

  // The gateway route that relays UI updates to open browsers.
  const updates = []
  const main = Fastify()
  main.post('/api/updates/icc', async (req, reply) => {
    updates.push({ secret: req.headers['x-plt-icc-session-secret'], ...req.body })
    return reply.code(204).send()
  })

  process.env.PLT_CONTROL_PLANE_URL = await controlPlane.listen({ port: 0 })
  process.env.PLT_ACTIVITIES_URL = await activities.listen({ port: 0 })
  process.env.PLT_MAIN_SERVICE_URL = await main.listen({ port: 0 })

  t.after(async () => {
    await controlPlane.close()
    await activities.close()
    await main.close()
    delete process.env.PLT_CONTROL_PLANE_URL
    delete process.env.PLT_ACTIVITIES_URL
    delete process.env.PLT_MAIN_SERVICE_URL
  })
  return { events, updates }
}

async function clearUserDb (db, sql) {
  await db.query(sql`DELETE FROM invitation_deliveries;`)
  await db.query(sql`DELETE FROM team_applications;`)
  await db.query(sql`DELETE FROM team_members;`)
  await db.query(sql`DELETE FROM teams WHERE id <> ${DEFAULT_TEAM_ID};`)
  await db.query(sql`DELETE FROM users;`)
}

module.exports.createUserSessionCookie = createUserSessionCookie
module.exports.getServer = getServer
module.exports.clearUserDb = clearUserDb
module.exports.createUser = createUser
module.exports.createTeam = createTeam
module.exports.xUser = xUser
module.exports.superAdminPrincipal = superAdminPrincipal
module.exports.userPrincipal = userPrincipal
module.exports.startMocks = startMocks
module.exports.DEFAULT_TEAM_ID = DEFAULT_TEAM_ID
module.exports.connectionString = connectionString
