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

export async function requestProfile (applicationId, serviceIds, type, podId = null) {
  const body = { applicationId, serviceIds, type }
  if (podId) {
    body.podId = podId
  }
  return callApi('scaler', '/flamegraphs/requests', 'POST', body)
}
