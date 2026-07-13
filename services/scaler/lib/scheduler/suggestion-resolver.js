'use strict'

const { scopeMatchesDay } = require('../pattern-predictor/suggestions')

// Resolve, for a single slot on a single day, which accepted suggestion's floor applies — by the
// FIRING-DAY-SET INCLUSION partial order (not effect count). A suggestion is a combination of effect
// scopes (its `scopeKeys`); it FIRES on a day when every scope matches. Among the combinations firing
// that day, the MOST SPECIFIC wins — the one whose firing-set is a strict subset of the others (even
// if its value is lower). Two that only intersect (neither a subset) are SIBLINGS → the max wins.
//
// Specificity is computed via scope IMPLICATION: firing(A) ⊆ firing(B) iff every scope of B is
// implied by some scope of A. The only non-trivial cross-kind implication is `biweekly_dow ⟹ dow`
// (a biweekly Friday is a Friday); dom/eom/p14 are independent (implication = equality). So
// `{biweekly-Fri,3rd} ⊊ {Fri,3rd}` and the biweekly one wins, though both have two effects.
//
// NOTE: biweekly_dow / p14 carry a PHASE measured from an anchor. Here we use a fixed anchor, which
// is correct for dow/dom/eom (anchor-independent) but pins biweekly/p14 phase to this reference —
// aligning it with the predictor's anchor is a follow-up.

const ANCHOR = 0 // fixed reference for phase-based scopes; calendar scopes ignore it

function parseScopeKey (key) {
  const i = key.indexOf('|')
  return i === -1 ? { kind: key, value: null } : { kind: key.slice(0, i), value: Number(key.slice(i + 1)) }
}

// scope s implies scope t: firing(s) ⊆ firing(t). Equal, or a biweekly weekday implies its weekday.
function scopeImplies (s, t) {
  if (s.kind === t.kind && s.value === t.value) return true
  return s.kind === 'biweekly_dow' && t.kind === 'dow' && (s.value >> 1) === t.value
}

// A ⟹ B (firing(A) ⊆ firing(B)): every scope of B implied by some scope of A. Baseline (no scopes)
// is implied by everything and implies only itself → it's the least specific (largest firing set).
function combImplies (a, b) {
  return b.scopes.every((t) => a.scopes.some((s) => scopeImplies(s, t)))
}

function fires (comb, dayMs) {
  return comb.scopes.every((s) => scopeMatchesDay(s.kind, s.value, dayMs, ANCHOR))
}

// Normalise raw rows { id, scopeKeys, value, until? } → parsed scopes once, for repeated per-day
// resolves. `until` (ms or null) is carried through so the caller can drop expired rows per instant.
function prepare (suggestions) {
  return suggestions.map((s) => ({
    id: s.id,
    value: s.value,
    until: s.until == null ? null : +new Date(s.until),
    scopes: (s.scopeKeys || []).map(parseScopeKey)
  }))
}

// Resolve the winning floor for `dayMs` among prepared suggestions. Returns { value, suggestionId }
// or null when nothing fires.
function resolveDay (prepared, dayMs) {
  const firing = prepared.filter((c) => fires(c, dayMs))
  if (firing.length === 0) return null

  // Winners = most specific: not strictly dominated by a firing combo with a smaller firing-set.
  const winners = firing.filter((a) =>
    !firing.some((b) => b !== a && combImplies(b, a) && !combImplies(a, b)))

  // Incomparable siblings → max value.
  let best = winners[0]
  for (const w of winners) if (w.value > best.value) best = w
  return { value: best.value, suggestionId: best.id }
}

module.exports = { prepare, resolveDay, parseScopeKey, scopeImplies, combImplies }
