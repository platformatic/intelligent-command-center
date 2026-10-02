import React, { useState, useEffect, useRef } from 'react'
import { RouterProvider } from 'react-router-dom'
import './App.css'
import CustomAuthProvider from '~/auth/CustomAuthProvider'
import {
  getUser,
  getPackageVersions
} from '~/api'

import { LoadingSpinnerV2, SplashScreen } from '@platformatic/ui-components'
import useICCStore from '~/useICCStore'
import { getRouter } from './Router'

import loadingSpinnerStyles from '~/styles/LoadingSpinnerStyles.module.css'
import commonStyles from '~/styles/CommonStyles.module.css'
import typographyStyles from '~/styles/Typography.module.css'
import styles from './App.module.css'
import callApi from './api/common'
import { installForbiddenWatcher } from './api/forbidden'

// Any 403 triggers a coalesced refresh of the grants and visible Watt lists.
// A 401 while logged in means the session may be gone: back to login.
installForbiddenWatcher(
  () => useICCStore.getState().refreshAccess(),
  globalThis,
  (_, url) => useICCStore.getState().handleUnauthorized(url)
)

export default function App () {
  const { user, setUser, isAuthenticated, setIsAuthenticated, setPackageVersions, setCurrentWindowWidth, setEnableSidebarFirstLevel, splashScreen, hideSplashScreen, setConfig } = useICCStore()
  const [innerLoading, setInnerLoading] = useState(false)
  // Created once: store changes (for example a grant refresh) must not
  // rebuild the router and reset the current route.
  const routerRef = useRef(null)

  useEffect(() => {
    async function getUserLocal () {
      setInnerLoading(true)
      try {
        const response = await getUser()
        if (response.status === 401) {
          if (!isAuthenticated) {
            setInnerLoading(false)
            if (window.location.pathname !== '/' || window.location.hash !== '') {
              window.location.href = '/'
              return
            }
            return
          }
          // logout user
          setUser({})
          setIsAuthenticated(false)
          window.location.href = '/'
        }
        const data = await response.json()
        setIsAuthenticated(true)
        if (data.username) {
          setUser(data)
        } else {
          setUser({})
          setIsAuthenticated(false)
          setInnerLoading(false)
        }
      } catch (error) {
        console.error('Error on user', error)
        setInnerLoading(false)
      }
    }
    getUserLocal()
  }, [])

  async function loadConfig () {
    try {
      const data = await callApi('', '/api/config', 'GET')
      setConfig(data)
    } catch (error) {
      console.error('Error on loadConfig', error)
    }
  }
  useEffect(() => {
    setCurrentWindowWidth(window.innerWidth)

    const handleResize = () => {
      setCurrentWindowWidth(window.innerWidth)
    }

    window.addEventListener('resize', handleResize)

    return () => {
      window.removeEventListener('resize', handleResize)
    }
  }, [])

  useEffect(() => {
    if (isAuthenticated) {
      async function loadPackageVersions () {
        try {
          const response = await getPackageVersions()
          const data = await response.json()
          if (data?.package_versions) {
            setPackageVersions(data.package_versions)
          }
          setEnableSidebarFirstLevel(true)
        } catch (error) {
          console.error('Error on loadPackageVersions', error)
        } finally {
          setInnerLoading(false)
        }
      }
      loadConfig()
      loadPackageVersions()
    }
  }, [isAuthenticated])

  if (innerLoading) {
    return (
      <LoadingSpinnerV2
        loading
        applySentences={{
          containerClassName: `${commonStyles.mediumFlexBlock} ${commonStyles.itemsCenter}`,
          sentences: [{
            style: `${typographyStyles.desktopBodySmall} ${typographyStyles.textWhite}`,
            text: 'Loading ...'
          }]
        }}
        containerClassName={loadingSpinnerStyles.loadingSpinner}
        spinnerProps={{ size: 40, thickness: 3 }}
      />
    )
  }

  // Rebuilt only when authentication changes, so loaders that ran before the
  // session was known run again with it.
  if (!routerRef.current || routerRef.current.isAuthenticated !== isAuthenticated) {
    routerRef.current = { isAuthenticated, router: getRouter() }
  }
  const { router } = routerRef.current
  return (
    <CustomAuthProvider value={{ user, setUser, isAuthenticated, setIsAuthenticated }}>
      {splashScreen.show && (
        <div className={styles.splashScreenContainer}>
          <SplashScreen
            title={splashScreen.title}
            success={splashScreen.type === 'success'}
            message={splashScreen.message}
            timeout={splashScreen.timeout}
            showDismissButton={splashScreen.showDismissButton}
            onDestroyed={() => {
              if (splashScreen.onDismiss) {
                splashScreen.onDismiss()
              }
              hideSplashScreen()
            }}
          >
            <div>{splashScreen.content}</div>
          </SplashScreen>
        </div>
      )}
      <RouterProvider router={router} />
    </CustomAuthProvider>
  )
}
