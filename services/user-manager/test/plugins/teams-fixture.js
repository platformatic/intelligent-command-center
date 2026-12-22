'use strict'

const {
  getServer,
  createUser,
  createTeam,
  startMocks,
  xUser,
  superAdminPrincipal,
  userPrincipal
} = require('../helper')

const APP_A = '6f0c2b4e-8f56-4a2b-9a57-1a2f6c1f4b10'
const APP_B = '0b8f5d3c-2e4a-4c7b-8f1d-9a6e5c4b3a21'
const APP_UNKNOWN = '9d7c6b5a-4e3f-4a2b-8c1d-0e9f8a7b6c5d'

async function setup (t, { emails = false } = {}) {
  const mocks = await startMocks(t, { activeApplicationIds: [APP_A, APP_B] })
  if (emails) {
    process.env.PLT_USER_MANAGER_SEND_INVITE_EMAILS = 'true'
    t.after(() => { delete process.env.PLT_USER_MANAGER_SEND_INVITE_EMAILS })
  }
  const server = await getServer(t)
  const sent = []
  server.setInviteEmailSender(async (email) => {
    sent.push(email)
    return { success: true }
  })

  const superAdmin = await createUser(server, { email: 'sa@icc.dev', role: 'super-admin' })
  const teamAdmin = await createUser(server, { email: 'team-admin@icc.dev' })
  const viewer = await createUser(server, { email: 'viewer@icc.dev' })
  const team = await createTeam(server, {
    name: 'billing',
    applicationIds: [APP_A],
    members: [{ user: teamAdmin, role: 'admin' }, { user: viewer, role: 'viewer' }]
  })

  function as (user, grants) {
    const principal = user.role === 'super-admin' ? superAdminPrincipal(user) : userPrincipal(user, grants)
    return (method, url, body) => server.inject({
      method,
      url,
      headers: {
        'x-user': xUser(principal),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {})
      },
      body: body !== undefined ? JSON.stringify(body) : undefined
    })
  }

  return {
    server,
    mocks,
    sent,
    team,
    users: { superAdmin, teamAdmin, viewer },
    sa: as(superAdmin),
    admin: as(teamAdmin, { all: null, apps: { [APP_A]: 'admin' } }),
    view: as(viewer, { all: null, apps: { [APP_A]: 'viewer' } })
  }
}

module.exports = { setup, APP_A, APP_B, APP_UNKNOWN }
