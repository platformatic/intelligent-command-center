'use strict'

const { createHash } = require('node:crypto')

// Every time-window row is uniquely keyed by (application_id, slot_start) — the tables already
// enforce it. So we DERIVE the primary key from that natural key instead of randomising it:
//
//     id = uuidv5(NAMESPACE, '<table>|<application_id>|<slotStartMs>')
//
// Any slot's id then becomes computable from (table, app, slotStart) anywhere in the system, with no
// lookup, so a run can upsert its rows without reading them first.
//
// `table` namespaces the hash so a slot row and a stats row for the SAME instant never collide.
//
// FROZEN: changing NAMESPACE or any name format orphans every id already stored.

const NAMESPACE = 'c1b0a3d4-7e2f-4a91-8b5c-6d0e9f2a3b71'
const NS_BYTES = Buffer.from(NAMESPACE.replace(/-/g, ''), 'hex')

// RFC 4122 v5: SHA-1 over (namespace || name), with the version/variant bits stamped in.
function uuidv5 (name) {
  const h = createHash('sha1').update(NS_BYTES).update(name, 'utf8').digest()
  h[6] = (h[6] & 0x0f) | 0x50 // version 5
  h[8] = (h[8] & 0x3f) | 0x80 // RFC 4122 variant
  const x = h.subarray(0, 16).toString('hex')
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20, 32)}`
}

// slot  → time_slot_stats           stats → time_window_stats
// mslot → time_slot_metric_stats    mstats → time_window_metric_stats
const SLOT_TABLES = new Set(['slot', 'stats', 'mslot', 'mstats'])

function getSlotId (table, applicationId, slotStart) {
  if (!SLOT_TABLES.has(table)) throw new Error(`unknown slot table: ${table}`)
  const ms = slotStart instanceof Date ? slotStart.getTime() : Number(slotStart)
  return uuidv5(`${table}|${applicationId}|${ms}`)
}

module.exports = { getSlotId, NAMESPACE }
