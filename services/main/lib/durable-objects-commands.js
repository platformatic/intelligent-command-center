'use strict'

// The Durable Objects commands of ICC, as watt-extra carries them.
//
// watt-extra knows nothing of Durable Objects: it has one command, "application-command", which forwards a message to
// the applications of the pod through the ITC of the runtime, and answers with what each said. ICC names the message,
// i.e. the one Lavoratore handles, and makes one answer of those of the applications. The services of ICC keep
// their own commands, "durable-objects-*", and their answers: the translation is here, where the frame is written
// for the pod and its answer read.
//
// A watt-extra which does not tell that it has the command, when it connects, is an older one, which has the
// "durable-objects-*" commands itself, forwards them to its Lavoratore applications and makes their answer: the
// commands are sent to it as they are, see isLegacyCommand().

const APPLICATION_COMMAND = 'application-command'

// What a watt-extra tells when it has the command, see the capabilities of a connection in watt-requests.js
const APPLICATION_COMMAND_CAPABILITY = 'application-command'

// The type of a Lavoratore application, as its capability tells it
const LAVORATORE_TYPES = new Set(['@platformatic/lavoratore', 'lavoratore'])

// The message of Lavoratore behind each command, see docs/durable-objects.md of Lavoratore
const MESSAGES = {
  'durable-objects-promote': 'plt:lavoratore:promote',
  'durable-objects-drain': 'plt:lavoratore:drain',
  'durable-objects-resume': 'plt:lavoratore:resume',
  'durable-objects-list': 'plt:lavoratore:objects',
  'durable-objects-index': 'plt:lavoratore:objects:index',
  'durable-objects-members': 'plt:lavoratore:members',
  'durable-objects-classes': 'plt:lavoratore:classes',
  'durable-objects-diagnose': 'plt:lavoratore:diagnose'
}

// The commands an older watt-extra has
const LEGACY = new Set(['durable-objects-promote', 'durable-objects-drain', 'durable-objects-resume', 'durable-objects-list'])

// The commands which only read: a pod is asked again and again while somebody looks at a page, which is not worth a
// line of its log, and one application of the pod can be asked, with the "application" parameter
const READ = new Set(['durable-objects-list', 'durable-objects-index', 'durable-objects-members', 'durable-objects-classes', 'durable-objects-diagnose'])

// The commands which undo each other: watt-extra runs those of a queue one at a time, in the order they arrived, so
// that a resume sent after a drain is never passed by it, and a drain repeated after a resume runs again
const QUEUES = {
  'durable-objects-drain': 'durable-objects',
  'durable-objects-resume': 'durable-objects'
}

function isDurableObjectsCommand (command) {
  return Object.hasOwn(MESSAGES, command)
}

function isLegacyCommand (command) {
  return LEGACY.has(command)
}

// The frame of a command for the pod: { command, params }. The application a command which reads is for is not part
// of the message: it tells watt-extra which application to ask.
function toApplicationCommand (command, params = {}) {
  let payload = params
  const frame = { name: MESSAGES[command] }

  if (READ.has(command) && typeof params?.application === 'string') {
    const { application, ...rest } = params
    frame.application = application
    payload = rest
  }

  frame.payload = payload

  if (QUEUES[command]) {
    frame.queue = QUEUES[command]
  }

  if (READ.has(command)) {
    frame.silent = true
  }

  return { command: APPLICATION_COMMAND, params: frame }
}

// Promoted when every application which answered is, or has nothing to promote: one which does not place Durable
// Objects across pods answers { status: 'unsupported' }, which is an answer. One which did not answer, see
// pendingOf(), is not promoted, as far as anybody knows: the pod is not, and the promotion is sent again.
function aggregatePromotion (applications, pending) {
  return {
    promoted: pending.length === 0 && Object.values(applications).every(result => result?.promoted === true || result?.status === 'unsupported'),
    applications
  }
}

// Draining while any application is, or waits for the newer version; drained when all are, or cannot drain at all;
// blocked when none is partial and some are blocked; partial otherwise. A pod with an application which did not
// answer, see pendingOf(), is never drained: that application can still own objects, so the pod is partial at best,
// and its version is not retired on its word.
function aggregateDrain (applications, pending) {
  const statuses = Object.values(applications).map(result => result?.status)
  const done = value => value === 'drained' || value === 'unsupported'
  let status = 'partial'

  if (statuses.some(value => value === 'draining' || value === 'waiting')) {
    status = 'draining'
  } else if (statuses.every(done)) {
    status = pending.length === 0 ? 'drained' : 'partial'
  } else if (statuses.every(value => done(value) || value === 'blocked')) {
    status = 'blocked'
  }

  return { status, applications }
}

