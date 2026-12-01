'use strict'

const fp = require('fastify-plugin')
const { request } = require('undici')
const errors = require('./errors')

const PROMOTE = 'durable-objects-promote'
const DRAIN = 'durable-objects-drain'
const LIST = 'durable-objects-list'
const INDEX = 'durable-objects-index'
const MEMBERS = 'durable-objects-members'
const CLASSES = 'durable-objects-classes'
// The pods asked, one after the other, before a page gives up
const MAX_PODS_ASKED = 3
const DEFAULT_PAGE = 20
// The ID of an object: 64 hexadecimal characters
const OBJECT_ID = /^[0-9a-f]{64}$/
const LAVORATORE_TYPES = new Set(['@platformatic/lavoratore', 'lavoratore'])

/**
 * Durable Objects (Lavoratore) under skew protection. The versions of an
 * application running Lavoratore share one cluster of Durable Objects, and ICC
 * orders their deployments through its approvals:
 *
 * - a pod of a version which is not active starts staged, told so by the
 *   registration response (`context.version.staged`), and receives no objects;
 * - a version becoming active gets the next approval generation of the
 *   application (version-registry), and every pod of it receives the
 *   `durable-objects-promote` command with that generation, until it
 *   acknowledges it: at once, when the pod registers or reconnects, and from the
 *   leader on every check interval, so a lost message or a replacement pod is
 *   caught up;
 * - a version demoted to draining is asked to drain its objects at once, and
 *   again by the draining checker until every pod answers "drained": the expire
 *   policy of the version decides when nobody needs it anymore, the drain is
 *   the condition for tearing it down (see draining-checker.js).
 *
 * Whether a version runs Lavoratore comes from the state of its pods, which
 * watt-extra reports after the runtime starts, with the type of every
 * application: nothing is declared at deploy time. The flag of the registration
 * is given to every version, since watt-extra applies it to the Lavoratore
 * applications only.
 *
 * The commands reach the pods through the main service, which holds their
 * WebSocket (POST /api/pods/:podId/command), and answer with the result of the
 * pod, see docs/watt-wire-commands.md.
 *
 * @param {import('fastify').FastifyInstance} app
 */
