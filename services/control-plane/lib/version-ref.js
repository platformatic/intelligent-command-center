'use strict'

// A version as the HTTPRoute builder consumes it. Built in one place because
// several plugins assemble these (version-registry, httproute-reconciler) and
// `queryCapable` must be derived identically at every one of them.
//
// `queryCapable` is evidence, never configuration: a version can only be pinned
// by `?dpl=<label>` if its client assets actually carry that label, which holds
// only when it was built with the label as PLT_DEPLOYMENT_ID. The pod reports
// the baked value at registration (it survives in the image ENV) and ICC
// compares it here. A version that reports nothing, or reports a different id,
// gets NO pinning rule in query mode and falls through to the active version:
// there is no cookie to fall back to, because the two modes are exclusive.
// Switching an application to query mode therefore CAN unprotect it, if its
// builds do not pass the id. That is why cookie mode remains available per app.
//
// This is also why a digest-derived version id can never be capable: the digest
// only exists after the build, so it cannot have been baked into it.
function isQueryCapable (row) {
  return Boolean(row.buildDeploymentId) && row.buildDeploymentId === row.versionLabel
}

function toVersionRef (row) {
  return {
    versionId: row.versionLabel,
    serviceName: row.serviceName,
    port: row.servicePort,
    queryCapable: isQueryCapable(row)
  }
}

module.exports = { toVersionRef, isQueryCapable }
