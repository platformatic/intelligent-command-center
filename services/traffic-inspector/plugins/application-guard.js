'use strict'

const { applicationGuard } = require('../../../lib/application-guard')

// Route reporting is a high-volume ingestion path: if control-plane cannot be
// reached, keep accepting routes rather than losing traffic data for every
// application. The worst case is a few rows for an application that was
// archived in the meantime.
module.exports = applicationGuard({ failOpen: true })
