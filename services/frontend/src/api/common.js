// (no import.meta.env under node:test, where the API modules' mappers are tested)
const baseUrl = `${import.meta.env?.VITE_API_BASE_URL}`

// Like callApi (GET), but returns the row array together with the total row
// count from the platformatic auto-entity X-Total-Count header (sent when the
// request carries totalCount=true). Used for server-side pagination, where the
// paginator needs the full count without fetching every row.
export async function callApiPaginated (service, url) {
  if (!url.startsWith('/')) {
    url = `/${url}`
  }
  let urlToFetch = `${baseUrl}/${service}${url}`
  if (service === 'main' || service === '') {
    urlToFetch = `${baseUrl}${url}`
  }
  const response = await fetch(urlToFetch, { method: 'GET', credentials: 'include' })

  const contentType = response.headers.get('content-type') ?? ''
  const output = contentType.includes('application/json')
    ? await response.json()
    : await response.text()

  if (response.status !== 200) {
    const message = output?.message || output?.error || response.statusText
    const error = new Error(`Failed to call GET ${service}${url}: ${message}`)
    error.status = response.status
    error.code = output?.code
    throw error
  }

  const items = Array.isArray(output) ? output : []
  const header = response.headers.get('x-total-count')
  const total = header != null ? Number(header) : items.length
  return { items, total }
}

export default async function callApi (service, url, method, body, headers) {
  if (!url.startsWith('/')) {
    url = `/${url}`
  }
  if (body) {
    headers = {
      ...headers,
      'content-type': 'application/json'
    }
    body = JSON.stringify(body)
  }
  if (!method) {
    method = 'GET'
  }
  let urlToFetch = `${baseUrl}/${service}${url}`
  if (service === 'main' || service === '') {
    urlToFetch = `${baseUrl}${url}`
  }
  const response = await fetch(urlToFetch, {
    method,
    body,
    headers,
    credentials: 'include'
  })
  // done, with nothing to read
  if (response.status === 204) return null

  let output = null
  if (response.headers.get('content-type').includes('application/json')) {
    output = await response.json()
  } else {
    output = await response.text()
  }

  if (response.status !== 200) {
    console.error(`Failed to call ${method} ${service}${url}: ${output.message || output.error}`)
    const error = new Error(`Failed to call ${method} ${service}${url}: ${output.message || output.error}`)
    // Callers (and the route error page) use these to detect a 403.
    error.status = response.status
    error.code = output?.code
    throw error
  }
  // if output is an array return it
  if (Array.isArray(output)) {
    return output
  }

  // A 200 with a JSON null/undefined body (e.g. no scale-config for a not-yet
  // deployed app): pass it through instead of dereferencing .length on null.
  if (output === null || output === undefined) {
    return output
  }

  if (output.length === 0) {
    return true
  }
  return output
}
