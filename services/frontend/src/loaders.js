import { getApiApplication } from './api'
import { isAccessDenied } from './api/errors'
import useICCStore from './useICCStore'

// Loader of the Watt detail and pod detail routes. A 403 means the Watt is
// not visible to the user: hide it from the store at once (which also
// refreshes grants and lists) and let the route error page show "no access".
export async function wattLoader ({ params }) {
  try {
    const application = await getApiApplication(params.applicationId)
    return {
      application,
      publicUrl: null // TODO: use real url when we have it
    }
  } catch (error) {
    if (isAccessDenied(error)) {
      useICCStore.getState().markApplicationForbidden(params.applicationId)
    }
    throw error
  }
}
