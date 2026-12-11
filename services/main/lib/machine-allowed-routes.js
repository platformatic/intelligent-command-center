'use strict'

// List of routes that can be authorized via machine authentication
const k8sAllowedRoutes = [
  ['/cron/watt-jobs', ['PUT']],
  ['/risk-service/dump', '*'],
  ['/risk-manager/db-schema', ['POST']],
  ['/compliance/metadata', ['POST']],
  ['/compliance/compliance', ['POST']],
  [/\/api\/updates\/applications\/[a-zA-z0-9-]+/, ['GET']],
  [/\/control-plane\/pods\/[a-zA-z0-9-]+\/instance/, ['POST']],
  [/\/control-plane\/pods\/[a-zA-z0-9-]+\/instance\/state/, ['POST']],
  [/\/compliance\/metadata/, ['POST']],
  ['/scaler/alerts', ['POST']],
  ['/scaler/signals', ['POST']],
  ['/scaler/ready', ['POST']],
  ['/scaler/request-counts', ['POST']],
  [/\/scaler\/pods\/[a-zA-z0-9-]+\/services\/[a-zA-z0-9-]+\/flamegraph/, ['POST']],
  [/\/scaler\/flamegraphs\/[a-zA-z0-9-]+\/alerts/, ['POST']],
  ['/scaler/flamegraphs/states', ['POST']]
]

function methodIsAllowed (method, allowedMethods) {
  return allowedMethods === '*' || allowedMethods.includes(method)
}

function isUrlAllowed (req) {
  const currentUrl = req.url
  const method = req.method
  if (!currentUrl) {
    return false
  }
  const splitForQueryParams = currentUrl.split('?')
  const urlToCheck = splitForQueryParams[0]
  return k8sAllowedRoutes.filter((routeData) => {
    const path = routeData[0]
    const allowedMethods = routeData[1] ? routeData[1] : '*'
    if (path instanceof RegExp) {
      return urlToCheck.match(path) && methodIsAllowed(method, allowedMethods)
    } else {
      return urlToCheck.startsWith(path) && methodIsAllowed(method, allowedMethods)
    }
  }).length > 0
}

module.exports = isUrlAllowed
