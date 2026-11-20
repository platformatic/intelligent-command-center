'use strict'

const fp = require('fastify-plugin')
const { request } = require('undici')
const { setTimeout: sleep } = require('node:timers/promises')

const DRAIN = 'durable-objects-drain'
const RESUME = 'durable-objects-resume'
const LIST = 'durable-objects-list'
const LAVORATORE_TYPES = new Set(['@platformatic/lavoratore', 'lavoratore'])

// How long what is known about a deployment is kept: whether it runs Lavoratore, and whether its pods can be resumed
const KNOWN_TTL_MS = 10 * 60 * 1000
const UNKNOWN_TTL_MS = 2 * 60 * 1000
// The commands sent to the pods at once
const CONCURRENCY = 10
// Machinist takes at most this many machines to remove
const MAX_REMOVE = 100
// A drained pod which stays and never confirms that it resumed is given up after this long
const MAX_RECONCILE_MS = 30 * 60 * 1000

/**
 * The scale down of an application with Durable Objects (Lavoratore), see docs/durable-objects.md.
 *
 * A pod which is removed drains its objects while it stops, within its shutdown timeout. When the scaler lowers the
 * count of replicas it can do better: it chooses the pods to remove, asks them to drain while they still run, and then
 * asks the provider to remove those pods and not others.
 *
 * - The pods which hold the fewest objects are chosen, and drained before the count is lowered, for a bounded time:
 *   the count is lowered when they are drained, or when the time runs out, in which case they finish draining while
 *   they stop. The time covers the whole preparation, the choice of the pods included.
 * - The provider is told which machines to remove (machinist, `remove`). It answers whether it could (`removal`): on
 *   Kubernetes it is a preference, on ECS the other tasks are protected. Nothing here depends on which one it is.
 * - A pod which was asked to drain and is not removed must receive objects again: it is resumed. Every pod which was
 *   sent a drain is tracked from before the command leaves, whatever it answered, until it is gone or confirmed that
 *   it resumed: at once when the provider was not told to remove it, and after a while when it was.
 * - A pod is resumed only by the operation which drained it last: a later scale down which drains the same pod takes
 *   it over, and the earlier one leaves it alone. The pods of a version which is being retired are drained by the
 *   control plane, and are never touched here: each pod is judged by the deployment it registered with, since during
 *   an in-place rollout the pods of two versions share a controller.
 * - It is done by the leader only, which takes all the scaling decisions but the one of a scale configuration saved
 *   through another replica, and for a scale down of no more machines than machinist takes to remove. Otherwise the
 *   count is lowered as without Durable Objects.
 * - Everything is optional. An application without Lavoratore, pods which cannot be resumed, i.e. with a watt-extra
 *   which predates the resume, or a machinist which predates `remove`: the count is lowered as it always was. A pod
 *   is never drained unless it can be resumed.
 *
 * @param {import('fastify').FastifyInstance} app
 */
