'use strict'

const { test } = require('node:test')
const assert = require('node:assert')
const { join } = require('node:path')
const { readFile } = require('node:fs/promises')
const platformaticDb = require('@platformatic/db')
const { getServer, DEFAULT_TEAM_ID } = require('../helper')
const { audit } = require('../../scripts/audit-duplicate-emails')

const DB_NAME = 'user_manager_migrations_test'
const MIGRATIONS = join(__dirname, '..', '..', 'migrations')

// A bare database connection, without plugins or migrations, to replay the
// SQL files one release at a time.
async function openScratchDb (t) {
  const admin = await getServer(t)
  const { db, sql } = admin.platformatic
  await db.query(sql`DROP DATABASE IF EXISTS ${sql.ident(DB_NAME)}`)
  await db.query(sql`CREATE DATABASE ${sql.ident(DB_NAME)}`)

  const capability = await platformaticDb.create(join(__dirname, '..', '..'), {
    server: { logger: { level: 'error' } },
    db: { connectionString: `postgres://postgres:postgres@127.0.0.1:5433/${DB_NAME}`, openapi: false, graphql: false },
    watch: false
  })
  await capability.init()
  const app = capability.getApplication()
  // The scratch database is dropped by the next run; the admin connection is
  // already closed when this hook runs.
  t.after(() => capability.stop())
  return app.platformatic
}

async function run (platformatic, file) {
  const content = await readFile(join(MIGRATIONS, file), 'utf8')
  const { db, sql } = platformatic
  await db.query(sql.__dangerous__rawValue(content))
}

async function roles (platformatic) {
  const { db, sql } = platformatic
  const rows = await db.query(sql`
    SELECT u.email, u.role, m.role AS team_role
    FROM users u LEFT JOIN team_members m ON m.user_id = u.id AND m.team_id = ${DEFAULT_TEAM_ID}
    ORDER BY u.email
  `)
  const out = {}
  for (const row of rows) out[row.email] = [row.role, row.team_role]
  return out
}

test('migrations 002 and 003 keep every existing access', async (t) => {
  const platformatic = await openScratchDb(t)
  const { db, sql } = platformatic

  await run(platformatic, '001.do.sql')
  await db.query(sql`INSERT INTO users (email, role) VALUES
    ('admin@icc.dev', 'admin'),
    ('user@icc.dev', 'user'),
    ('legacy@icc.dev', NULL),
    ('sa@icc.dev', 'super-admin'),
    ('promoted@icc.dev', 'user')`)

  await run(platformatic, '002.do.sql')
  assert.deepEqual(await roles(platformatic), {
    'admin@icc.dev': ['admin', 'admin'],
    'legacy@icc.dev': [null, 'viewer'],
    'promoted@icc.dev': ['user', 'viewer'],
    'sa@icc.dev': ['super-admin', null],
    'user@icc.dev': ['user', 'viewer']
  })

  // Between the two releases: a new admin, a promotion to admin and a
  // promotion to super-admin through the old UI.
  await db.query(sql`INSERT INTO users (email, role) VALUES ('late@icc.dev', 'admin')`)
  await db.query(sql`UPDATE users SET role = 'admin' WHERE email = 'promoted@icc.dev'`)
  await db.query(sql`UPDATE users SET role = 'super-admin' WHERE email = 'user@icc.dev'`)

  await run(platformatic, '003.do.sql')
  assert.deepEqual(await roles(platformatic), {
    'admin@icc.dev': ['user', 'admin'],
    'late@icc.dev': ['user', 'admin'],
    'legacy@icc.dev': ['user', 'viewer'],
    'promoted@icc.dev': ['user', 'admin'],
    'sa@icc.dev': ['super-admin', null],
    'user@icc.dev': ['super-admin', null]
  })

  await assert.rejects(db.query(sql`UPDATE users SET role = 'admin' WHERE email = 'sa@icc.dev'`), /users_role_check/)
  await assert.rejects(db.query(sql`INSERT INTO users (email, role) VALUES ('x@icc.dev', NULL)`), /users_role_check/)
  const [inserted] = await db.query(sql`INSERT INTO users (email) VALUES ('default@icc.dev') RETURNING role`)
  assert.equal(inserted.role, 'user')

  await run(platformatic, '003.undo.sql')
  const undone = await roles(platformatic)
  assert.equal(undone['admin@icc.dev'][0], 'admin')
  assert.equal(undone['legacy@icc.dev'][0], 'user')
  assert.equal(undone['sa@icc.dev'][0], 'super-admin')
})

