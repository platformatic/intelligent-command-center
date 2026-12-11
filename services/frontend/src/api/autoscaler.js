import callApi from './common'

export function getPods (applicationId) {

}

export async function getScalingHistory (applicationId, limit = 10) {
  const query = new URLSearchParams()
  query.set('where.applicationId.eq', applicationId)
  query.set('orderby.createdAt', 'desc')
  query.set('limit', limit)

  const res = await callApi('scaler', `/scaleEvents?${query.toString()}`)
  // callApi returns true if no results are found, no idea why, but since we don't
  // have tests and this is used in a lot of places, not changing it
  if ((typeof res === 'boolean' && res === true) || res.length === 0) {
    return []
  }

  const output = []
  for (const r of res) {
    output.push({
      id: r.id,
      time: r.createdAt,
      values: [r.replicas],
      direction: r.direction,
      reason: r.reason,
      replicasDiff: r.replicasDiff

    })
  }
  return output
}

export async function getScalingHistorySummary (applicationId) {
  const query = new URLSearchParams()
  query.set('where.applicationId.eq', applicationId)
  query.set('orderby.createdAt', 'desc')
  query.set('fields', 'direction,createdAt')

  const res = await callApi('scaler', `/scaleEvents?${query.toString()}`)
  if (res.length === 0) {
    return {
      up: 0,
      down: 0,
      latestUp: null,
      latestDown: null
    }
  }

  const output = {
    up: 0,
    down: 0,
    latestUp: null,
    latestDown: null
  }

  for (const event of res) {
    if (event.direction === 'up') {
      output.up++
      if (!output.latestUp || new Date(event.createdAt) > new Date(output.latestUp)) {
        output.latestUp = event.createdAt
      }
    } else if (event.direction === 'down') {
      output.down++
      if (!output.latestDown || new Date(event.createdAt) > new Date(output.latestDown)) {
        output.latestDown = event.createdAt
      }
    }
  }

  return output
}

export async function getScaleEventMetrics (scaleEventId) {
  return callApi('scaler', `/scale-events/${scaleEventId}/metrics`)
}

export async function getAlertMetrics (alertId) {
  return callApi('scaler', `/alerts/${alertId}/metrics`)
}

export async function getPodSignals (applicationId, podId) {
  try {
    // Fetch real alerts data from scaler service for this application and pod
    const alerts = await callApi('scaler', `/alerts?where.applicationId.eq=${applicationId}&where.podId.eq=${podId}&orderby.createdAt=desc&limit=50`, 'GET')

    // Check if alerts is a boolean (callApi returns true when no results)
    if (typeof alerts === 'boolean' || !Array.isArray(alerts)) {
      return { signals: [], applicationId }
    }

    // Transform alerts into signals format
    const signals = alerts.map(alert => {
      // Determine signal type based on alert data
      let type = 'elu'
      // ELU is stored as a decimal value in the database, convert to percentage
      let value = Math.round((alert.elu || 0) * 100)
      const delta = 0 // We don't have historical data to calculate delta

      // If heap usage is significantly high, classify as heap signal
      if (alert.heapUsed && alert.heapTotal && alert.heapUsed / alert.heapTotal > 0.8) {
        type = 'heap'
        value = Math.round(alert.heapUsed / 1024 / 1024) // Convert to MB
      }

      return {
        id: alert.id,
        type,
        value,
        delta,
        createdAt: alert.createdAt,
        scaleEventId: alert.scaleEventId || null, // This will be null if no scaling occurred
        serviceId: alert.serviceId
      }
    }) // Show all signals, not just those that triggered scaling

    return {
      signals: signals.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()),
      applicationId
    }
  } catch (error) {
    console.error('Error fetching signals data:', error)
    // Fallback to empty array if API fails
    return { signals: [], applicationId }
  }
}

// Planner reads — one custom route per concern (so ranges can be fetched/preloaded
// independently, e.g. pulling older history when scrolling back). They replace the raw entity
// fetches (timeWindowStats / timeWindowPredictions / applicationPatternConfigs), which were
// capped at db.limit.max, unordered, and leaked the percentile filter client-side.

