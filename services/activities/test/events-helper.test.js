'use strict'

const { test } = require('node:test')
const assert = require('node:assert')
const { randomUUID } = require('node:crypto')

const userLoginEvent = require('../events/user-login-event')
const createApplicationEvent = require('../events/create-application-event')
const teamEvent = require('../events/team-event')
const { getPayloadForEventType, getTypes } = require('../events')

const testUser = {
  id: randomUUID(),
  username: 'testuser'
}

test('user login event helper', async (t) => {
  const helper = userLoginEvent(testUser.id, testUser.username)

  assert.deepEqual(helper, {
    description: 'logged in',
    event: 'USER_LOGIN',
    objectId: testUser.id,
    objectType: 'user',
    userId: testUser.id,
    username: 'testuser'
  })
})

test('create application event helper', async (t) => {
  const applicationId = randomUUID()
  const applicationName = 'test-application-1'
  const helper = createApplicationEvent(applicationId, applicationName)

  assert.deepEqual(helper, {
    applicationId,
    description: `created a new application "${applicationName}"`,
    event: 'APPLICATION_CREATE',
    objectId: applicationId,
    objectType: 'application'
  })
})

test('team event helper', async (t) => {
  const teamId = randomUUID()
  const applicationId = randomUUID()

  assert.deepEqual(teamEvent('TEAM_MEMBER_ADD', {
    userId: testUser.id,
    username: testUser.username,
    targetId: teamId,
    data: { teamName: 'ops', memberEmail: 'a@b.c', role: 'viewer' }
  }), {
    userId: testUser.id,
    username: 'testuser',
    applicationId: null,
    objectId: teamId,
    objectType: 'team',
    event: 'TEAM_MEMBER_ADD',
    description: 'added a@b.c to team "ops" as viewer',
    data: { teamName: 'ops', memberEmail: 'a@b.c', role: 'viewer' }
  })

  const payload = getPayloadForEventType('TEAM_APPLICATION_ASSIGN', {
    userId: testUser.id,
    username: testUser.username,
    targetId: teamId,
    applicationId,
    data: { teamName: 'ops' }
  })
  assert.strictEqual(payload.applicationId, applicationId)
  assert.strictEqual(payload.description, 'assigned a Watt to team "ops"')
  assert.strictEqual(getTypes().TEAM_CREATE, 'Team Create')
})
