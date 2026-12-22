import { create } from 'zustand'
import { accessChanged, can, canReadAllApps, isSuperAdmin } from './permissions.js'
import { createCoalescedRunner } from './utilities/coalesce.js'
import { ACCESS_REFRESH_INTERVAL } from './ui-constants.js'
import { setTimeFormat } from './utilities/timeFormat.js'

const initialState = {
  termsAccepted: false,
  // GET /api/me: the user row, its global `role` ('super-admin' | 'user')
  // and `grants: { all, apps }` from team memberships.
  user: null,
  // Bumped when a refresh finds different grants, so visible Watt lists and
  // route loaders reload without a new login.
  accessVersion: 0,
  // Watts that answered 403. Their details are hidden at once, before the
  // grant refresh has completed.
  forbiddenApplicationIds: [],
  accessToken: null,
  isAuthenticated: false,
  breadCrumbs: [],
  currentWindowWidth: 0,
  // Filled by GET /package_versions with one object per package keyed by
  // major version (e.g. { '@platformatic/runtime': { 3: '3.69.0' } }). Empty
  // until then, and empty for good if that request fails, so consumers must
  // treat a missing package as "nothing to compare against".
  packageVersions: {},
  enableSidebarFirstLevel: false,
  splashScreen: {
    show: false,
    title: '',
    content: '',
    type: 'success',
    timeout: 5000,
    showDismissButton: true,
    message: '',
    onDismiss: () => {}
  },
  config: {}
}

const useICCStore = create((set, get) => ({
  ...initialState,
  computed: {
    get getApplicationSelectedServices () {
      const services = get().applicationSelected?.state?.services ?? []
      if (services.length === 0) { return services }
      return services.filter(service => service.entrypoint).concat(services.filter(service => !service.entrypoint))
    }
  },
  setSectionSelected: (sectionSelected) => set((state) => {
    return { ...state, sectionSelected }
  }),
  setProfile: (profile) => set((state) => {
    return { ...state, profile }
  }),
  setUser: (user) => set((state) => {
    const changed = accessChanged(state.user, user)
    const next = { ...state, user }
    // The first load (or a logout) is not a grant change for the lists.
    if (changed && state.user?.id && user?.id) {
      next.accessVersion = state.accessVersion + 1
    }
    if (changed) {
      const stillForbidden = []
      for (const id of state.forbiddenApplicationIds) {
        if (!can(user, 'app:read', id)) stillForbidden.push(id)
      }
      next.forbiddenApplicationIds = stillForbidden
    }
    return next
  }),
  // Permission selectors, mirroring lib/permissions.js `can()`.
  can: (permission, applicationId) => can(get().user, permission, applicationId),
  isSuperAdmin: () => isSuperAdmin(get().user),
  canWriteApp: (applicationId) => can(get().user, 'app:write', applicationId),
  canReadAllApps: () => canReadAllApps(get().user),
  isApplicationForbidden: (applicationId) => get().forbiddenApplicationIds.includes(applicationId),
  // Coalesced refresh of /api/me: call it on navigation, focus, after team or
  // role edits and after a 403.
  refreshAccess: () => accessRefresher.trigger(),
  // Forces lists and loaders to reload, e.g. after a team edit that does
  // not change the current user's grants but changes what they manage.
  notifyAccessChanged: () => {
    set((state) => ({ ...state, accessVersion: state.accessVersion + 1 }))
    accessRefresher.trigger()
  },
  // An API call answered 401 while logged in. /api/me is the authority on
  // the session: a 401 there ends it (the account was removed, or the cookie
  // expired) and the browser goes back to the login page. A 401 from any
  // other route is checked against /api/me first, since a service can also
  // answer 401 while it restarts.
  handleUnauthorized: (url = '') => {
    if (!get().isAuthenticated) return
    if (!url.includes('/api/me')) {
      accessRefresher.trigger()
      return
    }
    accessRefresher.reset()
    set((state) => ({ ...state, user: {}, isAuthenticated: false }))
    if (typeof window !== 'undefined') window.location.href = '/'
  },
  // A Watt answered 403: hide it now, then refresh grants and lists.
  markApplicationForbidden: (applicationId) => {
    if (applicationId && !get().forbiddenApplicationIds.includes(applicationId)) {
      set((state) => ({
        ...state,
        forbiddenApplicationIds: [...state.forbiddenApplicationIds, applicationId]
      }))
    }
    accessRefresher.trigger()
  },
  setIsAuthenticated: (isAuthenticated) => set((state) => {
    return { ...state, isAuthenticated }
  }),
  setPackageVersions: function (packageVersions) {
    set((state) => {
      return { ...state, packageVersions }
    })
  },
  setTermsAccepted: (data) => {
    set((state) => {
      return {
        ...state,
        termsAccepted: data
      }
    })
  },
  setFullNavigation (items) {
    set((state) => {
      return {
        ...state,
        breadCrumbs: items
      }
    })
  },
  setNavigation: (item, level = 0) => {
    set((state) => {
      const currentBreadcrumbs = state.breadCrumbs.slice(0, level)
      currentBreadcrumbs.push(item)
      return {
        ...state,
        breadCrumbs: currentBreadcrumbs
      }
    })
  },
  popNavigation: () => {
    set((state) => {
      const currentBreadcrumbs = state.breadCrumbs.slice(0, state.breadCrumbs.length - 1)

      return {
        ...state,
        breadCrumbs: currentBreadcrumbs
      }
    })
  },
  resetNavigation: () => {
    set((state) => {
      return {
        ...state,
        breadCrumbs: []
      }
    })
  },
  setCurrentWindowWidth: (width) => {
    set((state) => {
      return {
        ...state,
        currentWindowWidth: width
      }
    })
  },
  setEnableSidebarFirstLevel: (value) => {
    set((state) => {
      return {
        ...state,
        enableSidebarFirstLevel: value
      }
    })
  },
  showSplashScreen: ({ title, content, type = 'success', timeout = 3000, onDismiss, showDismissButton = true, message }) => {
    set((state) => ({
      ...state,
      splashScreen: {
        show: true,
        title,
        content,
        type,
        timeout,
        onDismiss,
        showDismissButton,
        message
      }
    }))
  },
  hideSplashScreen: () => {
    set((state) => {
      return {
        ...state,
        splashScreen: {
          ...state.splashScreen,
          show: false
        }
      }
    })
  },
  setConfig: (config) => {
    // how times of day show, everywhere (utilities/timeFormat)
    setTimeFormat(config?.['time-format'])
    set((state) => {
      return {
        ...state,
        config
      }
    })
  }
}))

async function fetchCurrentUser () {
  const response = await fetch(`${import.meta.env.VITE_API_BASE_URL}/api/me`, {
    method: 'GET',
    headers: { 'content-type': 'application/json' },
    credentials: 'include'
  })
  // A 401 here ends the session through `handleUnauthorized` (the fetch
  // watcher in App.jsx calls it); keep the current state on other errors.
  if (!response.ok) return
  const data = await response.json()
  if (!data?.id) return
  // Skip identical payloads so a refresh does not re-render every subscriber.
  const current = useICCStore.getState().user
  if (JSON.stringify(current) !== JSON.stringify(data)) {
    useICCStore.getState().setUser(data)
  }
}

const accessRefresher = createCoalescedRunner(fetchCurrentUser, { interval: ACCESS_REFRESH_INTERVAL })

// Drops pending refreshes and the throttle window (logout, tests).
export function resetAccessRefresh () {
  accessRefresher.reset()
}

export default useICCStore