export async function getPlannerHistory (appId, from, to) {
  try {
    const query = new URLSearchParams()
    query.set('from', from)
    query.set('to', to)
    const result = await callApi('scaler', `/applications/${appId}/planner/history?${query.toString()}`)
    return Array.isArray(result) ? result : []
  } catch {
    return []
  }
}

export async function getPlannerPredictions (appId, from, to) {
  try {
    const query = new URLSearchParams()
    query.set('from', from)
    query.set('to', to)
    const result = await callApi('scaler', `/applications/${appId}/planner/predictions?${query.toString()}`)
    return Array.isArray(result) ? result : []
  } catch {
    return []
  }
}

// The planner's static context: cluster timezone, window size, category legend.
export async function getPlannerConfig (appId) {
  try {
    return await callApi('scaler', `/applications/${appId}/planner/config`)
  } catch {
    return null
  }
}

// Algorithm-generated schedule candidates. Never carries the bulky per-day `distribution`;
// see getSuggestionDetails.
// The browser's timezone rides along so the SERVER can render the viewer-local "when" strings
// (details.whenLocal) — all calendar/offset rules stay server-side.
export async function getSuggestions (appId) {
  try {
    const query = new URLSearchParams()
    query.set('tz', Intl.DateTimeFormat().resolvedOptions().timeZone)
    const result = await callApi('scaler', `/applications/${appId}/suggestions?${query.toString()}`)
    if (
      Array.isArray(result?.suggestions) &&
      Array.isArray(result?.acceptedSuggestions)
    ) {
      return result
    }
  } catch {
  }

  return { suggestions: [], acceptedSuggestions: [] }
}

export async function getUserSchedules (appId) {
  try {
    const result = await callApi('scaler', `/applications/${appId}/user-schedules`)
    return Array.isArray(result) ? result : []
  } catch {
    return []
  }
}

export async function createUserSchedule (appId, schedule) {
  return callApi('scaler', `/applications/${appId}/user-schedules`, 'POST', schedule)
}

export async function getUserScheduleDetails (appId, id) {
  try {
    return await callApi('scaler', `/applications/${appId}/user-schedules/${id}/details`)
  } catch {
    return null
  }
}

// The drill-in for one suggestion: `occurrences` are the ids of the calendar rows it covers
// (time_window_stats in the past, time_window_predictions in the future), plus the per-day
// `distribution`. The ids are derived server-side, so they stay correct after accepting.
export async function getSuggestionDetails (appId, id) {
  try {
    return await callApi('scaler', `/applications/${appId}/suggestions/${id}/details`)
  } catch {
    return null
  }
}

// `expiresAt` is optional (null = recurs forever).
export async function acceptSuggestion (appId, id, expiresAt = null) {
  return callApi('scaler', `/applications/${appId}/suggestions/${id}/accept`, 'POST', { expiresAt })
}

export async function cancelSuggestion (appId, id) {
  return callApi('scaler', `/applications/${appId}/suggestions/${id}/cancel`, 'POST', {})
}

export async function cancelUserSchedule (appId, id) {
  return callApi('scaler', `/applications/${appId}/user-schedules/${id}/cancel`, 'POST', {})
}

// The floor actually in force per slot over the horizon, after most-specific-wins resolution across
// every active schedule — not derivable from any single source entity.
export async function getScheduledSlots (appId, from, to) {
  try {
    const query = new URLSearchParams()
    query.set('where.applicationId.eq', appId)
    query.set('where.slotStart.gte', from)
    query.set('where.slotStart.lte', to)
    query.set('orderby.slotStart', 'asc')
    query.set('fields', 'slotStart,minPods,scheduleId')
    query.set('limit', '5000')

    const result = await callApi('scaler', `/scheduledSlots?${query.toString()}`)
    return Array.isArray(result) ? result : []
  } catch {
    return []
  }
}

