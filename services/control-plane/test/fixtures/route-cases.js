'use strict'

// The matrix the golden test pins. Shared with the fixture generator so the two
// can never disagree about what was rendered.
//
// Each case is the argument object for buildHTTPRoute. Covers both routing
// modes, both addressing styles (path prefix and hostname), staged and draining
// versions, a version that is not query-capable, and a version label containing
// regex metacharacters.

const gateway = { name: 'platform-gateway', namespace: 'platformatic' }

function version (id, opts = {}) {
  return {
    versionId: id,
    serviceName: `my-app-${id}-svc`,
    port: 3042,
    queryCapable: opts.queryCapable ?? false
  }
}

const cases = [
  {
    name: 'cookie mode, path prefix, no other versions',
    args: {
      appName: 'my-app',
      namespace: 'platformatic',
      pathPrefix: '/my-app',
      gateway,
      productionVersion: version('v2'),
      routingMode: 'cookie'
    }
  },
  {
    name: 'cookie mode, path prefix, one draining',
    args: {
      appName: 'my-app',
      namespace: 'platformatic',
      pathPrefix: '/my-app',
      gateway,
      productionVersion: version('v2'),
      drainingVersions: [version('v1')],
      routingMode: 'cookie'
    }
  },
  {
    name: 'cookie mode, hostname, draining and staged',
    args: {
      appName: 'my-app',
      namespace: 'platformatic',
      hostname: 'my-app.example.com',
      pathPrefix: null,
      gateway,
      productionVersion: version('v2'),
      drainingVersions: [version('v1')],
      stagedVersions: [version('v3')],
      routingMode: 'cookie'
    }
  },
  {
    name: 'cookie mode, custom cookie name and max age',
    args: {
      appName: 'my-app',
      namespace: 'platformatic',
      pathPrefix: '/my-app',
      gateway,
      productionVersion: version('v2'),
      drainingVersions: [version('v1')],
      cookieName: '__custom_dpl',
      cookieMaxAge: 60,
      routingMode: 'cookie'
    }
  },
  {
    name: 'cookie mode, version label with regex metacharacters',
    args: {
      appName: 'my-app',
      namespace: 'platformatic',
      pathPrefix: '/my-app',
      gateway,
      productionVersion: version('2.0.0'),
      drainingVersions: [version('1.2.3')],
      routingMode: 'cookie'
    }
  },
  {
    name: 'query mode, path prefix, capable draining',
    args: {
      appName: 'my-app',
      namespace: 'platformatic',
      pathPrefix: '/my-app',
      gateway,
      productionVersion: version('v2', { queryCapable: true }),
      drainingVersions: [version('v1', { queryCapable: true })],
      routingMode: 'query'
    }
  },
  {
    name: 'query mode, draining not query-capable gets no pinning rule',
    args: {
      appName: 'my-app',
      namespace: 'platformatic',
      pathPrefix: '/my-app',
      gateway,
      productionVersion: version('v2', { queryCapable: true }),
      drainingVersions: [version('v1', { queryCapable: false })],
      routingMode: 'query'
    }
  },
  {
    name: 'query mode, hostname, capable staged and incapable draining',
    args: {
      appName: 'my-app',
      namespace: 'platformatic',
      hostname: 'my-app.example.com',
      pathPrefix: null,
      gateway,
      productionVersion: version('v2', { queryCapable: true }),
      drainingVersions: [version('v1', { queryCapable: false })],
      stagedVersions: [version('v3', { queryCapable: true })],
      routingMode: 'query'
    }
  },
  {
    name: 'default routing mode is cookie when unspecified',
    args: {
      appName: 'my-app',
      namespace: 'platformatic',
      pathPrefix: '/my-app',
      gateway,
      productionVersion: version('v2'),
      drainingVersions: [version('v1')]
    }
  }
]

module.exports = { cases }