test('migration 003 starts without any super-admin', async (t) => {
  const platformatic = await openScratchDb(t)
  const { db, sql } = platformatic
  await run(platformatic, '001.do.sql')
  await db.query(sql`INSERT INTO users (email, role) VALUES ('admin@icc.dev', 'admin')`)
  await run(platformatic, '002.do.sql')
  await run(platformatic, '003.do.sql')
  assert.deepEqual(await roles(platformatic), { 'admin@icc.dev': ['user', 'admin'] })
})

test('migration 004 normalizes emails and refuses duplicates', async (t) => {
  const platformatic = await openScratchDb(t)
  const { db, sql } = platformatic
  await run(platformatic, '001.do.sql')
  await run(platformatic, '002.do.sql')
  await run(platformatic, '003.do.sql')
  await db.query(sql`INSERT INTO users (email) VALUES (' Mixed@ICC.dev '), ('dup@icc.dev'), ('DUP@icc.dev ')`)

  const groups = await audit(`postgres://postgres:postgres@127.0.0.1:5433/${DB_NAME}`)
  assert.deepEqual(groups.map((g) => [g.normalized, g.accounts.length]), [['dup@icc.dev', 2]])

  await assert.rejects(run(platformatic, '004.do.sql'), /Duplicate user emails after normalization: dup@icc.dev/)

  await db.query(sql`DELETE FROM users WHERE email = 'DUP@icc.dev '`)
  await run(platformatic, '004.do.sql')
  const rows = await db.query(sql`SELECT email FROM users ORDER BY email`)
  assert.deepEqual(rows.map((r) => r.email), ['dup@icc.dev', 'mixed@icc.dev'])
  await assert.rejects(db.query(sql`INSERT INTO users (email) VALUES ('Mixed@icc.dev')`), /users_email_normalized_unique/)
})

test('migration 005 binds one subject per account, and undoes', async (t) => {
  const platformatic = await openScratchDb(t)
  const { db, sql } = platformatic
  for (const file of ['001.do.sql', '002.do.sql', '003.do.sql', '004.do.sql', '005.do.sql']) {
    await run(platformatic, file)
  }
  const [a] = await db.query(sql`INSERT INTO users (email) VALUES ('a@icc.dev') RETURNING id`)
  const [b] = await db.query(sql`INSERT INTO users (email) VALUES ('b@icc.dev') RETURNING id`)
  const bind = (userId, issuer, subject) => db.query(sql`
    INSERT INTO user_identities (user_id, connection_id, issuer, subject)
    VALUES (${userId}, 'c', ${issuer}, ${subject})
  `)

  await bind(a.id, 'https://idp', 's'.repeat(255))
  await assert.rejects(bind(b.id, 'https://idp', 's'.repeat(255)), /duplicate key/)
  await assert.rejects(bind(a.id, 'https://idp', 'other'), /duplicate key/)
  await assert.rejects(bind(a.id, 'https://other-idp', 'other'), /duplicate key/)
  await bind(b.id, 'https://other-idp', 's'.repeat(255))

  await run(platformatic, '005.undo.sql')
  const [{ exists }] = await db.query(sql`SELECT to_regclass('user_identities') IS NOT NULL AS exists`)
  assert.equal(exists, false)
})
