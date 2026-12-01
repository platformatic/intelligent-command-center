'use strict'

// Whether the image of a pod can start a staged version staged, from what the pod reported about itself.
//
// A staged version receives no Durable Objects until it is approved. Two things in the image make it so, and they must
// match: a Watt-extra which gives the context of the deployment to the applications gives it to a Lavoratore which
// reads it, from the version below on. With an earlier Lavoratore, which waits for a Watt-extra to patch its
// configuration, nobody stages the pod: it starts as an active one, and receives objects before the approval.
//
// An earlier Watt-extra, which tells no capability, patches the configuration of any Lavoratore, and is fine.

const LAVORATORE_TYPES = new Set(['@platformatic/lavoratore', 'lavoratore'])

// What a Watt-extra which gives the context tells, with the state of the pod
const CONTEXT_CAPABILITY = 'application-command'

// The numbers of a version, "1.2.3" or "1.2.3-alpha.1", or null
function parseVersion (version) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(version ?? ''))
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null
}

function isBefore (version, minimum) {
  for (let i = 0; i < 3; i++) {
    if (version[i] !== minimum[i]) {
      return version[i] < minimum[i]
    }
  }

  return false
}

// The Lavoratore applications of the state which cannot read the context their Watt-extra gives them, as
// [{ id, version }], where the version is null when it was not told: none when the Watt-extra does not give the
// context, or when no minimum is set.
function unsupportedApplications (state, minimum) {
  const required = parseVersion(minimum)
  const capabilities = state?.metadata?.wattExtra?.capabilities

  if (required === null || !Array.isArray(capabilities) || !capabilities.includes(CONTEXT_CAPABILITY)) {
    return []
  }

  const unsupported = []

  for (const service of state.services ?? []) {
    if (!LAVORATORE_TYPES.has(service?.type)) {
      continue
    }

    const version = parseVersion(service.version)

    if (version === null || isBefore(version, required)) {
      unsupported.push({ id: service.id, version: service.version ?? null })
    }
  }

  return unsupported
}

module.exports = { unsupportedApplications }