// Resumed when every application which answered is, or has nothing to resume, and none is pending, see pendingOf():
// an application which did not answer can still be draining, so the pod must not be taken for resumed
function aggregateResume (applications, pending) {
  return {
    resumed: pending.length === 0 && Object.values(applications).every(result => result?.resumed === true || result?.status === 'unsupported'),
    applications
  }
}

// The applications of the pod which were meant to answer a command and did not: those without a handler for the
// message, i.e. skipped, which are Lavoratore, by their type, or whose type the pod could not tell. A Lavoratore
// without the handler runs a version which predates the command, and did nothing of what was asked. One whose type is
// not known may be a Lavoratore: the command is not confirmed for it, and is sent again, until the pod tells. The
// skipped applications of another type are of no concern: they are not Lavoratore.
function pendingOf (skipped, types) {
  return (Array.isArray(skipped) ? skipped : []).filter(id => {
    const type = types?.[id]
    return type === null || type === undefined || LAVORATORE_TYPES.has(type)
  })
}

// The objects the applications of the pod hold, each with its application. applications are those which listed their
// objects, even none: a pod which holds no object is told from one which cannot list. Truncated when an application
// holds more objects than it lists: total counts them all.
function aggregateObjects (answers) {
  const objects = []
  const applications = []
  let total = 0
  let truncated = false

  for (const [application, result] of Object.entries(answers)) {
    if (!Array.isArray(result?.objects)) {
      continue
    }

    applications.push(application)

    for (const object of result.objects) {
      objects.push({ application, ...object })
    }

    total += result.total ?? result.objects.length
    truncated ||= result.truncated === true
  }

  return { total, truncated, applications, objects }
}

function failure (message) {
  return { success: false, error: { name: 'Error', message } }
}

// The answer of a command, { success, result } or { success: false, error }, from the one of the pod, whose result is
// { applications, skipped, errors, types }: what each application answered, those without a handler for the message,
// those which failed, and the type of each application which was asked.
//
// Every application of the pod is asked, and the ones which are not Lavoratore have no handler: by their types, the
// skipped ones which were meant to answer are told from the others, see pendingOf(). Those are in the "skipped" of
// the answer. A command which changes the pod is not done while one is there: the pod is not promoted, not drained
// and not resumed, whatever the others answered, and ICC sends the command again.
//
// An application which failed fails the command, with what it said. A command which changes the pod fails too when
// the pod has no application which answered or was meant to: it did not promote, drain or resume anything.
function fromApplicationAnswer (command, answer) {
  if (answer?.success !== true) {
    return answer
  }

  const { applications, errors, types } = answer.result ?? {}

  if (applications === null || typeof applications !== 'object' || Array.isArray(applications)) {
    return failure(`The pod answered the ${command} command with no applications`)
  }

  const failed = Object.entries(errors ?? {})

  if (failed.length > 0) {
    return failure(`The ${command} command failed in the applications ${failed.map(([id, message]) => `${id}: ${message}`).join('; ')}`)
  }

  const skipped = pendingOf(answer.result.skipped, types)
  const withSkipped = result => ({ success: true, result: skipped.length > 0 ? { ...result, skipped } : result })

  if (command === 'durable-objects-list') {
    return withSkipped(aggregateObjects(applications))
  }

  // What each application answered, as it is: a page of the objects of a class, the members, what the pod reaches
  if (READ.has(command)) {
    return withSkipped({ applications })
  }

  if (Object.keys(applications).length === 0 && skipped.length === 0) {
    return failure(`No Lavoratore application of the pod handles the ${command} command`)
  }

  if (command === 'durable-objects-promote') {
    return withSkipped(aggregatePromotion(applications, skipped))
  }

  return withSkipped(command === 'durable-objects-resume' ? aggregateResume(applications, skipped) : aggregateDrain(applications, skipped))
}

// The answer of an older watt-extra, which makes it itself, with the same rule: the applications it lists under
// "skipped" are Lavoratore applications without a handler for the command, which did nothing of what was asked. It
// reported the pod as promoted, or drained, all the same: here it is not, until they answer.
function fromLegacyAnswer (command, answer) {
  const result = answer?.result

  if (answer?.success !== true || result === null || typeof result !== 'object' || !Array.isArray(result.skipped) || result.skipped.length === 0) {
    return answer
  }

  if (command === 'durable-objects-promote' && result.promoted === true) {
    return { ...answer, result: { ...result, promoted: false } }
  }

  if (command === 'durable-objects-drain' && result.status === 'drained') {
    return { ...answer, result: { ...result, status: 'partial' } }
  }

  return answer
}

module.exports = { APPLICATION_COMMAND, APPLICATION_COMMAND_CAPABILITY, isDurableObjectsCommand, isLegacyCommand, toApplicationCommand, fromApplicationAnswer, fromLegacyAnswer }
