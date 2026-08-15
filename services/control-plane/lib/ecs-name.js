'use strict'

const { createHash } = require('node:crypto')

// ECS service names, task-definition families and container names allow letters,
// numbers, underscores and hyphens -- and not dots. A semantic version label
// produces `my-app-v1.2.3`, which is valid on Kubernetes and rejected by ECS.
// They are also capped at 255 characters.
//
// Normalised here rather than upstream: changing Kubernetes names would rename
// live Deployments. ICC needs to predict the ECS name while building routing and
// advise manifests, and machinist applies the same transformation at its provider
// boundary. A digest preserves uniqueness when normalisation or truncation is
// lossy; already-valid names stay byte-identical.
function ecsName (name) {
  const original = String(name)
  const safe = original.replace(/[^a-zA-Z0-9_-]/g, '-')
  if (safe === original && safe.length <= 255) return safe

  const digest = createHash('sha256').update(original).digest('hex').slice(0, 6)
  return `${safe.slice(0, 248)}-${digest}`
}

module.exports = { ecsName }
