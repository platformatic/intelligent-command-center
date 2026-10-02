'use strict'

// Extracts the application id from a request path such as
// `/control-plane/applications/<uuid>/versions`, `/api/v2/application/<uuid>`
// or `/metrics/kubernetes/apps/<uuid>`. Only a UUID counts as an id, so fixed
// segments like `/applications/create` are never mistaken for one. The service
// prefix and query string are tolerated.
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const APPLICATION_ID_RE = new RegExp(`/(?:applications?|apps)/(${UUID})(?=/|$)`, 'i')

function applicationIdFromPath (path) {
  if (typeof path !== 'string') return null
  const match = path.split('?')[0].match(APPLICATION_ID_RE)
  return match ? match[1].toLowerCase() : null
}

module.exports = { applicationIdFromPath }
