#!/usr/bin/env node
'use strict'

// Preflight for migration 004. Lists accounts whose emails collide after trim
// and case folding. Resolve every group (remove or rename the extra
// accounts) before deploying 004: the migration refuses to run otherwise and
// user-manager does not start.
//
// Usage: PLT_USER_MANAGER_DATABASE_URL=postgres://... node scripts/audit-duplicate-emails.js

const { join } = require('node:path')
const platformaticDb = require('@platformatic/db')

async function audit (connectionString) {
  const capability = await platformaticDb.create(join(__dirname, '..'), {
    server: { logger: { level: 'error' } },
    db: { connectionString, openapi: false, graphql: false },
    watch: false
  })
  await capability.init()
  const { db, sql } = capability.getApplication().platformatic
  try {
    return await db.query(sql`
      SELECT lower(trim(email)) AS normalized,
        json_agg(json_build_object(
          'id', id, 'email', email, 'role', role, 'joined', joined, 'createdAt', created_at
        ) ORDER BY created_at) AS accounts
      FROM users
      WHERE email IS NOT NULL
      GROUP BY lower(trim(email))
      HAVING count(*) > 1
      ORDER BY 1
    `)
  } finally {
    await capability.stop()
  }
}

async function main () {
  const connectionString = process.env.PLT_USER_MANAGER_DATABASE_URL
  if (!connectionString) {
    console.error('PLT_USER_MANAGER_DATABASE_URL is not set')
    process.exit(2)
  }
  const groups = await audit(connectionString)
  if (groups.length === 0) {
    console.log('No duplicate emails. Migration 004 can be applied.')
    return
  }
  console.log(`${groups.length} email(s) collide after normalization:`)
  for (const group of groups) {
    console.log(`\n${group.normalized}`)
    for (const account of group.accounts) {
      console.log(`  ${account.id}  ${JSON.stringify(account.email)}  role=${account.role}  joined=${account.joined}  created=${account.createdAt}`)
    }
  }
  console.log('\nKeep one account per email and remove the others before upgrading.')
  process.exitCode = 1
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err)
    process.exit(2)
  })
}

module.exports = { audit }
