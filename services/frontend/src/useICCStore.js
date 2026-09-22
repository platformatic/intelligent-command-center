import { create } from 'zustand'

const initialState = {
  termsAccepted: false,
  user: null,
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
  setOrganizationSelected: (organization) => set((state) => {
    return { ...state, organizationSelected: organization }
  }),
  setOrganizations: (data = []) => {
    set((state) => {
      return {
        ...state,
        organizations: [...data]
      }
    })
  },
  setProfile: (profile) => set((state) => {
    return { ...state, profile }
  }),
  setUser: (user) => set((state) => {
    return { ...state, user }
  }),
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
    set((state) => {
      return {
        ...state,
        config
      }
    })
  }
}))

export default useICCStore