export async function getAutoscalerV2Config (applicationId) {
  return callApi('scaler', `/applications/${applicationId}/autoscaler-v2-config`, 'GET')
}

export async function getScaleConfig (applicationId) {
  try {
    const result = await callApi('scaler', `/applications/${applicationId}/scale-configs`, 'GET')
    return result || { minPods: 0, maxPods: 99 }
  } catch {
    return { minPods: 0, maxPods: 99 }
  }
}

function versionQuery (versionLabel) {
  return versionLabel ? `?versionLabel=${encodeURIComponent(versionLabel)}` : ''
}

export async function getAppCount (appId, versionLabel = null) {
  try {
    return await callApi('scaler', `/api/v2/application/${appId}/count${versionQuery(versionLabel)}`)
  } catch {
    return null
  }
}

// The requests per second coming into the application, through its entrypoints: { now, entrypoints, history },
// null without data
export async function getAppRps (appId, versionLabel = null) {
  try {
    return await callApi('scaler', `/api/v2/application/${appId}/rps${versionQuery(versionLabel)}`)
  } catch {
    return null
  }
}

// The requests per second of each application of the deployment: { now, services: [{ id, history }] }, null
// without data
export async function getServicesRps (appId, versionLabel = null) {
  try {
    return await callApi('scaler', `/api/v2/application/${appId}/services/rps${versionQuery(versionLabel)}`)
  } catch {
    return null
  }
}

// The requests per second of one application of the deployment: { now, history }, null without data
export async function getServiceRps (appId, serviceId, versionLabel = null) {
  try {
    return await callApi('scaler', `/api/v2/application/${appId}/service/${serviceId}/rps${versionQuery(versionLabel)}`)
  } catch {
    return null
  }
}

export async function getAppServices (appId, versionLabel = null) {
  try {
    const result = await callApi('scaler', `/api/v2/application/${appId}/services${versionQuery(versionLabel)}`)
    return Array.isArray(result) ? result : []
  } catch {
    return []
  }
}

export async function getServiceMetrics (appId, serviceId, versionLabel = null) {
  try {
    return await callApi('scaler', `/api/v2/application/${appId}/service/${serviceId}/metrics${versionQuery(versionLabel)}`)
  } catch {
    return null
  }
}

export async function getServiceInstanceMetrics (appId, serviceId, versionLabel = null) {
  try {
    return await callApi('scaler', `/api/v2/application/${appId}/service/${serviceId}/instances/metrics${versionQuery(versionLabel)}`)
  } catch {
    return null
  }
}

export async function getScalingEventDetail (appId, eventId) {
  try {
    return await callApi('scaler', `/api/apps/${appId}/algorithm/scaling-event/${eventId}`)
  } catch {
    return null
  }
}

export async function getMetricSnapshots (eventId) {
  try {
    const result = await callApi('scaler', `/metricSnapshots?where.scaleEventId.eq=${eventId}`)
    return Array.isArray(result) ? result : []
  } catch {
    return []
  }
}

export async function getPodsHealth (appId, versionLabel = null) {
  try {
    return await callApi('scaler', `/api/v2/application/${appId}/pods/health${versionQuery(versionLabel)}`)
  } catch {
    return null
  }
}

export async function getScalingEvents (appId) {
  try {
    const query = new URLSearchParams()
    query.set('where.applicationId.eq', appId)
    query.set('orderBy.createdAt.desc', '1')
    const result = await callApi('scaler', `/scaleEvents?${query.toString()}`)
    const events = Array.isArray(result) ? result : []
    return events
      .filter(e => e.reason !== 'Initial controller creation')
      .map(e => ({
        id: e.id,
        direction: e.direction,
        serviceName: e.triggerService ?? null,
        metricName: e.triggerMetric ?? null,
        allServices: e.triggerService === null,
        description: e.reason ?? '',
        metrics: {
          elu: null,
          heap: null,
          pods: { from: e.replicas - e.replicasDiff, to: e.replicas }
        },
        timestamp: new Date(e.createdAt).getTime()
      }))
  } catch {
    return []
  }
}
