import callApi from './common'

export async function getProfilingStates (applicationId) {
  const query = new URLSearchParams({ applicationId })
  const res = await callApi('scaler', `flamegraphs/states?${query.toString()}`, 'GET')
  if (!res || res === true) {
    return { states: [], desired: [] }
  }
  return {
    states: res.states ?? [],
    desired: res.desired ?? []
  }
}

export async function setPodProfiling (applicationId, podId, enabled) {
  return callApi(
    'scaler',
    `applications/${applicationId}/pods/${podId}/profiling`,
    'POST',
    { enabled }
  )
}

// Live pods of the application, for the flamegraphs page. The k8s/state
// endpoint resolves the machines through machinist, so it reflects what is
// actually running right now (provider-agnostic: pods on K8s, tasks on ECS).
// The instances table is only a fallback: it can retain rows marked running
// for pods that died without a clean shutdown, one per past deployment.
export async function getLivePods (applicationId) {
  try {
    const res = await callApi('control-plane', `/applications/${applicationId}/k8s/state`, 'GET')
    const pods = res?.pods ?? []
    return pods
      .filter((pod) => (pod.status ?? '').toLowerCase() === 'running')
      .map((pod) => ({ machineId: pod.id, status: pod.status }))
  } catch (error) {
    console.error(error)
    const query = new URLSearchParams({
      'where.applicationId.eq': applicationId,
      'where.status.eq': 'running'
    })
    const instances = await callApi('control-plane', `/instances?${query.toString()}`, 'GET')
    return Array.isArray(instances) ? instances : []
  }
}

export async function requestProfile (applicationId, serviceIds, type, podId = null) {
  const body = { applicationId, serviceIds, type }
  if (podId) {
    body.podId = podId
  }
  return callApi('scaler', '/flamegraphs/requests', 'POST', body)
}

// Saves the raw pprof profile of one flamegraph as a file. The name comes
// from the scaler's content-disposition header when it is readable.
export async function downloadFlamegraph (flamegraphId) {
  const url = `${import.meta.env.VITE_API_BASE_URL}/scaler/flamegraphs/${flamegraphId}/download`
  const response = await fetch(url, { credentials: 'include' })
  if (!response.ok) {
    throw new Error(`Failed to download flamegraph ${flamegraphId}: ${response.status} ${response.statusText}`)
  }
  const disposition = response.headers.get('content-disposition') ?? ''
  const filename = disposition.match(/filename="([^"]+)"/)?.[1] ?? `flamegraph-${flamegraphId}.pb`

  const href = window.URL.createObjectURL(await response.blob())
  const link = document.createElement('a')
  link.href = href
  link.setAttribute('download', filename)
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.URL.revokeObjectURL(href)
}
