'use strict'

function findActiveController (controllers, versions) {
  for (const version of versions ?? []) {
    if (version.status !== 'active') continue
    for (const controller of controllers) {
      if (controller.deploymentId === version.deploymentId) return controller
    }
  }
  return null
}

module.exports = { findActiveController }
