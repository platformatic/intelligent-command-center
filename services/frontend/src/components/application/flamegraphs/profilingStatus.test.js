import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import {
  deriveProfilingStatus,
  groupProfilingStatesByPod,
  isProfilingEnabled,
  PROFILING_STATUS
} from './profilingStatus.js'

// Run explicitly (the test:server borp script ignores src/**):
//   npx borp 'src/components/application/flamegraphs/*.test.js'

describe('deriveProfilingStatus', () => {
  test('no report and no desired state is unknown', () => {
    assert.equal(deriveProfilingStatus([], null), PROFILING_STATUS.UNKNOWN)
    assert.equal(deriveProfilingStatus(null, null), PROFILING_STATUS.UNKNOWN)
  })

  test('no report with a desired state is pending', () => {
    const desired = { podId: 'pod-1', enabled: true }
    assert.equal(deriveProfilingStatus([], desired), PROFILING_STATUS.PENDING)
  })

  test('an unsupported worker marks the pod as unsupported', () => {
    const states = [
      { enabled: true, unsupported: true },
      { enabled: true, isCapturing: true }
    ]
    assert.equal(deriveProfilingStatus(states, null), PROFILING_STATUS.UNSUPPORTED)
  })

  test('a desired state differing from the report is pending', () => {
    const states = [{ enabled: true, isCapturing: true, isProfilerRunning: true }]
    const desired = { podId: 'pod-1', enabled: false }
    assert.equal(deriveProfilingStatus(states, desired), PROFILING_STATUS.PENDING)
  })

  test('a desired state matching the report is not pending', () => {
    const states = [{ enabled: true, isCapturing: true, isProfilerRunning: true }]
    const desired = { podId: 'pod-1', enabled: true }
    assert.equal(deriveProfilingStatus(states, desired), PROFILING_STATUS.ACTIVE)
  })

  test('enabled with a running profiler is active', () => {
    const states = [
      { enabled: true, isCapturing: true, isProfilerRunning: false },
      { enabled: true, isCapturing: true, isProfilerRunning: true }
    ]
    assert.equal(deriveProfilingStatus(states, null), PROFILING_STATUS.ACTIVE)
  })

  test('enabled with all profilers paused is idle, not an error', () => {
    const states = [
      { enabled: true, isCapturing: true, isProfilerRunning: false, isPaused: true }
    ]
    assert.equal(deriveProfilingStatus(states, null), PROFILING_STATUS.IDLE)
  })

  test('a report with profiling disabled is off', () => {
    const states = [{ enabled: false, isCapturing: false }]
    assert.equal(deriveProfilingStatus(states, null), PROFILING_STATUS.OFF)
  })

  test('the actual profiler state wins over the pod intent', () => {
    // A start which failed on every worker: intent says enabled, nothing
    // captures. With a desired state it is pending, afterwards it is off.
    const failedStart = [
      { enabled: true, isCapturing: false },
      { enabled: true, isCapturing: false }
    ]
    assert.equal(
      deriveProfilingStatus(failedStart, { enabled: true }),
      PROFILING_STATUS.PENDING
    )
    assert.equal(deriveProfilingStatus(failedStart, null), PROFILING_STATUS.OFF)

    // A stop which failed: intent says disabled, the profiler still captures
    const failedStop = [
      { enabled: false, isCapturing: true, isProfilerRunning: true }
    ]
    assert.equal(
      deriveProfilingStatus(failedStop, { enabled: false }),
      PROFILING_STATUS.PENDING
    )
    assert.equal(deriveProfilingStatus(failedStop, null), PROFILING_STATUS.ACTIVE)
  })

  test('a partial activation stays pending, not fully active', () => {
    const states = [
      { enabled: true, isCapturing: true, isProfilerRunning: true },
      { enabled: true, isCapturing: false }
    ]
    // Whole-pod activation reconciles only when every worker captures
    assert.equal(
      deriveProfilingStatus(states, { enabled: true }),
      PROFILING_STATUS.PENDING
    )
    // A partial deactivation stays pending while anything still captures
    assert.equal(
      deriveProfilingStatus(states, { enabled: false }),
      PROFILING_STATUS.PENDING
    )
    // Without a desired state the partial reality is shown as partial,
    // never as fully active
    assert.equal(deriveProfilingStatus(states, null), PROFILING_STATUS.PARTIAL)
  })

  test('an unresponsive worker state keeps the pod from looking complete', () => {
    // Worker A captures, worker B could not be queried
    const states = [
      { workerId: 'a:0', enabled: true, isCapturing: true, isProfilerRunning: true },
      { workerId: 'a:0', enabled: true, isCapturing: true, isProfilerRunning: true },
      { workerId: 'b:0', enabled: true, unresponsive: true },
      { workerId: 'b:0', enabled: true, unresponsive: true }
    ]
    // The reconciliation cannot be confirmed while a state is unresponsive
    assert.equal(
      deriveProfilingStatus(states, { enabled: true }),
      PROFILING_STATUS.PENDING
    )
    assert.equal(
      deriveProfilingStatus(states, { enabled: false }),
      PROFILING_STATUS.PENDING
    )
    // In steady state the pod is partial, not fully active
    assert.equal(deriveProfilingStatus(states, null), PROFILING_STATUS.PARTIAL)
  })

  test('nothing capturing with an unresponsive state is unknown, not off', () => {
    const states = [
      { workerId: 'a:0', enabled: false, isCapturing: false },
      { workerId: 'b:0', enabled: false, unresponsive: true }
    ]
    assert.equal(deriveProfilingStatus(states, null), PROFILING_STATUS.UNKNOWN)
  })

  test('only unresponsive states is unknown, pending with a desired state', () => {
    const states = [
      { workerId: 'a:0', enabled: true, unresponsive: true }
    ]
    assert.equal(deriveProfilingStatus(states, null), PROFILING_STATUS.UNKNOWN)
    assert.equal(
      deriveProfilingStatus(states, { enabled: true }),
      PROFILING_STATUS.PENDING
    )
  })

  test('a full activation reconciles to active', () => {
    const states = [
      { enabled: true, isCapturing: true, isProfilerRunning: true },
      { enabled: true, isCapturing: true, isProfilerRunning: false }
    ]
    assert.equal(
      deriveProfilingStatus(states, { enabled: true }),
      PROFILING_STATUS.ACTIVE
    )
  })

  test('a full deactivation reconciles to off', () => {
    const states = [
      { enabled: false, isCapturing: false },
      { enabled: false, isCapturing: false }
    ]
    assert.equal(
      deriveProfilingStatus(states, { enabled: false }),
      PROFILING_STATUS.OFF
    )
  })
})

