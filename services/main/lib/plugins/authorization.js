'use strict'

const { request } = require('undici')
const fp = require('fastify-plugin')
const { getICCServices } = require('../utils')
const isMachineAuthAllowedUrl = require('../machine-allowed-routes')
const {
  UnauthorizedRouteError,
  MissingAuthCredentialsError,
  UnknownResponseFromAuthorizeError
} = require('../errors')

const PLT_USER_MANAGER_URL = 'http://user-manager.plt.local'
const PLT_CONTROL_PLANE_URL = 'http://control-plane.plt.local'

// Headers that only the gateway may set. A client-supplied value would be
// trusted by every service behind the proxy.
const TRUSTED_HEADERS = ['x-user', 'x-plt-machine-id', 'x-plt-machine-namespace']

// Budget for the `x-user` header, well below Node's usual 16 KiB total
// header limit so cookies and other headers still fit. A principal with a
// larger grant map is sent as a reference that services resolve through
// user-manager.
const X_USER_HEADER_BUDGET = 8 * 1024

function principalHeader (principal) {
  const inline = JSON.stringify(principal)
  if (!principal.grants || Buffer.byteLength(inline, 'utf8') <= X_USER_HEADER_BUDGET) {
    return inline
  }
  const { grants, ...identity } = principal
  return JSON.stringify({ ...identity, grantsRef: principal.id })
}

async function getWhitelistedPaths () {
  const routes = [
    ['/api/login/google', '*'],
    ['/api/login/github', '*'],
    ['/api/login/demo', '*'],
    // Exact matches: a later route sharing the prefix stays protected.
    [/^\/api\/login\/sso$/, ['GET']],
    [/^\/api\/login\/oidc\/callback$/, ['GET']],
    // Refuses every request unless PLT_DEV_LOGIN_AS=true (see dev-login.js).
    ['/api/login/dev', ['GET']],
    ['/api/logout', ['GET']],
    ['/api/status', ['GET']],
    ['/hello', '*'],
    ['/favicon.', '*'],
    ['/fonts', '*'],
    ['/backgrounds', '*'],
    ['/assets', '*'],
    ['/traffic-inspector/requests', ['POST']],
    ['/traffic-inspector/requests/hash', ['POST']],
    ['/risk-service/v1/traces', ['POST']],
    ['/cron/watt-jobs', ['PUT']],
    // Read-only pattern suggestions + a pattern's time windows (an :applicationId / :patternId sit
    // mid-path, so a RegExp — a plain prefix would whitelist all of /scaler/applications).
    // Matches: /scaler/applications/<id>/suggestions  and  .../suggestions/<patternId>/windows
    [/^\/scaler\/applications\/[^/]+\/suggestions(\/[^/]+\/windows)?$/, ['GET']]
  ]

  // add OpenaAPI spec route for each internal service
  const svcs = await getICCServices()
  for (const svc of svcs) {
    routes.push([`/${svc}/documentation/json`, 'GET'])
  }

  // Demo-only: the seed endpoint overwrites an application's time-window history.
  if (process.env.PLT_SCALER_SEED_API_ENABLED === 'true') {
    routes.push(['/scaler/applications/seed', ['POST']])
  }

  if (process.env.PLT_DEV === 'true') {
    // enable routes needed by vite dev server
    routes.push(['/@react-refresh', '*'])
    routes.push(['/background', '*'])
    routes.push(['/@vite/client', '*'])
    routes.push(['/@fs', '*'])
    routes.push(['/node_modules', '*'])
    routes.push(['/src', '*'])
    routes.push(['/clients', '*'])
  }

  routes.push(['browser-source-map-support.js', ['GET']])
  return routes
}
function methodIsAllowed (method, allowedMethods) {
  return allowedMethods === '*' || allowedMethods.includes(method)
}
async function currentUrlIsWhiteListed (currentUrl, method) {
  const splitForQueryParams = currentUrl.split('?')
  const urlToCheck = splitForQueryParams[0]
  const whiteListedPaths = await getWhitelistedPaths()
  return urlToCheck === '/' || whiteListedPaths.filter((routeData) => {
    const path = routeData[0]
    const allowedMethods = routeData[1] ? routeData[1] : '*'
    if (path instanceof RegExp) {
      return urlToCheck.match(path) && methodIsAllowed(method, allowedMethods)
    } else {
      return urlToCheck.startsWith(path) && methodIsAllowed(method, allowedMethods)
    }
  }).length > 0
}

function isWebSocketRequest (req) {
  return req.headers.connection &&
    req.headers.connection.toLowerCase() === 'upgrade' &&
    req.headers.upgrade.toLowerCase() === 'websocket'
}

function isInternalICCRequest (req) {
  const PLT_ICC_SESSION_SECRET = process.env.PLT_ICC_SESSION_SECRET
  if (!PLT_ICC_SESSION_SECRET) {
    throw new Error('PLT_ICC_SESSION_SECRET is not set')
  }

  return req.headers['x-plt-icc-session-secret'] === PLT_ICC_SESSION_SECRET
}

