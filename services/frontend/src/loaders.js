import { getApiApplication, getApplicationVersionsPage } from './api'
import { applicationUrl } from './components/application/detail/applicationUrl'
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
      publicUrl: await loadPublicUrl(params.applicationId)
    }
  } catch (error) {
    if (isAccessDenied(error)) {
      useICCStore.getState().markApplicationForbidden(params.applicationId)
    }
    throw error
  }
}

// The URL of the application, from the hostname the control plane recorded for
// the version serving traffic. The versions come sorted by lifecycle, active
// first. A failure here must not hide the Watt: the page just shows no URL.
async function loadPublicUrl (applicationId) {
  try {
    const { versions } = await getApplicationVersionsPage(applicationId, { limit: 10 })
    return applicationUrl(versions)
  } catch {
    return null
  }
}
