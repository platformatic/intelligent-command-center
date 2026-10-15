export const PROFILING_STATUS = {
  ACTIVE: 'active',
  IDLE: 'idle',
  OVERLOADED: 'overloaded',
  PARTIAL: 'partial',
  OFF: 'off',
  PENDING: 'pending',
  UNKNOWN: 'unknown',
  UNSUPPORTED: 'unsupported'
}

export const PROFILING_STATUS_LABELS = {
  [PROFILING_STATUS.ACTIVE]: 'Profiling',
  [PROFILING_STATUS.IDLE]: 'Idle (low ELU)',
  [PROFILING_STATUS.OVERLOADED]: 'Overloaded',
  [PROFILING_STATUS.PARTIAL]: 'Partial',
  [PROFILING_STATUS.OFF]: 'Off',
  [PROFILING_STATUS.PENDING]: 'Pending',
  [PROFILING_STATUS.UNKNOWN]: 'Unknown',
  [PROFILING_STATUS.UNSUPPORTED]: 'Not supported'
}

// Whether a paused entry was paused by the overload cutoff rather than by
// low load. Exact when the report carries pauseReason (newer runtimes);
// otherwise inferred from the last observed worker ELU, which watt-extra
// samples from the same health metrics that drive the gate: a paused
// profiler with the ELU strictly above the profiling threshold can only be
// on the overload side of the band (the gate starts demand profiling only
// when the ELU exceeds the threshold, so exactly at it is still idle).
// Entries without either signal (older watt-extra versions) default to the
// idle interpretation.
// The runtime pauses for overload only a profiler which was running, and
// keeps its final profile for the whole pause: without a profile the
// profiler was paused at start (below the threshold), whatever the last ELU
// sample says. This covers the startup ELU of a pod which just started.
function isOverloadPaused (state) {
  if (!state.isPaused) {
    return false
  }
  if (state.pauseReason != null) {
    return state.pauseReason === 'overload'
  }
  if (!state.hasProfile) {
    return false
  }
  if (typeof state.lastELU === 'number' && typeof state.eluThreshold === 'number') {
    return state.lastELU > state.eluThreshold
  }
  return false
}

// A worker's actual profiler state: isCapturing reflects whether a profiling
// session is really active on the worker (it stays true while the profiler
// is merely paused by the ELU gate). The `enabled` flag is only the pod-side
// intent, which can diverge from reality when a start or stop failed on a
// worker; reports without isCapturing fall back to it.
function isStateCapturing (state) {
  if (typeof state.isCapturing === 'boolean') {
    return state.isCapturing
  }
  return state.enabled === true
}

// Derives the profiling status of one pod from the worker state entries it
// reported and from the ICC-side desired state set by the toggle.
//
// - `pending`: the desired state differs from what the pod actually runs
//   (a toggle is in flight, or it failed on some worker), or a toggle was
//   requested and the pod has not reported, or a worker state is
//   unresponsive so the reconciliation cannot be confirmed.
// - `partial`: no toggle in flight, some workers capture and some do not
//   (or their state is unresponsive). Never presented as fully active.
// - `idle`: profiling is enabled but the profiler is paused because the
//   worker ELU is below the profiling threshold — the normal state at rest,
//   never presented as an error.
// - `overloaded`: the profiler is paused because the worker ELU crossed the
//   overload cutoff, where profiling would add overhead to a saturated
//   worker. A preserved profile of what saturated it remains collectible.
// - `unknown`: the pod never reported (an older watt-extra, or the report
//   expired), or nothing captures and some worker state is unresponsive.
export function deriveProfilingStatus (states, desired = null) {
  if (!states || states.length === 0) {
    if (desired) {
      return PROFILING_STATUS.PENDING
    }
    return PROFILING_STATUS.UNKNOWN
  }

  if (states.some((state) => state.unsupported)) {
    return PROFILING_STATUS.UNSUPPORTED
  }

  // Reconcile against the real profiler state, not the pod-side intent:
  // a failed start must not show as enabled, a failed stop as disabled.
  // Activation is whole-pod, so it reconciles only when every reported
  // worker/type captures; deactivation only when none does. A worker whose
  // state is unresponsive can confirm neither.
  const anyUnresponsive = states.some((state) => state.unresponsive)
  const responsive = states.filter((state) => !state.unresponsive)
  const anyCapturing = responsive.some(isStateCapturing)
  const allCapturing = responsive.length > 0 && responsive.every(isStateCapturing)

  if (desired) {
    if (anyUnresponsive) {
      return PROFILING_STATUS.PENDING
    }
    if (desired.enabled ? !allCapturing : anyCapturing) {
      return PROFILING_STATUS.PENDING
    }
  }

  if (!anyCapturing) {
    return anyUnresponsive ? PROFILING_STATUS.UNKNOWN : PROFILING_STATUS.OFF
  }

  if (anyUnresponsive || !allCapturing) {
    return PROFILING_STATUS.PARTIAL
  }

  if (responsive.some((state) => state.isProfilerRunning)) {
    return PROFILING_STATUS.ACTIVE
  }

  if (responsive.some(isOverloadPaused)) {
    return PROFILING_STATUS.OVERLOADED
  }

  return PROFILING_STATUS.IDLE
}

// The toggle reflects the most recent intent: the desired state when a toggle
// is in flight, the actual reported state otherwise.
export function isProfilingEnabled (states, desired = null) {
  if (desired) {
    return desired.enabled
  }
  if (!states || states.length === 0) {
    return false
  }
  return states.some(isStateCapturing)
}

// Groups the flattened `{ states, desired }` payload of the profiling states
// API by pod id.
export function groupProfilingStatesByPod (profilingStates) {
  const byPod = {}
  for (const state of profilingStates?.states ?? []) {
    if (!state.podId) {
      continue
    }
    byPod[state.podId] ??= { states: [], desired: null }
    byPod[state.podId].states.push(state)
  }
  for (const desired of profilingStates?.desired ?? []) {
    if (!desired.podId) {
      continue
    }
    byPod[desired.podId] ??= { states: [], desired: null }
    byPod[desired.podId].desired = desired
  }
  return byPod
}
