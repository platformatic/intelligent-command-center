import useICCStore from '~/useICCStore'

// Subscribed permission checks: the component re-renders when a grant
// refresh changes the answer. UI checks only; the backend enforces them.
export function useCan (permission, applicationId) {
  return useICCStore((state) => state.can(permission, applicationId))
}

export function useCanWriteApp (applicationId) {
  return useICCStore((state) => state.canWriteApp(applicationId))
}

export function useIsSuperAdmin () {
  return useICCStore((state) => state.isSuperAdmin())
}