describe('isProfilingEnabled', () => {
  test('the desired state wins over the report', () => {
    const states = [{ enabled: true, isCapturing: true }]
    assert.equal(isProfilingEnabled(states, { enabled: false }), false)
    assert.equal(isProfilingEnabled(states, { enabled: true }), true)
  })

  test('falls back to the actual reported state', () => {
    assert.equal(isProfilingEnabled([{ enabled: true, isCapturing: true }], null), true)
    assert.equal(isProfilingEnabled([{ enabled: false, isCapturing: false }], null), false)
    // The actual profiler state wins over the intent
    assert.equal(isProfilingEnabled([{ enabled: true, isCapturing: false }], null), false)
    assert.equal(isProfilingEnabled([{ enabled: false, isCapturing: true }], null), true)
    // Reports without isCapturing fall back to the intent
    assert.equal(isProfilingEnabled([{ enabled: true }], null), true)
    assert.equal(isProfilingEnabled([], null), false)
  })
})

describe('groupProfilingStatesByPod', () => {
  test('groups states and desired by pod id', () => {
    const grouped = groupProfilingStatesByPod({
      states: [
        { podId: 'pod-1', type: 'cpu', enabled: true },
        { podId: 'pod-1', type: 'heap', enabled: true },
        { podId: 'pod-2', type: 'cpu', enabled: false }
      ],
      desired: [
        { podId: 'pod-2', enabled: true }
      ]
    })

    assert.equal(grouped['pod-1'].states.length, 2)
    assert.equal(grouped['pod-1'].desired, null)
    assert.equal(grouped['pod-2'].states.length, 1)
    assert.equal(grouped['pod-2'].desired.enabled, true)
  })

  test('tolerates an empty or missing payload', () => {
    assert.deepEqual(groupProfilingStatesByPod(null), {})
    assert.deepEqual(groupProfilingStatesByPod({}), {})
  })
})

