'use strict'

// The OIDC login is not part of the OSS version of ICC, which ships without
// lib/login-identity.js. Returns null there.
function loadLoginIdentity () {
  try {
    return require('./login-identity')
  } catch (err) {
    if (err.code !== 'MODULE_NOT_FOUND') throw err
    return null
  }
}

module.exports = { loadLoginIdentity }
