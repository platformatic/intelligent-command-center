'use strict'

// Emails are compared after trim and case folding. Migration 004 enforces
// it with a unique index on lower(trim(email)).
function normalizeEmail (email) {
  if (typeof email !== 'string') return email
  return email.trim().toLowerCase()
}

module.exports = { normalizeEmail }