describe('overload detection', () => {
  test('pauseReason wins when present (newer runtimes)', () => {
    const states = [
      { enabled: true, isCapturing: true, isProfilerRunning: false, isPaused: true, pauseReason: 'overload' }
    ]
    assert.equal(deriveProfilingStatus(states, null), PROFILING_STATUS.OVERLOADED)

    const idle = [
      { enabled: true, isCapturing: true, isProfilerRunning: false, isPaused: true, pauseReason: 'threshold', lastELU: 0.99, eluThreshold: 0.4 }
    ]
    assert.equal(deriveProfilingStatus(idle, null), PROFILING_STATUS.IDLE)
  })

  test('a paused worker with ELU strictly above the threshold is overloaded', () => {
    const states = [
      { enabled: true, isCapturing: true, isProfilerRunning: false, isPaused: true, hasProfile: true, eluThreshold: 0.4, lastELU: 0.99 }
    ]
    assert.equal(deriveProfilingStatus(states, null), PROFILING_STATUS.OVERLOADED)
    const justAbove = [
      { enabled: true, isCapturing: true, isProfilerRunning: false, isPaused: true, hasProfile: true, eluThreshold: 0.4, lastELU: 0.41 }
    ]
    assert.equal(deriveProfilingStatus(justAbove, null), PROFILING_STATUS.OVERLOADED)
  })

  test('a paused worker with ELU at or below the threshold is idle', () => {
    // The gate starts demand profiling only when the ELU exceeds the
    // threshold: exactly at it, a paused profiler is idle, not overloaded
    const atThreshold = [
      { enabled: true, isCapturing: true, isProfilerRunning: false, isPaused: true, hasProfile: true, eluThreshold: 0.4, lastELU: 0.4 }
    ]
    assert.equal(deriveProfilingStatus(atThreshold, null), PROFILING_STATUS.IDLE)
    const below = [
      { enabled: true, isCapturing: true, isProfilerRunning: false, isPaused: true, hasProfile: true, eluThreshold: 0.4, lastELU: 0.05 }
    ]
    assert.equal(deriveProfilingStatus(below, null), PROFILING_STATUS.IDLE)
  })

  test('a paused worker without a profile is idle whatever the ELU', () => {
    // Paused at start, with the ELU of a pod which just started
    const states = [
      { enabled: true, isCapturing: true, isProfilerRunning: false, isPaused: true, hasProfile: false, eluThreshold: 0.4, lastELU: 0.99 }
    ]
    assert.equal(deriveProfilingStatus(states, null), PROFILING_STATUS.IDLE)
  })

  test('entries without ELU data default to idle (older watt-extra)', () => {
    const states = [
      { enabled: true, isCapturing: true, isProfilerRunning: false, isPaused: true, eluThreshold: 0.4 }
    ]
    assert.equal(deriveProfilingStatus(states, null), PROFILING_STATUS.IDLE)
  })

  test('a running profiler on any worker still wins over overload', () => {
    const states = [
      { enabled: true, isCapturing: true, isProfilerRunning: true },
      { enabled: true, isCapturing: true, isProfilerRunning: false, isPaused: true, hasProfile: true, eluThreshold: 0.4, lastELU: 1 }
    ]
    assert.equal(deriveProfilingStatus(states, null), PROFILING_STATUS.ACTIVE)
  })
})
