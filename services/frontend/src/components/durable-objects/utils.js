// The types the runtime reports for a Lavoratore application
const LAVORATORE_TYPES = ['@platformatic/lavoratore', 'lavoratore']

export function hasDurableObjects (services = []) {
  return (services ?? []).some(service => LAVORATORE_TYPES.includes(service?.type))
}

export function formatBytes (bytes) {
  if (bytes === null || bytes === undefined || Number.isNaN(bytes)) return '-'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  const digits = unit === 0 || value >= 100 || Number.isInteger(value) ? 0 : 1
  return `${value.toFixed(digits)} ${units[unit]}`
}

export function formatRate (value) {
  if (value === null || value === undefined || Number.isNaN(value)) return '-'
  if (value === 0) return '0'
  return value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(2)
}

export function formatPercent (ratio) {
  if (ratio === null || ratio === undefined || Number.isNaN(ratio)) return '-'
  const percent = ratio * 100
  return `${percent === 0 ? '0' : percent >= 10 ? percent.toFixed(0) : percent.toFixed(1)}%`
}

// Seconds, shown in the unit which reads best
export function formatSeconds (seconds) {
  if (seconds === null || seconds === undefined || Number.isNaN(seconds)) return '-'
  if (seconds === 0) return '0 ms'
  if (seconds < 1) return `${(seconds * 1000).toFixed(seconds < 0.01 ? 1 : 0)} ms`
  return `${seconds.toFixed(seconds >= 10 ? 0 : 1)} s`
}

