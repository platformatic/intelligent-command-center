import React, { useEffect, useState } from 'react'
import { HorizontalSeparator } from '@platformatic/ui-components'
import { MARGIN_0, OPACITY_15, WHITE } from '@platformatic/ui-components/src/components/constants'
import commonStyles from '~/styles/CommonStyles.module.css'
import typographyStyles from '~/styles/Typography.module.css'
import AccessDetails from '~/components/common/AccessDetails'
import useICCStore from '~/useICCStore'
import { getApplicationsRaw, getUserGrants } from '~/api'
import { isSuperAdmin } from '~/permissions'

// Presentational part, rendered from a GET /users/:id/grants response.
export function MyAccessView ({ grantsResponse, applicationNames = {}, error = null, loading = false }) {
  function renderBody () {
    if (loading) {
      return <p className={`${typographyStyles.desktopBodySmall} ${typographyStyles.textWhite} ${typographyStyles.opacity70}`}>Loading your teams...</p>
    }
    if (error) {
      return <p className={`${typographyStyles.desktopBodySmall} ${typographyStyles.textErrorRed}`}>Failed to load your access: {error}</p>
    }
    return (
      <>
        <AccessDetails
          grantsResponse={grantsResponse}
          applicationNames={applicationNames}
          emptyTeamsText='You are not a member of any team yet.'
        />
        {!isSuperAdmin(grantsResponse) && (
          <p className={`${typographyStyles.desktopBodySmall} ${typographyStyles.textWhite} ${typographyStyles.opacity70}`}>
            Ask a super-admin to change your teams.
          </p>
        )}
      </>
    )
  }

  return (
    <div className={`${commonStyles.mediumFlexBlock} ${commonStyles.fullWidth}`} data-testid='my-access'>
      <HorizontalSeparator color={WHITE} opacity={OPACITY_15} marginTop={MARGIN_0} marginBottom={MARGIN_0} />
      <p className={`${typographyStyles.desktopBodyLargeSemibold} ${typographyStyles.textWhite}`}>My access</p>
      {renderBody()}
    </div>
  )
}

// "My access" on the Profile page: the user's teams, membership roles and the
// resulting effective access. Read-only; reloads when the grants change.
export default function MyAccess () {
  const userId = useICCStore((state) => state.user?.id)
  const accessVersion = useICCStore((state) => state.accessVersion)
  const [grantsResponse, setGrantsResponse] = useState(null)
  const [applicationNames, setApplicationNames] = useState({})
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)

  useEffect(() => {
    let cancelled = false
    async function load () {
      try {
        const [grants, applications] = await Promise.all([
          getUserGrants(userId),
          // Visible Watts only: names for the Watt-specific grants.
          getApplicationsRaw().catch(() => [])
        ])
        if (cancelled) return
        const names = {}
        for (const application of applications ?? []) {
          names[application.id] = application.name
        }
        setApplicationNames(names)
        setGrantsResponse(grants)
        setError(null)
      } catch (err) {
        if (!cancelled) setError(err.message)
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    if (userId) load()
    return () => { cancelled = true }
  }, [userId, accessVersion])

  return <MyAccessView grantsResponse={grantsResponse} applicationNames={applicationNames} error={error} loading={loading} />
}
