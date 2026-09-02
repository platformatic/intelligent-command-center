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
