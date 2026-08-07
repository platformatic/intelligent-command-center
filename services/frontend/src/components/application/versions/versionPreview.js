// The URL that opens a specific version in a browser, or null when there is
// none. Extracted from VersionManager so it can be unit tested: which versions
// are reachable is a routing rule, and getting it wrong is invisible -- a wrong
// link points at a version that is not there, a missing link hides one that is,
// and the table looks correct either way.
//
// Query mode only. The gateway matches `?dpl` and forwards to that version's
// backend. Cookie mode has no URL form at all (previewing a version there means
// setting a cookie by hand in devtools), so the caller does not even ask.
//
// A URL exists only when the version was built with its own label as
// PLT_DEPLOYMENT_ID. The pod reports the baked value at registration; a version
// that reports nothing, or reports something else, has no routing rule, so no
// URL can reach it. Expired versions have no backend left either. In all those
// cases the caller renders the label as plain text.
export function previewUrl (version) {
  if (!version) return null
  if (version.status === 'expired') return null
  if (!version.buildDeploymentId) return null
  if (version.buildDeploymentId !== version.versionLabel) return null
  if (!version.hostname) return null
  return `https://${version.hostname}${version.pathPrefix || '/'}?dpl=${version.versionLabel}`
}
