import React, { useEffect } from 'react'
import { useNavigate, useParams, useRouteError } from 'react-router-dom'
import ErrorComponent from './ErrorComponent'
import NoAccess from './NoAccess'
import { isAccessDenied } from '~/api/errors'
import useICCStore from '~/useICCStore'

// Route error page. A 403 (the Watt is not granted to any of the user's
// teams) renders the no-access page instead of a generic error.
export default function RouteError () {
  const error = useRouteError()
  const navigate = useNavigate()
  const params = useParams()
  const accessDenied = isAccessDenied(error)
  const markApplicationForbidden = useICCStore((state) => state.markApplicationForbidden)

  // A 403 from any loader of a Watt page: drop the Watt from the current
  // view, then refresh grants and visible Watt lists.
  useEffect(() => {
    if (accessDenied) {
      markApplicationForbidden(error?.applicationId ?? params.applicationId)
    }
  }, [accessDenied, params.applicationId])

  if (accessDenied) {
    return <NoAccess watch />
  }
  if (error instanceof Error) {
    return (
      <ErrorComponent
        message={error.message}
        title={error.message}
        error={error}
        onClickDismiss={() => {
          navigate(-1)
        }}
      />
    )
  }
  // Uncaught ReferenceError: path is not defined
  return (
    <ErrorComponent
      message={error?.message}
      title={error?.data}
      error={error?.error}
      onClickDismiss={() => {
        navigate(-1)
      }}
    />
  )
}
