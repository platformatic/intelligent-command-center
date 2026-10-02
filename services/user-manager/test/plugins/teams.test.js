'use strict'

const { test } = require('node:test')
const assert = require('node:assert')
const { getServer, createUser, createTeam, xUser, userPrincipal } = require('../helper')

test('team tables have no generated REST or GraphQL routes', async (t) => {
  const server = await getServer(t)
  const user = await createUser(server, { email: 'john@doe.com' })
  const headers = { 'x-user': xUser(userPrincipal(user, { all: 'admin', apps: {} })) }

  for (const url of [
    '/teamMembers',
    `/users/${user.id}/teamMemberUserId`,
    '/teamApplications',
    '/invitationDeliveries',
    `/users/${user.id}/teamMembers`,
    `/users/${user.id}/invitationDeliveries`
  ]) {
    const res = await server.inject({ method: 'GET', url, headers })
    assert.equal(res.statusCode, 404, url)
  }

  const created = await server.inject({
    method: 'POST',
    url: '/teamMembers',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ teamId: user.id, userId: user.id, role: 'admin' })
  })
  assert.equal(created.statusCode, 404)

  const graphql = await server.inject({
    method: 'POST',
    url: '/graphql',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ query: '{ teams { id } }' })
  })
  assert.equal(graphql.statusCode, 404)
})

test('entity writes from a non-super-admin request are rejected', async (t) => {
  const server = await getServer(t)
  const user = await createUser(server, { email: 'john@doe.com' })
  const team = await createTeam(server, { name: 'ops' })
  const reply = { request: { user: userPrincipal(user, { all: 'admin', apps: {} }) } }
  const { team: teamEntity, teamMember } = server.platformatic.entities

  await assert.rejects(
    teamEntity.save({ input: { name: 'all', allApplications: true }, ctx: { reply } }),
    /Only a super-admin can manage teams/
  )
  await assert.rejects(
    teamMember.save({ input: { teamId: team.id, userId: user.id, role: 'admin' }, ctx: { reply } }),
    /Only a super-admin can manage teams/
  )
  await assert.rejects(
    teamEntity.delete({ where: { id: { eq: team.id } }, ctx: { reply } }),
    /Only a super-admin can manage teams/
  )
})

test('entity validation', async (t) => {
  const server = await getServer(t)
  const user = await createUser(server, { email: 'john@doe.com' })
  const team = await createTeam(server, { name: 'ops' })
  const { team: teamEntity, teamMember } = server.platformatic.entities

  await assert.rejects(teamEntity.save({ input: { name: '   ' } }), /name must not be empty/)
  const saved = await teamEntity.save({ input: { name: '  billing  ' } })
  assert.equal(saved.name, 'billing')

  await assert.rejects(
    teamMember.save({ input: { teamId: team.id, userId: user.id, role: 'owner' } }),
    /Invalid role owner/
  )
})
