import * as semver from 'semver'

// The main service returns, per package, an object keyed by major version:
//   { '@platformatic/runtime': { 1: '1.53.4', 2: '2.75.0', 3: '3.69.0' } }
// It returns null for a package it could not fetch from the registry.
//
// Returns the latest release for the app's own major, or null when there is
// nothing valid to compare against. Every early return is deliberate: the
// caller feeds the result to semver.compare, which throws on anything that is
// not a valid version string.
export function getLatestCompatibleVersion (currentVersion, packageVersions, packageName) {
  if (typeof currentVersion !== 'string') {
    return null
  }

  const perMajor = packageVersions?.[packageName]
  // A string here is the pre-#381 shape (one version per package). Indexing
  // into it would return a single character such as '2', which passes a
  // truthiness check and then crashes semver.compare.
  if (!perMajor || typeof perMajor !== 'object') {
    return null
  }

  const coerced = semver.coerce(currentVersion)
  if (!coerced) {
    return null
  }

  const latest = perMajor[coerced.major]
  return semver.valid(latest) ? latest : null
}

export function isOutdated (currentVersion, latestCompatibleVersion) {
  if (!semver.valid(currentVersion) || !semver.valid(latestCompatibleVersion)) {
    return false
  }
  return semver.lt(currentVersion, latestCompatibleVersion)
}