module.exports = fp(async function (app) {
  const mainServiceUrl = app.env.PLT_MAIN_SERVICE_URL
  const sessionSecret = app.env.PLT_ICC_SESSION_SECRET
  const checkIntervalMs = app.env.PLT_SKEW_CHECK_INTERVAL_MS

  // Without skew protection ICC orders nothing: the versions of an application do not coexist under its control, so its
  // pods are told nothing, receive no command, and the Lavoratore applications order their deployments themselves
  const enabled = Boolean(app.env.PLT_FEATURE_SKEW_PROTECTION)

  function systemCtx () {
    return { logger: app.log, actor: { type: 'system', name: 'durable-objects' } }
  }

  // Key order does not survive a JSONB column: compared with the keys sorted
  function canonical (value) {
    if (Array.isArray(value)) return value.map(canonical)
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]))
    }
    return value
  }

  // Sends a command to a pod and returns its answer, { success, result } or
  // { success: false, error }. A pod without a connection is an error.
  app.decorate('sendDurableObjectsCommand', async (podId, command, params = {}) => {
    const { statusCode, body } = await request(`${mainServiceUrl}/api/pods/${encodeURIComponent(podId)}/command`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-plt-icc-session-secret': sessionSecret
      },
      body: JSON.stringify({ command, params })
    })

    if (statusCode !== 200) {
      const error = await body.text()
      throw new Error(`Cannot send the ${command} command to the pod ${podId}: ${statusCode} ${error}`)
    }

    const { data } = await body.json()
    return data
  })

  // The pods of a version: those which registered with its deployment. They are found by the label ICC sets on every
  // pod at registration, platformatic.dev/deployment-id, not by the labels of the workload, which an external
  // deployment names as it likes: a query which matched nothing would read as "no pod left" and let the version be
  // retired around its running pods. A workload can also carry the pods of several versions, or of two images during an
  // in-place rollout, and the deployment tells them apart. A pod which exists but is not connected stays in the set:
  // its application can still run and own objects, and the command to it fails, which counts as unreachable. The
  // connected pods of the deployment are added whatever their labels, in case the label could not be set.
  // Returns [{ podId, instance }].
  async function podsOf (version, ctx) {
    const { entities } = app.platformatic
    const machines = await app.machinist.getMachines(version.namespace, {
      'platformatic.dev/deployment-id': version.deploymentId
    }, ctx)
    const ids = (Array.isArray(machines) ? machines : (machines?.machines || [])).map(machine => machine.id).filter(Boolean)
    const pods = new Map()

    // In pages: the mapper returns at most 100 rows
    for (let i = 0; i < ids.length; i += 100) {
      const instances = await entities.instance.find({
        where: { machineId: { in: ids.slice(i, i + 100) }, deploymentId: { eq: version.deploymentId } },
        limit: 100
      })

      for (const instance of instances) {
        pods.set(instance.machineId, { podId: instance.machineId, instance })
      }
    }

    for (let offset = 0; ; offset += 100) {
      const instances = await entities.instance.find({
        where: { deploymentId: { eq: version.deploymentId }, status: { eq: 'running' } },
        limit: 100,
        offset
      })

      for (const instance of instances) {
        if (!pods.has(instance.machineId)) {
          pods.set(instance.machineId, { podId: instance.machineId, instance })
        }
      }

      if (instances.length < 100) break
    }

    return Array.from(pods.values())
  }

  // The live version of a deployment, i.e. of the pods running its image
  async function versionOfDeployment (deploymentId) {
    if (!deploymentId) return null
    const { entities } = app.platformatic
    const rows = await entities.versionRegistry.find({
      where: { deploymentId: { eq: deploymentId }, status: { neq: 'expired' } },
      limit: 1
    })
    return rows[0] ?? null
  }

  // Whether the pods of a deployment run Lavoratore, from the state its first pod
  // reported: the types of the applications of the runtime
  app.decorate('deploymentHasDurableObjects', async (deploymentId, ctx = systemCtx()) => {
    if (!deploymentId) return false

    const deployment = await app.getDeploymentById(deploymentId, ctx)
    if (!deployment?.applicationStateId) return false

    const { entities } = app.platformatic
    const rows = await entities.applicationState.find({ where: { id: { eq: deployment.applicationStateId } }, limit: 1 })
    const state = rows[0]?.state
    const parsed = typeof state === 'string' ? JSON.parse(state) : state
    return (parsed?.services ?? []).some(service => LAVORATORE_TYPES.has(service.type))
  })

  // What the registration tells a pod about its version: whether it is staged,
  // i.e. whether its Durable Objects must wait for a promotion. Nothing when the
  // pod belongs to no version (skew protection off).
  app.decorate('deploymentContext', async (deployment) => {
    if (!enabled) return null
    const version = await versionOfDeployment(deployment?.id)
    if (!version) return null
    return { version: { staged: version.status !== 'active' } }
  })

  // The same for a watt-extra which predates the context, and reads whether the
  // version is staged from "durableObjects": the registration carries both, for
  // as long as such pods run
  app.decorate('legacyDurableObjects', (context) => {
    return typeof context?.version?.staged === 'boolean' ? { staged: context.version.staged } : null
  })

  // What a refused registration tells the pod about Durable Objects, or null:
  // a pod ICC does not accept starts staged, as a pod of a staged version does.
  // Only a refusal, i.e. a client error: when ICC itself fails, the pod is told
  // nothing and starts as it does when ICC cannot be reached.
  app.decorate('refusalContext', (err) => {
    if (!enabled || !(err?.statusCode >= 400 && err.statusCode < 500)) return null
    return { version: { staged: true } }
  })

  // Promotes one pod of an active version, unless it acknowledged the generation
  // already. Returns the status reported by the pod, or null when nothing was
  // sent. Failures are logged and retried by the next delivery.
  async function promotePod (version, podId, instance, ctx) {
    const { entities } = app.platformatic
    const generation = version.approvalGeneration

    if (!instance || instance.deploymentId !== version.deploymentId || instance.promotedGeneration === generation) {
      return null
    }

    let answer
    try {
      answer = await app.sendDurableObjectsCommand(podId, PROMOTE, { generation })
    } catch (err) {
      ctx.logger.warn({ err, appLabel: version.appLabel, versionLabel: version.versionLabel, podId, generation }, 'cannot deliver the promotion of the Durable Objects to a pod; it is retried')
      return 'unreachable'
    }

    const applications = answer?.result?.applications ?? {}
    const statuses = Object.values(applications).map(result => result.status)
    const skipped = answer?.result?.skipped ?? []

    // A pod is asked because it runs Lavoratore, so an application must have answered or been skipped for having
    // nothing to promote. A success naming no application means the pod did not reach any: it is not an
    // acknowledgement, whatever it says, and the promotion is retried.
    const answered = statuses.length > 0 || skipped.length > 0

    if (answer?.success && answer.result?.promoted && answered) {
      await entities.instance.save({ input: { id: instance.id, promotedGeneration: generation } })

      ctx.logger.info({ appLabel: version.appLabel, versionLabel: version.versionLabel, podId, generation, statuses, skipped }, 'a pod applied the approval of its Durable Objects and is promoted')
      return 'promoted'
    }

    if (answer?.success && !answered) {
      ctx.logger.warn({ appLabel: version.appLabel, versionLabel: version.versionLabel, podId, generation }, 'a pod answered the promotion of its Durable Objects without any application; it is retried')
      return 'unanswered'
    }

    ctx.logger.warn({
      appLabel: version.appLabel,
      versionLabel: version.versionLabel,
      podId,
      generation,
      statuses,
      error: answer?.error
    }, 'a pod did not accept the promotion of its Durable Objects yet; it is retried')
    return statuses[0] ?? 'failed'
  }

  // Delivers the promotion of an active version to every pod which has not
  // acknowledged its generation. Returns the pods and what each answered.
  app.decorate('deliverDurableObjectsPromotion', async (versionId, ctx = systemCtx()) => {
    const { entities } = app.platformatic
    const rows = await entities.versionRegistry.find({ where: { id: { eq: versionId } }, limit: 1 })
    const version = rows[0]

    if (!enabled || !version || version.status !== 'active' || !version.approvalGeneration || !(await app.deploymentHasDurableObjects(version.deploymentId, ctx))) {
      return { delivered: false, pods: {} }
    }

    // The pods are asked together: one which does not answer costs the command timeout once, not per pod
    const pods = {}
    await Promise.all((await podsOf(version, ctx)).map(async ({ podId, instance }) => {
      const status = await promotePod(version, podId, instance, ctx)
      if (status !== null) pods[podId] = status
    }))

    return { delivered: true, generation: version.approvalGeneration, pods }
  })

  // A pod which registers or reconnects receives the state of its version: the
  // promotion of an active one, which a replacement or scale-up pod never saw.
  // A pod of a staged version waits; a pod of a draining one is reached by the
  // drains of the checker.
  app.decorate('reconcileDurableObjectsPod', async (instance, ctx = systemCtx()) => {
    const version = await versionOfDeployment(instance?.deploymentId)

    if (!enabled || !version || version.status !== 'active' || !version.approvalGeneration || !(await app.deploymentHasDurableObjects(version.deploymentId, ctx))) {
      return null
    }

    return promotePod(version, instance.machineId, instance, ctx)
  })

  // Starts the drain of a version demoted to draining, once the demotion
  // committed: the checker repeats it until every pod answers "drained"
  app.decorate('startDurableObjectsDrain', async (versionId, ctx = systemCtx()) => {
    const { entities } = app.platformatic
    const rows = await entities.versionRegistry.find({ where: { id: { eq: versionId } }, limit: 1 })
    const version = rows[0]

    if (!enabled || !version || version.status !== 'draining' || !(await app.deploymentHasDurableObjects(version.deploymentId, ctx))) {
      return null
    }

    return app.drainDurableObjectsVersion(version, ctx)
  })

  // Asks every pod of a retiring version to drain, and records the progress.
  // Returns { status, pods }: "drained" once every pod answered so, otherwise
  // "draining", "blocked" or "partial" with the answer of each pod; a pod which
  // cannot be reached counts as "unreachable", so the version stays alive.
  //
  // The drain carries the approval generation of the version which replaced this one, the active one: the pod drains
  // only once that approval is applied, i.e. once the new version receives objects, and refuses a drain which reaches
  // it after its own version was approved again, a rollback. The row is read again first: the caller can hold it from
  // before a rollback.
  app.decorate('drainDurableObjectsVersion', async (version, ctx = systemCtx()) => {
    const { entities } = app.platformatic
    const pods = {}

    const [current] = await entities.versionRegistry.find({ where: { id: { eq: version.id } }, limit: 1 })
    const [active] = await entities.versionRegistry.find({
      where: { appLabel: { eq: version.appLabel }, status: { eq: 'active' } },
      limit: 1
    })

    if (!current || current.status !== 'draining' || !active?.approvalGeneration) {
      return { status: 'draining', checkedAt: new Date().toISOString(), pods }
    }

    version = current
    const generation = active.approvalGeneration

    await Promise.all((await podsOf(version, ctx)).map(async ({ podId }) => {
      try {
        // The pod answers at once with the progress of its drain, see docs/watt-wire-commands.md
        const answer = await app.sendDurableObjectsCommand(podId, DRAIN, { wait: false, generation })
        pods[podId] = answer?.success
          ? { status: answer.result?.status ?? 'partial', applications: answer.result?.applications ?? {} }
          : { status: 'failed', error: answer?.error?.message }
      } catch (err) {
        ctx.logger.warn({ err, appLabel: version.appLabel, versionLabel: version.versionLabel, podId }, 'cannot ask a pod to drain its Durable Objects')
        pods[podId] = { status: 'unreachable', error: err.message }
      }
    }))

    const statuses = Object.values(pods).map(pod => pod.status)
    let status = 'drained'

    if (statuses.some(value => value === 'draining' || value === 'unreachable' || value === 'failed')) {
      status = 'draining'
    } else if (statuses.some(value => value === 'partial')) {
      status = 'partial'
    } else if (statuses.some(value => value === 'blocked')) {
      status = 'blocked'
    }

    const drainStatus = { status, checkedAt: new Date().toISOString(), pods }
    const previous = version.drainStatus ?? null
    const changed = !previous || previous.status !== status || JSON.stringify(canonical(previous.pods)) !== JSON.stringify(canonical(pods))

    if (changed) {
      await entities.versionRegistry.save({ input: { id: version.id, drainStatus } })

      if (app.recordVersionAudit) {
        await app.recordVersionAudit({
          applicationId: version.applicationId,
          versionLabel: version.versionLabel,
          event: 'durable-objects-drain',
          reason: status,
          detail: drainStatus
        }, ctx)
      }
    }

    return drainStatus
  })

  // What the UI shows of the Durable Objects of an application: its versions
  // running Lavoratore, newest first, each with the generation of its approval,
  // the progress of its drain and the pods with the generation each acknowledged
  app.decorate('describeDurableObjects', async (applicationId, ctx = systemCtx()) => {
    const { entities } = app.platformatic
    const versions = []

    for (const version of await app.listVersions(applicationId)) {
      if (!(await app.deploymentHasDurableObjects(version.deploymentId, ctx))) continue

      const pods = []

      // The pods which are gone are of no use here: an expired version has none
      if (version.status !== 'expired') {
        // In pages: the mapper returns at most 100 rows
        for (let offset = 0; ; offset += 100) {
          const instances = await entities.instance.find({
            where: { deploymentId: { eq: version.deploymentId }, status: { in: ['running', 'starting'] } },
            orderBy: [{ field: 'machineId', direction: 'asc' }],
            limit: 100,
            offset
          })

          for (const instance of instances) {
            pods.push({
              id: instance.machineId,
              status: instance.status,
              promotedGeneration: instance.promotedGeneration ?? null,
              promoted: Boolean(version.approvalGeneration) && instance.promotedGeneration === version.approvalGeneration
            })
          }

          if (instances.length < 100) break
        }
      }

      versions.push({
        versionLabel: version.versionLabel,
        status: version.status,
        approvalGeneration: version.approvalGeneration ?? null,
        createdAt: version.createdAt ?? null,
        drainedAt: version.drainedAt ?? null,
        expiredAt: version.expiredAt ?? null,
        overdueAt: version.overdueAt ?? null,
        drainStatus: version.drainStatus ?? null,
        pods
      })
    }

    return { orchestrated: enabled, versions }
  })

  // What the pages of the UI read of the objects. None of it asks every pod:
  // - the objects of a class, and the members, are in Valkey, which any pod
  //   reads: one pod is asked, whatever the number of the pods and of the
  //   objects, and it answers for all of them, the idle objects too;
  // - the objects a pod holds, i.e. the active and the hibernated ones, are
  //   asked to that pod alone, for the page of that pod.
  // Nothing is stored: the pod is asked at every request.

  // The pods which can answer for the application, the best first: the
  // promoted ones of the active version, its others, then those of the other
  // versions. With the version of every pod.
  async function podsToAsk (applicationId, ctx) {
    const { versions } = await app.describeDurableObjects(applicationId, ctx)
    const versionOf = new Map()
    const ranked = []

    for (const version of versions) {
      for (const pod of version.pods) {
        versionOf.set(pod.id, version.versionLabel)

        let rank = 3
        if (pod.status === 'running') {
          rank = version.status !== 'active' ? 2 : pod.promoted ? 0 : 1
        }

        ranked.push({ id: pod.id, rank })
      }
    }

    ranked.sort((a, b) => a.rank - b.rank || a.id.localeCompare(b.id))

    const pods = []
    for (const pod of ranked) pods.push(pod.id)

    return { pods, versionOf }
  }

  // Asks one pod, and the next one when it has no connection or fails, a few
  // at most: a page must not wait for the timeout of every pod. Returns
  // { podId, result }, with the pod which answered.
  async function askOnePod (pods, command, params, ctx) {
    let reason = 'no pod of the application is running'

    for (const podId of pods.slice(0, MAX_PODS_ASKED)) {
      try {
        const answer = await app.sendDurableObjectsCommand(podId, command, params)

        if (answer?.success === true) {
          return { podId, result: answer.result ?? {} }
        }

        reason = answer?.error?.message ?? `the pod ${podId} did not answer`
      } catch (err) {
        reason = err.message
      }

      ctx.logger?.warn({ podId, command, reason }, 'A pod did not answer for the Durable Objects of its application')
    }

    throw new errors.DurableObjectsUnavailable(reason)
  }

  // A page of the objects of a class, from the index Lavoratore keeps in
  // Valkey: every object which was ever activated, in memory or not, with the
  // pod it is placed on. search is the start of a name, or a whole ID.
  // Returns { status, askedPod, application, total, inMemory, truncated,
  // complete, nextOffset, objects: [{ id, name, state, podId, versionLabel,
  // storageBytes, webSockets, activatedAt, evictedAt }] }, where status is:
  // - ok;
  // - unknown_class: no Lavoratore application of the pod has the class;
  // - unsupported: the applications keep no index, i.e. their Lavoratore
  //   predates it, or they do not place their objects with the coordinator.
  // nextOffset is the offset of the next page, null after the last one: a page
  // can come back short and still have others after it, so it is followed,
  // not computed.
  app.decorate('listDurableObjectsOfClass', async (applicationId, { namespace, service = null, search = null, inMemory = false, offset = 0, limit = DEFAULT_PAGE } = {}, ctx = systemCtx()) => {
    const { pods, versionOf } = await podsToAsk(applicationId, ctx)
    const params = { className: namespace, offset, limit }

    if (service) params.application = service
    if (inMemory) params.inMemory = true

    if (search) {
      if (OBJECT_ID.test(search)) {
        params.id = search
      } else {
        params.prefix = search
      }
    }

    const { podId, result } = await askOnePod(pods, INDEX, params, ctx)
    const answers = Object.entries(result.applications ?? {})
    const found = answers.find(([, answer]) => answer?.status === 'ok')

    if (!found) {
      const unsupported = answers.some(([, answer]) => answer?.status === 'unsupported') || (answers.length === 0 && result.skipped?.length > 0)
      return { status: unsupported ? 'unsupported' : 'unknown_class', askedPod: podId, application: null, total: 0, inMemory: 0, truncated: false, complete: true, nextOffset: null, objects: [] }
    }

    const [application, page] = found
    const objects = []

    for (const object of page.objects ?? []) {
      objects.push({
        id: object.id,
        name: object.name ?? null,
        state: object.state ?? 'idle',
        podId: object.memberId ?? null,
        versionLabel: versionOf.get(object.memberId) ?? null,
        storageBytes: object.storageBytes ?? null,
        webSockets: object.webSockets ?? 0,
        activatedAt: object.activatedAt ?? null,
        evictedAt: object.evictedAt ?? null
      })
    }

    return {
      status: 'ok',
      askedPod: podId,
      application,
      total: page.total ?? objects.length,
      inMemory: page.inMemory ?? 0,
      truncated: page.truncated === true,
      complete: page.complete !== false,
      nextOffset: page.nextOffset ?? null,
      objects
    }
  })

  // The members of the Lavoratore applications, i.e. their live pods, as
  // Valkey has them: the objects placed on each, those it has in memory, and
  // how much room it has left. Returns { askedPod, members: [{ podId,
  // versionLabel, application, placed, inMemory, promoted, draining, room,
  // saturation, utilization }] }: a pod has a row per Lavoratore application.
  app.decorate('listDurableObjectsMembers', async (applicationId, ctx = systemCtx()) => {
    const { pods, versionOf } = await podsToAsk(applicationId, ctx)
    const { podId, result } = await askOnePod(pods, MEMBERS, {}, ctx)
    const members = []

    for (const [application, answer] of Object.entries(result.applications ?? {})) {
      if (answer?.status !== 'ok' || !Array.isArray(answer.members)) continue

      for (const member of answer.members) {
        members.push({
          podId: member.memberId,
          versionLabel: versionOf.get(member.memberId) ?? null,
          application,
          placed: member.placed ?? 0,
          inMemory: member.inMemory ?? 0,
          promoted: member.promoted === true,
          draining: member.draining === true,
          room: member.room ?? null,
          saturation: member.saturation ?? null,
          utilization: member.utilization ?? null
        })
      }
    }

    return { askedPod: podId, members }
  })

  // The classes of the Lavoratore applications, with the number of the objects
  // of each, from the configuration of a pod and the index Lavoratore keeps in
  // Valkey: every class, also one whose objects are all out of memory, or
  // which has none, where the metrics have a class only once a pod activated
  // one of its objects. Returns { askedPod, supported, complete, classes: [{
  // application, className, internal, total, inMemory }] }: total counts the
  // objects which were ever activated, null when the application keeps no
  // index. complete is false when a pod of an application does not write the
  // index: its totals are then lower bounds. supported is false when no
  // application of the pod lists its
  // classes, i.e. their Lavoratore predates the command: the classes are then
  // those of the metrics alone.
  app.decorate('listDurableObjectsClasses', async (applicationId, ctx = systemCtx()) => {
    const { pods } = await podsToAsk(applicationId, ctx)
    const { podId, result } = await askOnePod(pods, CLASSES, {}, ctx)
    const classes = []
    let supported = false
    let complete = true

    for (const [application, answer] of Object.entries(result.applications ?? {})) {
      if (answer?.status !== 'ok' || !Array.isArray(answer.classes)) continue
      supported = true
      complete &&= answer.complete === true

      for (const entry of answer.classes) {
        classes.push({
          application,
          className: entry.className,
          internal: entry.internal === true,
          total: entry.total ?? null,
          inMemory: entry.inMemory ?? null
        })
      }
    }

    return { askedPod: podId, supported, complete: supported && complete, classes }
  })

  // A page of the objects a pod holds, by name: the active and the hibernated
  // ones, since an object evicted with no WebSocket open is on no pod. The
  // pod itself is asked, and no other. search is the start of a name, or a
  // whole ID. Returns { versionLabel, total, truncated, skipped, objects:
  // [{ application, className, internal, id, name, state, storageBytes,
  // webSockets, inflight }] }, where total counts the objects which match and
  // skipped are the Lavoratore applications of the pod which cannot list.
  // With several Lavoratore applications in the pod and no service, each
  // answers with its own page: the offset is the one of each.
  app.decorate('listDurableObjectsOfPod', async (applicationId, podId, { namespace = null, service = null, search = null, offset = 0, limit = DEFAULT_PAGE } = {}, ctx = systemCtx()) => {
    const { versionOf } = await podsToAsk(applicationId, ctx)

    if (!versionOf.has(podId)) {
      throw new errors.DurableObjectsPodNotFound(podId)
    }

    const params = { order: 'name', offset, limit }
    if (namespace) params.className = namespace
    if (service) params.application = service
    if (search) params.prefix = search

    let answer

    try {
      answer = await app.sendDurableObjectsCommand(podId, LIST, params)
    } catch (err) {
      throw new errors.DurableObjectsUnavailable(err.message)
    }

    const result = answer?.result

    if (answer?.success !== true || !Array.isArray(result?.objects)) {
      throw new errors.DurableObjectsUnavailable(answer?.error?.message ?? `the pod ${podId} did not list its objects`)
    }

    const objects = []

    for (const object of result.objects) {
      objects.push({
        application: object.application ?? null,
        className: object.className,
        internal: object.internal === true,
        id: object.id,
        name: object.name ?? null,
        state: object.state,
        storageBytes: object.storageBytes ?? null,
        webSockets: object.webSockets ?? 0,
        inflight: object.inflight ?? 0
      })
    }

    return {
      versionLabel: versionOf.get(podId),
      total: result.total ?? objects.length,
      truncated: result.truncated === true,
      skipped: Array.isArray(result.skipped) ? result.skipped : [],
      objects
    }
  })

  // Whether the last drain of a version moved every object away
  app.decorate('durableObjectsDrained', (version) => version?.drainStatus?.status === 'drained')

  // A retiring version past its max-alive time keeps serving its objects, and
  // is reported, once: killing it would lose the warm handover of the objects
  // left, which only a manual expiry accepts.
  app.decorate('markDurableObjectsOverdue', async (version, ctx = systemCtx()) => {
    const { entities } = app.platformatic

    // The row as it is now: the checker holds the version as it was before the drain of this check
    const rows = await entities.versionRegistry.find({ where: { id: { eq: version.id } }, limit: 1 })
    version = rows[0] ?? version

    if (version.overdueAt) return false

    await entities.versionRegistry.save({ input: { id: version.id, overdueAt: new Date().toISOString() } })

    if (app.recordVersionAudit) {
      await app.recordVersionAudit({
        applicationId: version.applicationId,
        versionLabel: version.versionLabel,
        event: 'overdue',
        reason: 'max-alive',
        detail: version.drainStatus ?? null
      }, ctx)
    }

    ctx.logger.warn({ appLabel: version.appLabel, versionLabel: version.versionLabel, drainStatus: version.drainStatus }, 'the retirement of a version with Durable Objects is overdue: some objects cannot be moved away')

    if (app.sendNotification) {
      const pods = version.drainStatus?.pods ?? {}
      const summary = Object.entries(pods).map(([podId, pod]) => `${podId}: ${pod.status}`).join(', ')
      await app.sendNotification({
        level: 'critical',
        title: `The retirement of ${version.appLabel} ${version.versionLabel} is overdue`,
        message: `The version drained its Durable Objects past the max-alive time without completing. It keeps running until every pod answers drained, or until it is expired by hand, which lets the remaining objects restart elsewhere from their replicas. Pods: ${(summary || 'none').slice(0, 2500)}.`
      }).catch(err => {
        ctx.logger.error({ err }, 'cannot notify the overdue retirement')
      })
    }

    return true
  })

  // A manual expiry of a version with Durable Objects is recorded with what its
  // last drain left: the teardown stops the pods, whose shutdown drain moves
  // what it can within the grace period.
  app.decorate('recordDurableObjectsForcedExpiry', async (version, ctx = systemCtx()) => {
    if (!app.recordVersionAudit) return

    await app.recordVersionAudit({
      applicationId: version.applicationId,
      versionLabel: version.versionLabel,
      event: 'forced',
      reason: ctx.reason ?? 'manual',
      detail: version.drainStatus ?? null
    }, ctx)
  })

  // Promotions are delivered again from the leader, on the check interval: a
  // pod which never acknowledged the generation of its active version (a lost
  // message, a replacement pod, a failed apply) receives it until it does.
  app.decorate('reconcileDurableObjectsPromotions', async () => {
    if (!enabled) return {}
    const { entities } = app.platformatic
    const versions = await entities.versionRegistry.find({
      where: { status: { eq: 'active' } },
      limit: 100
    })

    const results = {}
    for (const version of versions) {
      if (!version.approvalGeneration) continue
      results[version.id] = await app.deliverDurableObjectsPromotion(version.id).catch(err => {
        app.log.error({ err, appLabel: version.appLabel, versionLabel: version.versionLabel }, 'cannot reconcile the promotions of a version with Durable Objects')
        return { delivered: false, error: err.message }
      })
    }

    return results
  })

  if (!enabled || !app.onBecomeLeader) return

  let timer = null

  async function tick () {
    timer = null
    try {
      await app.reconcileDurableObjectsPromotions()
    } catch (err) {
      app.log.error({ err }, 'durable-objects reconciliation failed')
    }
    if (running) timer = setTimeout(tick, checkIntervalMs)
  }

  let running = false

  app.onBecomeLeader(async () => {
    running = true
    clearTimeout(timer)
    timer = setTimeout(tick, checkIntervalMs)
  })

  app.onLoseLeadership?.(async () => {
    running = false
    clearTimeout(timer)
    timer = null
  })

  app.addHook('onClose', async () => {
    running = false
    clearTimeout(timer)
  })
}, {
  name: 'durable-objects',
  dependencies: ['env', 'leader', 'machinist']
})
