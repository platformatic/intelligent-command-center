'use strict'

const { applicationGuard } = require('../../../lib/application-guard')

// Team assignments are checked against control-plane so a mistyped or
// archived Watt cannot be assigned.
module.exports = applicationGuard()
