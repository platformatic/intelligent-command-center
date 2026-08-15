'use strict'

// Actuation modes split *deciding* the version lifecycle from *actuating* the
// cluster. Each mode is a preset over two independent actuator slots, and each
// slot is one of `apply | plan | noop`:
//
//   - workload slot: creating/scaling the Deployment + Service.
//   - routing slot:  the gateway route (HTTPRoute for k8s, ALB rules for ECS).
//
// | mode    | workload | routing | meaning                                        |
// | observe | noop     | apply   | you deploy workloads; ICC manages routing      |
// | manage  | apply    | apply   | ICC owns the full deploy lifecycle             |
// | advise  | plan     | plan    | ICC mutates nothing; it returns structured plans |
//
// `apply` calls machinist; `plan` collects a manifest and, where useful, an
// optional command hint without mutating; `noop` does nothing. ECS advice is
// deliberately manifest-only so AWS reconciliation remains inside machinist.
// The lifecycle layer reads only the resolved slot value (apply/plan/noop) and
// never branches on the provider; Machinist encapsulates provider-specific
// reconciliation.
const PRESETS = {
  observe: { workload: 'noop', routing: 'apply' },
  manage: { workload: 'apply', routing: 'apply' },
  advise: { workload: 'plan', routing: 'plan' }
}

// Resolve a mode name to its actuator-slot preset. Unknown/empty modes fall
// back to observe, today's default.
function resolveActuation (mode) {
  return PRESETS[mode] || PRESETS.observe
}

// A single plan entry. `manifest` is the structured intent ICC would apply;
// `command` is an optional convenience hint (currently used by Kubernetes).
function planStep (kind, action, { manifest = null, command = null, description = null } = {}) {
  return { kind, action, manifest, command, description }
}

module.exports = { PRESETS, resolveActuation, planStep }