module.exports = fp(async function (app) {
  const controlPlaneUrl = app.env.PLT_CONTROL_PLANE_URL.replace(/\/+$/, '')
  const mainServiceUrl = app.env.PLT_MAIN_SERVICE_URL.replace(/\/+$/, '')
  const sessionSecret = app.env.PLT_ICC_SESSION_SECRET
  const drainTimeout = app.env.PLT_SCALER_DURABLE_OBJECTS_DRAIN_TIMEOUT_MS
  const pollInterval = app.env.PLT_SCALER_DURABLE_OBJECTS_DRAIN_POLL_MS
  const verifyDelay = app.env.PLT_SCALER_DURABLE_OBJECTS_VERIFY_DELAY_MS
  const reconcileInterval = app.env.PLT_SCALER_DURABLE_OBJECTS_RECONCILE_MS

  // By deployment: { value, expiresAt }
  const lavoratore = new Map()
  const resumable = new Map()

  // The pods which were sent a drain and are not known to be gone or resumed, by pod:
  // { operation, applicationId, controller, state, dueAt, since }. The state is `draining` while the operation which
  // drained the pod prepares its scale down, `verify` once the provider was told to remove it, until dueAt, and
  // `resume` when it has to be resumed.
  const tracked = new Map()
  let operations = 0
  let reconcileTimer = null
  let reconciling = null

  function remember (cache, key, value, ttl) {
    cache.set(key, { value, expiresAt: Date.now() + ttl })
    return value
  }

  function recall (cache, key) {
    const entry = cache.get(key)

    if (entry && entry.expiresAt > Date.now()) {
      return entry.value
    }

    cache.delete(key)
    return undefined
  }

  // The promise, or a failure when it does not settle within the time given
  async function within (promise, timeout) {
    let timer

    try {
      return await Promise.race([
        promise,
        new Promise((resolve, reject) => {
          timer = setTimeout(() => reject(new Error(`No answer within ${timeout}ms`)), Math.max(1, timeout))
        })
      ])
    } finally {
      clearTimeout(timer)
    }
  }

  const signalOf = timeout => (timeout === null ? undefined : AbortSignal.timeout(Math.max(1, timeout)))

  // Runs fn over the items, a few at a time
  async function each (items, fn) {
    const queue = [...items]

    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, async () => {
      while (queue.length > 0) {
        await fn(queue.shift())
      }
    }))
  }

  // Sends a command to a pod through the main service, which holds its connection, and returns its answer:
  // { success, result } or { success: false, error }. Throws when the pod cannot be reached, or does not answer
  // within the time given.
  async function sendCommand (podId, command, params = {}, timeout = null) {
    const { statusCode, body } = await request(`${mainServiceUrl}/api/pods/${encodeURIComponent(podId)}/command`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-plt-icc-session-secret': sessionSecret
      },
      body: JSON.stringify({ command, params }),
      signal: signalOf(timeout)
    })

    if (statusCode !== 200) {
      const error = await body.text()
      throw new Error(`Cannot send the ${command} command to the pod ${podId}: ${statusCode} ${error}`)
    }

    const { data } = await body.json()
    return data ?? {}
  }

  // Whether the deployment runs Lavoratore, from the state its pods reported to the control plane. Not known, i.e. no
  // pod reported yet or the control plane does not answer, is no: the count is then lowered as without Durable Objects.
  async function runsLavoratore (deploymentId, timeout = null) {
    const known = recall(lavoratore, deploymentId)

    if (known !== undefined) {
      return known
    }

    try {
      const { statusCode, body } = await request(`${controlPlaneUrl}/deployments/${encodeURIComponent(deploymentId)}/application_state`, {
        query: { fields: 'state' },
        signal: signalOf(timeout)
      })

      if (statusCode !== 200) {
        await body.dump()
        return remember(lavoratore, deploymentId, false, UNKNOWN_TTL_MS)
      }

      const { state } = await body.json()
      const parsed = typeof state === 'string' ? JSON.parse(state) : state
      const found = (parsed?.services ?? []).some(service => LAVORATORE_TYPES.has(service.type))

      return remember(lavoratore, deploymentId, found, found ? KNOWN_TTL_MS : UNKNOWN_TTL_MS)
    } catch (err) {
      app.log.warn({ err, deploymentId }, 'Cannot tell whether the deployment has Durable Objects')
      return remember(lavoratore, deploymentId, false, UNKNOWN_TTL_MS)
    }
  }

  // Whether the pods of the deployment are the scaler's to drain and resume: true unless its version is being
  // retired, i.e. draining or expired, when the control plane drains its pods and waits for them to be drained before
  // it tears the version down. A resume sent here would undo that. null when the control plane does not tell.
  async function versionActive (deploymentId, timeout = null) {
    try {
      const { statusCode, body } = await request(`${controlPlaneUrl}/versionRegistry/`, {
        query: { 'where.deploymentId.eq': deploymentId, fields: 'status' },
        signal: signalOf(timeout)
      })

      if (statusCode !== 200) {
        await body.dump()
        return null
      }

      const versions = await body.json()
      // No version: ICC does not order the versions of the application
      return Array.isArray(versions) ? versions.every(version => version.status === 'active') : null
    } catch (err) {
      app.log.warn({ err, deploymentId }, 'Cannot tell whether the version of the deployment is active')
      return null
    }
  }

  // Resumes a pod, i.e. ends its drain. Returns whether it answered that it resumed.
  async function resumePod (podId, context, timeout = null) {
    try {
      const answer = await sendCommand(podId, RESUME, {}, timeout)

      if (answer.success === true && answer.result?.resumed === true) {
        return true
      }

      app.log.warn({ ...context, podId, answer }, 'The pod did not resume its Durable Objects')
    } catch (err) {
      app.log.warn({ ...context, podId, err }, 'Cannot resume the Durable Objects of the pod')
    }

    return false
  }

  // The machines of the controller. Machinist finds them by the labels of the controller, which can also match the
  // machines of another one: only those it reports as controlled by this one are kept, so that no command is sent to
  // the pods of another controller.
  async function machinesOf (controller, timeout = null) {
    const reading = app.machinist.getController(controller.controllerId, controller.namespace, controller.providerMetadata ?? {})
    const details = timeout === null ? await reading : await within(reading, timeout)
    return (details?.machines ?? []).filter(machine => machine.id && machine.controller?.name === controller.controllerId)
  }

  // The deployment each running pod of the application registered with, by pod. During an in-place rollout the pods
  // of two versions share a controller, so the deployment of the controller does not tell the one of a pod.
  async function podDeployments (applicationId, remaining) {
    const deployments = new Map()
    const limit = 100

    for (let offset = 0; ; offset += limit) {
      const { statusCode, body } = await request(`${controlPlaneUrl}/instances`, {
        query: { 'where.applicationId.eq': applicationId, 'where.status.eq': 'running', limit, offset },
        signal: signalOf(Math.max(1, remaining()))
      })

      if (statusCode !== 200) {
        const error = await body.text()
        throw new Error(`Cannot read the instances of the application ${applicationId}: ${statusCode} ${error}`)
      }

      const instances = await body.json()

      for (const instance of instances) {
        const podId = instance.machineId ?? instance.podId

        if (podId && instance.deploymentId) {
          deployments.set(podId, instance.deploymentId)
        }
      }

      if (instances.length < limit) {
        return deployments
      }
    }
  }

  // Whether the pods of a deployment are drained before they are removed: it runs Lavoratore, its version is not
  // being retired, and its pods are not known to lack the resume
  async function eligible (deploymentId, remaining) {
    if (recall(resumable, deploymentId) === false || remaining() <= 0) {
      return false
    }

    return (await runsLavoratore(deploymentId, remaining())) && remaining() > 0 && (await versionActive(deploymentId, remaining())) === true
  }

  // How many objects the pod holds, active or hibernated with WebSockets open, or null when it cannot tell: it is not
  // connected, or its watt-extra or its Lavoratore predate the list
  async function countObjects (podId, context, timeout) {
    try {
      // The count is all that is needed, not the objects
      const answer = await sendCommand(podId, LIST, { limit: 1 }, timeout)
      const result = answer.result

      if (answer.success !== true || !Array.isArray(result?.applications) || result.applications.length === 0) {
        return null
      }

      return Number.isFinite(result.total) ? result.total : null
    } catch (err) {
      app.log.debug({ ...context, podId, err }, 'Cannot list the Durable Objects of the pod')
      return null
    }
  }

  // The pods to remove for a scale down to `replicas`: the running ones which hold the fewest objects, so that the
  // fewest move, the newest first among those which hold as many. The pods which cannot tell come last. Only the pods
  // which may be drained are chosen, see eligible(): the others are left to the provider.
  //
  // The machines which do not run yet are expected to go first, so fewer running ones are chosen: a pod drained for
  // nothing has to be resumed, while one removed without being drained first drains as it stops, as it always did.
  // Returns { chosen, count }, count being how many running machines the scale down removes.
  async function choosePods (machines, replicas, candidates, context, remaining) {
    const running = machines.filter(machine => String(machine.status ?? '').toLowerCase() === 'running')
    const count = machines.length - replicas - (machines.length - running.length)

    // More machines than machinist takes to remove: left to the provider
    if (count <= 0 || count > MAX_REMOVE) {
      return { chosen: [], count }
    }

    const drainable = running.filter(machine => candidates.has(machine.id))
    const objects = new Map()

    await each(drainable, async machine => {
      objects.set(machine.id, remaining() > 0 ? await countObjects(machine.id, context, remaining()) : null)
    })

    const started = machine => Date.parse(machine.startTime ?? 0) || 0
    const chosen = drainable
      .sort((a, b) => (objects.get(a.id) ?? Infinity) - (objects.get(b.id) ?? Infinity) || started(b) - started(a))
      .slice(0, count)
      .map(machine => machine.id)

    return { chosen, count }
  }

  // Asks the pods to drain, and waits until they are drained, the time runs out, or the scale down is superseded. A
  // drain is started and polled, never awaited: the pod answers at once. Returns the last status of each pod: `failed`
  // for one which never took the command, which is not asked again.
  async function drainPods (podIds, context, remaining, superseded) {
    const statuses = new Map()
    const settled = podId => statuses.get(podId) === 'drained' || statuses.get(podId) === 'failed'

    for (;;) {
      if (await superseded()) {
        break
      }

      await each(podIds.filter(podId => !settled(podId)), async podId => {
        if (remaining() <= 0) {
          return
        }

        try {
          const answer = await sendCommand(podId, DRAIN, { wait: false }, remaining())

          if (answer.success === true) {
            statuses.set(podId, answer.result?.status ?? 'draining')
          } else if (!statuses.has(podId)) {
            statuses.set(podId, 'failed')
          }
        } catch (err) {
          app.log.warn({ ...context, podId, err }, 'Cannot drain the Durable Objects of the pod')

          if (!statuses.has(podId)) {
            statuses.set(podId, 'failed')
          }
        }
      })

      if (podIds.every(settled) || remaining() <= pollInterval) {
        break
      }

      await sleep(pollInterval)
    }

    for (const podId of podIds) {
      if (!statuses.has(podId)) {
        statuses.set(podId, 'failed')
      }
    }

    return statuses
  }

  // Goes through the tracked pods which are due: those which are gone are forgotten, and those which stayed are
  // resumed, until they confirm it. Whatever fails, i.e. machinist or a pod which does not answer, is tried again at
  // the next round.
  async function reconcilePass () {
    const now = Date.now()
    const controllers = new Map()

    for (const [podId, entry] of tracked) {
      if (entry.state !== 'draining' && entry.dueAt <= now) {
        const group = controllers.get(entry.controller.id) ?? { controller: entry.controller, pods: [] }
        group.pods.push([podId, entry])
        controllers.set(entry.controller.id, group)
      }
    }

    for (const { controller, pods } of controllers.values()) {
      const context = { controllerId: controller.controllerId, namespace: controller.namespace }
      // Whether the version of each deployment is active, asked once per round
      const active = new Map()
      let alive

      try {
        alive = new Set((await machinesOf(controller)).map(machine => machine.id))

        for (const [, entry] of pods) {
          if (!active.has(entry.deploymentId)) {
            active.set(entry.deploymentId, await versionActive(entry.deploymentId))
          }
        }
      } catch (err) {
        app.log.warn({ ...context, err }, 'Cannot check the drained pods of the controller')
        continue
      }

      await each(pods, async ([podId, entry]) => {
        // Taken over by a later operation meanwhile: it is not this one's to resume anymore
        if (tracked.get(podId) !== entry) {
          return
        }

        // Removed, or of a version which is being retired, whose pods are the control plane's to drain
        if (!alive.has(podId) || active.get(entry.deploymentId) === false) {
          tracked.delete(podId)
          return
        }

        if (active.get(entry.deploymentId) === null) {
          return
        }

        if (entry.state === 'verify') {
          app.log.info({ ...context, podId }, 'The drained pod was not removed: resuming it')
          entry.state = 'resume'
        }

        if (await resumePod(podId, { ...context, applicationId: entry.applicationId })) {
          if (tracked.get(podId) === entry) {
            tracked.delete(podId)
          }
        } else if (Date.now() - entry.since > MAX_RECONCILE_MS) {
          app.log.error({ ...context, podId }, 'The drained pod never confirmed that it resumed: giving up')
          tracked.delete(podId)
        }
      })
    }
  }

  // One round over the tracked pods at a time. A round asked while one runs joins it, and one more is run after it,
  // only one however many asked, for what became due meanwhile: nobody waits for that one.
  let again = false

  function reconcile () {
    if (reconciling) {
      again = true
      return reconciling
    }

    reconciling = reconcilePass().finally(() => {
      reconciling = null

      if (again) {
        again = false
        reconcile().catch(err => app.log.warn({ err }, 'Cannot check the drained pods'))
      } else if (tracked.size === 0 && reconcileTimer) {
        clearInterval(reconcileTimer)
        reconcileTimer = null
      }
    })

    return reconciling
  }

  function scheduleReconcile () {
    if (!reconcileTimer && tracked.size > 0) {
      reconcileTimer = setInterval(() => {
        reconcile().catch(err => app.log.warn({ err }, 'Cannot check the drained pods'))
      }, reconcileInterval)
      reconcileTimer.unref()
    }
  }

  // Marks the pods of an operation as to resume now, or, for those the provider was told to remove, to check later
  async function release (prepared, steered = new Set()) {
    const now = Date.now()

    for (const [podId, entry] of tracked) {
      if (entry.operation === prepared.operation && entry.state === 'draining') {
        entry.state = steered.has(podId) ? 'verify' : 'resume'
        entry.dueAt = steered.has(podId) ? now + verifyDelay : now
      }
    }

    scheduleReconcile()
    await reconcile()
  }

  // Before the count of a controller is lowered to `replicas`: chooses the pods to remove and drains them. superseded
  // tells that a newer decision came for the controller: the preparation then stops. Returns
  // { operation, remove, statuses }, with the machines to name to the provider, or null when there is nothing to
  // prepare. What is returned must be given to settleDurableObjectsScaleDown() or abortDurableObjectsScaleDown().
  app.decorate('prepareDurableObjectsScaleDown', async (applicationId, controller, replicas, superseded = () => false) => {
    if (!(drainTimeout > 0) || !sessionSecret) {
      return null
    }

    // The pods which were drained are kept in the memory of one process: the leader, which takes the scaling
    // decisions. A scale configuration saved through another replica lowers the count as without Durable Objects.
    if (app.hasDecorator('isScalerLeader') && !app.isScalerLeader()) {
      return null
    }

    // One deadline for the whole preparation, the reads it starts with included
    const deadline = Date.now() + drainTimeout
    const remaining = () => deadline - Date.now()
    const context = { applicationId, controllerId: controller.controllerId, namespace: controller.namespace }

    // The deployments the pods of the application registered with: most applications have none which runs Lavoratore,
    // which is told by a request for the pods and one for each deployment, kept
    const deployments = await podDeployments(applicationId, remaining)
    const allowed = new Map()

    for (const deploymentId of new Set(deployments.values())) {
      allowed.set(deploymentId, await eligible(deploymentId, remaining))
    }

    if (![...allowed.values()].some(Boolean) || remaining() <= 0) {
      return null
    }

    // The pods which may be drained: of this controller, and of a deployment whose pods are
    const machines = await machinesOf(controller, remaining())
    const candidates = new Set(machines.filter(machine => allowed.get(deployments.get(machine.id)) === true).map(machine => machine.id))

    const { chosen } = await choosePods(machines, replicas, candidates, context, remaining)

    if (chosen.length === 0 || remaining() <= 0 || await superseded()) {
      return null
    }

    // A pod is drained only if it can be resumed, should it stay. Resuming one which does not drain changes nothing,
    // and tells that the pods of its deployment can: it is asked once per deployment, to a pod which no operation
    // drained. The pods of a deployment which cannot are left to the provider.
    const unable = new Set()

    for (const deploymentId of new Set(chosen.map(podId => deployments.get(podId)))) {
      if (recall(resumable, deploymentId) === true) {
        continue
      }

      const probe = chosen.find(podId => deployments.get(podId) === deploymentId && !tracked.has(podId))

      if (probe && !(remaining() > 0 && await resumePod(probe, context, remaining()))) {
        app.log.info({ ...context, deploymentId }, 'The pods cannot be resumed: the count is lowered without draining their Durable Objects first')
        remember(resumable, deploymentId, false, UNKNOWN_TTL_MS)
        unable.add(deploymentId)
      } else {
        remember(resumable, deploymentId, true, KNOWN_TTL_MS)
      }
    }

    const draining = chosen.filter(podId => !unable.has(deployments.get(podId)))

    if (draining.length === 0 || remaining() <= 0 || await superseded()) {
      return null
    }

    // The pods are tracked before the drain leaves: from here each one is resumed unless it is removed, whatever it
    // answers. A pod an earlier operation drained is taken over, and that one leaves it alone.
    const prepared = { operation: ++operations, remove: [], statuses: {} }

    for (const podId of draining) {
      tracked.set(podId, { operation: prepared.operation, applicationId, controller, deploymentId: deployments.get(podId), state: 'draining', dueAt: Infinity, since: Date.now() })
    }

    const statuses = await drainPods(draining, context, remaining, superseded)

    prepared.statuses = Object.fromEntries(statuses)
    prepared.remove = draining.filter(podId => statuses.get(podId) !== 'failed')

    // Those which did not take the drain are not named to the provider: they can have started it all the same
    for (const podId of draining) {
      const entry = tracked.get(podId)

      if (statuses.get(podId) === 'failed' && entry?.operation === prepared.operation) {
        entry.state = 'resume'
        entry.dueAt = Date.now()
      }
    }

    scheduleReconcile()

    app.log.info({ ...context, replicas, remove: prepared.remove, statuses: prepared.statuses }, 'Drained the Durable Objects of the pods to remove')
    return prepared
  })

  // The count was not lowered, i.e. the provider refused or a newer decision came: the pods which were drained stay,
  // and receive objects again
  app.decorate('abortDurableObjectsScaleDown', async (prepared) => {
    await release(prepared)
  })

  // After the count was lowered, with what the provider answered about the machines to remove (`removal`, missing
  // from a machinist which predates it). The pods the provider was not told to remove are resumed at once: it removes
  // others, or some of them, which then stop as any pod does. Those it was told to remove are looked for after a
  // while, and resumed if they are still there, since on Kubernetes the choice is a preference.
  app.decorate('settleDurableObjectsScaleDown', async (prepared, removal) => {
    const steered = removal?.steered === true ? new Set((removal.machines ?? []).filter(podId => prepared.remove.includes(podId))) : new Set()

    if (steered.size < prepared.remove.length) {
      app.log.info({ pods: prepared.remove.filter(podId => !steered.has(podId)), reason: removal?.reason ?? 'unsupported' }, 'The provider was not told to remove the drained pods: resuming them')
    }

    await release(prepared, steered)
  })

  // For the tests: the pods which are tracked, and one round over them
  app.decorate('durableObjectsScaleDowns', { tracked, reconcile })

  app.addHook('onClose', async () => {
    clearInterval(reconcileTimer)
    reconcileTimer = null
    tracked.clear()
  })
}, {
  name: 'durable-objects',
  dependencies: ['env', 'machinist']
})