export function formatRelativeTime (date, now = Date.now()) {
  if (!date) return '-'
  const seconds = Math.max(0, Math.round((now - new Date(date).getTime()) / 1000))
  if (seconds < 60) return `${seconds}s ago`
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`
  return `${Math.floor(seconds / 86400)}d ago`
}

// What the drain of a version says, in one line, from the answers of its pods
// (version_registry.drain_status): the objects moved and those still there
export function summarizeDrain (version) {
  const drain = version?.drainStatus
  if (!drain) {
    return { status: version?.status === 'draining' ? 'waiting' : null, moved: 0, remaining: 0, blocked: 0, failed: 0, namespaces: [], pods: [] }
  }

  let moved = 0
  let remaining = 0
  let blocked = 0
  let failed = 0
  const namespaces = new Set()
  const pods = []

  for (const [id, pod] of Object.entries(drain.pods ?? {})) {
    const summary = { id, status: pod.status, error: pod.error ?? null, moved: 0, remaining: 0, blocked: 0, failed: 0 }

    for (const application of Object.values(pod.applications ?? {})) {
      summary.moved += application.moved ?? 0
      summary.remaining += application.remaining ?? 0
      summary.blocked += application.blocked ?? 0
      summary.failed += application.failed ?? 0
      for (const namespace of application.namespaces ?? []) namespaces.add(namespace)
    }

    moved += summary.moved
    remaining += summary.remaining
    blocked += summary.blocked
    failed += summary.failed
    pods.push(summary)
  }

  pods.sort((a, b) => a.id.localeCompare(b.id))

  return {
    status: version.overdueAt && drain.status !== 'drained' ? 'overdue' : drain.status,
    checkedAt: drain.checkedAt ?? null,
    moved,
    remaining,
    blocked,
    failed,
    namespaces: [...namespaces].sort(),
    pods
  }
}

// The points of the charts API as the series a LineChart draws
export function toSeries (points = [], keys = [], scale = 1) {
  return points.map(point => ({
    time: new Date(point.time),
    values: keys.map(key => (point[key] ?? 0) * scale)
  }))
}

// The state of a pod, from its version, and from its member, i.e. what
// Lavoratore says of it, when it is known. ICC promotes the pods only when it
// orders the deployments, i.e. with skew protection: without it no pod is
// ever promoted, and the pod shows the status it reports, not a promotion it
// would wait for forever.
export function podState (version, pod, orchestrated = true, member = null) {
  if (version.status === 'active') {
    // A pod of the active version which moves its objects away is being removed, by a scale down
    if (member?.draining) return 'draining'
    if (!orchestrated) return pod.status ?? 'running'
    return pod.promoted ? 'promoted' : 'not promoted'
  }

  if (version.status === 'draining' || version.status === 'pending-expire') {
    const drained = summarizeDrain(version).pods.find(candidate => candidate.id === pod.id)
    return drained?.status ?? 'draining'
  }

  return version.status
}

// What to say when a source of the page fails: the metrics, i.e. the numbers,
// or the control plane, i.e. the deployments. What was read before stays on
// the page, and is said to be old.
export function describeDataState ({ metrics = null, metricsError = null, metricsUpdatedAt = null, versions = null, versionsError = null } = {}, now = Date.now()) {
  const notes = []

  if (metricsError) {
    notes.push(metrics
      ? `The metrics could not be refreshed: the numbers are from ${formatRelativeTime(metricsUpdatedAt, now)}. ${metricsError}`
      : `The metrics are unavailable: the numbers of the objects are missing. ${metricsError}`)
  }

  if (versionsError) {
    notes.push(versions
      ? `The deployments could not be refreshed: they are shown as last read. ${versionsError}`
      : `The deployments are unavailable. ${versionsError}`)
  }

  return notes
}

// The start and the end of an object ID, which is 64 hexadecimal characters
export function shortId (id) {
  if (!id) return '-'
  return id.length > 16 ? `${id.slice(0, 8)}...${id.slice(-4)}` : id
}

// The namespaces to list: every class the applications have, with the numbers
// the metrics have of it, and the objects it has in all. The metrics have a
// class only once a pod activated one of its objects, and count what is in
// memory: a class they miss has nothing there. classes is null when it could
// not be read: the namespaces are then those of the metrics, and their total
// is not known. A namespace the metrics have and the classes do not is one of
// another version, and is kept. totalObjects is the sum of the totals, null
// when none is known.
export function mergeNamespaces (namespaces = [], classes = null) {
  const keyOf = (service, name) => `${service ?? ''}/${name}`
  const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
  const byKey = new Map()
  const rows = []
  let totalObjects = null

  for (const namespace of namespaces ?? []) {
    byKey.set(keyOf(namespace.service, namespace.name), namespace)
  }

  for (const entry of classes ?? []) {
    const key = keyOf(entry.application, entry.className)
    const measured = byKey.get(key) ?? byKey.get(keyOf(null, entry.className))
    byKey.delete(measured ? keyOf(measured.service, measured.name) : key)

    if (entry.total !== null && entry.total !== undefined) {
      totalObjects = (totalObjects ?? 0) + entry.total
    }

    rows.push({
      name: entry.className,
      service: entry.application,
      active: 0,
      hibernated: 0,
      storageBytes: 0,
      callsPerSecond: 0,
      errorRate: 0,
      p95: null,
      ...measured,
      internal: entry.internal === true || measured?.internal === true,
      total: entry.total ?? null
    })
  }

  for (const namespace of byKey.values()) {
    rows.push({ ...namespace, total: null })
  }

  rows.sort((a, b) => compare(a.name, b.name) || compare(a.service ?? '', b.service ?? ''))
  return { namespaces: rows, totalObjects }
}

// The members of the Lavoratore applications by pod: a pod has a member per
// application, and its numbers are those of all of them. room is null when no
// application of the pod has a cap, and saturation is the one of the fullest.
export function membersByPod (members = []) {
  const pods = new Map()

  for (const member of members ?? []) {
    let pod = pods.get(member.podId)

    if (!pod) {
      pod = { placed: 0, inMemory: 0, room: null, saturation: null, draining: false, promoted: true }
      pods.set(member.podId, pod)
    }

    pod.placed += member.placed ?? 0
    pod.inMemory += member.inMemory ?? 0
    pod.draining ||= member.draining === true
    pod.promoted &&= member.promoted === true

    if (member.room !== null && member.room !== undefined) {
      pod.room = (pod.room ?? 0) + member.room
    }

    if (member.saturation !== null && member.saturation !== undefined) {
      pod.saturation = Math.max(pod.saturation ?? 0, member.saturation)
    }
  }

  return pods
}

// The sum of a number of the pods of a version, null when none of them has it:
// a number which is missing is not zero
export function sumOfPods (version, numbers, key) {
  let sum = null

  for (const pod of version?.pods ?? []) {
    const value = numbers?.get(pod.id)?.[key]
    if (value === null || value === undefined) continue
    sum = (sum ?? 0) + value
  }

  return sum
}

// The pods of a version which move their objects away, as Lavoratore says
export function drainingPods (version, members) {
  const draining = []

  for (const pod of version?.pods ?? []) {
    if (members?.get(pod.id)?.draining) draining.push(pod.id)
  }

  return draining
}

// What to say of a page of objects which is not all there is. page is the
// answer of the control plane for a class, or for a pod.
export function describeObjectsPage (page) {
  const notes = []
  if (!page) return notes

  if (page.status === 'unsupported') {
    notes.push('The objects of this class cannot be listed: its Lavoratore keeps no index of the objects. It needs Lavoratore 0.13 or later, with the coordinator placement.')
  }

  if (page.status === 'unknown_class') {
    notes.push('No Lavoratore application of this Watt has this class.')
  }

  if (page.complete === false) {
    notes.push('A pod does not write the index of the objects yet: the objects it activates are missing, or late.')
  }

  if (page.truncated) {
    notes.push('More objects match than those which were read: narrow the search.')
  }

  if (page.skipped?.length > 0) {
    notes.push(`The objects of ${page.skipped.join(', ')} are missing: its Lavoratore predates the list of the objects.`)
  }

  return notes
}

// The number of the pages of a list, at least one
export function pagesOf (total, limit) {
  return Math.max(1, Math.ceil((total ?? 0) / limit))
}

export function formatCount (value) {
  if (value === null || value === undefined || Number.isNaN(value)) return '-'
  return Number(value).toLocaleString('en-US')
}