async function authorizeRouteWithCookie (req) {
  if (req.method === 'OPTIONS') {
    // preflight requests can proceed
    return true
  }

  // Check if the route is in the regular whitelist
  if (await currentUrlIsWhiteListed(req.url, req.method)) {
    return true
  }

  if (!isWebSocketRequest(req)) {
    if (!req.cookies || !req.cookies['auth-cookie-name']) {
      throw new MissingAuthCredentialsError()
    }
  }

  const headers = {
    'content-type': 'application/json'
  }
  if (req.headers.cookie) {
    headers.cookie = req.headers.cookie
  }

  const res = await request(`${PLT_USER_MANAGER_URL}/authorize`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      method: req.method,
      path: req.url
    })
  })
  const payload = await res.body.json()
  if (res.statusCode === 200) {
    if (payload.authorized !== true) {
      throw new UnauthorizedRouteError(req.method, req.url)
    } else {
      // user is authorized
      req.user = payload.user

      // this is for all requests that could be proxied to other internal services
      req.headers['x-user'] = principalHeader(payload.user)
      return true
    }
  } else if (res.statusCode === 400) {
    if (payload.code === 'PLT_USER_MANAGER_MISSING_CREDENTIALS') {
      throw new MissingAuthCredentialsError()
    }
    throw new UnknownResponseFromAuthorizeError(JSON.stringify(payload))
  } else {
    throw new UnknownResponseFromAuthorizeError(JSON.stringify(payload))
  }
}

// A CI authenticates with a scoped deploy token: `Authorization: Bearer
// plt_deploy_...`. The gateway hands it to control-plane for verification
// (hash lookup + scope/app check) and, on success, injects the resolved
// principal as the `x-user` header that internal services already trust.
function isDeployTokenRequest (req) {
  const auth = req.headers.authorization
  return typeof auth === 'string' && auth.startsWith('Bearer plt_deploy_')
}

async function authorizeWithDeployToken (req) {
  const token = req.headers.authorization.slice('Bearer '.length)

  const res = await request(`${PLT_CONTROL_PLANE_URL}/deploy-tokens/verify`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-plt-icc-session-secret': process.env.PLT_ICC_SESSION_SECRET
    },
    body: JSON.stringify({ token, method: req.method, path: req.url })
  })

  if (res.statusCode !== 200) {
    const body = await res.body.text()
    throw new UnknownResponseFromAuthorizeError(`deploy token verify failed: ${res.statusCode} ${body}`)
  }

  const payload = await res.body.json()
  if (payload.authorized !== true) {
    throw new UnauthorizedRouteError(req.method, req.url)
  }

  req.user = payload.principal
  req.headers['x-user'] = JSON.stringify(payload.principal)
  return true
}

async function plugin (app) {
  async function authorizeRoute (req) {
  // We distinguish between API calls that are supposed to be done from
  // the browser and those that are supposed to be done from machines (pods/tasks).
  // We need to split the two cases (assuming there is no overlap).
  // Otherwise we need to manage a lot of corner cases
  // In this way, if it's a machine call, the call MUST use the provider auth (e.g. K8s JWT)
  // and if it's a browser call, the call MUST use the cookie
  // TODO:: now @fastify/auth is proably useless, as we are deciding
    // which auth method to use depending on the route
    for (const header of TRUSTED_HEADERS) {
      delete req.headers[header]
    }
    if (isInternalICCRequest(req)) {
      return true
    }
    if (isMachineAuthAllowedUrl(req)) {
      return app.machineAuth(req)
    }
    if (isDeployTokenRequest(req)) {
      return authorizeWithDeployToken(req)
    }
    return authorizeRouteWithCookie(req)
  }

  // Reloads the principal of a session, for long-lived connections such as
  // the updates websocket. Returns null when the session is no longer valid.
  app.decorate('reauthorizeUser', async (cookie) => {
    const res = await request(`${PLT_USER_MANAGER_URL}/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ method: 'GET', path: '/api/updates/icc' })
    })
    const payload = await res.body.json()
    if (res.statusCode !== 200 || payload.authorized !== true) return null
    return payload.user
  })

  await app.register(require('@fastify/auth'))
  app.decorateRequest('toUserHeader', function () {
    const headers = {}
    if (this.user !== null) {
      headers['x-user'] = JSON.stringify(this.user)
    }
    return headers
  })
  // Use preValidation instead of onRequest to avoid conflicts with @fastify/websocket
  // which needs to handle the socket upgrade before the response object is touched
  app.addHook('preValidation', app.auth([authorizeRoute]))
}
plugin[Symbol.for('skip-override')] = true

module.exports = fp(plugin, {
  name: 'authorization',
  dependencies: ['cookie', 'config', 'machine-authentication']
})
module.exports.principalHeader = principalHeader
module.exports.X_USER_HEADER_BUDGET = X_USER_HEADER_BUDGET
