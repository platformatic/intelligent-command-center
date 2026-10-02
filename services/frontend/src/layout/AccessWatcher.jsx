import { useEffect, useRef } from 'react'
import { useLocation, useRevalidator } from 'react-router-dom'
import useICCStore from '~/useICCStore'
import useSubscribeToUpdates from '~/hooks/useSubscribeToUpdates'

// Keeps grants and visible Watt lists current without a new login. It asks
// the store for a (coalesced) /api/me refresh on navigation and window focus,
// and re-runs the route loaders when the refresh finds different grants.
// user-manager also signals every open browser when users, teams,
// memberships or Watt assignments change: the lists that show them reload.
export default function AccessWatcher () {
  const location = useLocation()
  const revalidator = useRevalidator()
  const refreshAccess = useICCStore((state) => state.refreshAccess)
  const accessVersion = useICCStore((state) => state.accessVersion)
  const lastVersion = useRef(accessVersion)
  const notifyAccessChanged = useICCStore((state) => state.notifyAccessChanged)
  const { lastMessage, reconnections } = useSubscribeToUpdates('access')

  // Changes made while the socket was down were missed: catch up.
  useEffect(() => {
    if (reconnections > 0) notifyAccessChanged()
  }, [reconnections])

  useEffect(() => {
    if (lastMessage === null) return
    let message
    try {
      message = JSON.parse(lastMessage.data)
    } catch {
      return
    }
    if (message.type === 'access-changed') notifyAccessChanged()
  }, [lastMessage])

  useEffect(() => {
    refreshAccess()
  }, [location.pathname])

  useEffect(() => {
    // Coming back to the window also reloads the access lists, so a page
    // that missed a live update catches up as soon as it is looked at.
    function onFocus () {
      notifyAccessChanged()
    }
    function onVisibilityChange () {
      if (document.visibilityState === 'visible') notifyAccessChanged()
    }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [])

  useEffect(() => {
    if (lastVersion.current === accessVersion) return
    if (revalidator.state !== 'idle') return
    lastVersion.current = accessVersion
    revalidator.revalidate()
  }, [accessVersion, revalidator.state])

  return null
}
