import React from 'react'
import useICCStore from '~/useICCStore'
import NoAccess from '~/components/errors/NoAccess'

// Route guard for super-admin only pages such as Settings. The backend
// rejects the calls anyway; this avoids showing a page that cannot work.
export default function SuperAdminRoute ({ children }) {
  const superAdmin = useICCStore((state) => state.isSuperAdmin())
  if (!superAdmin) {
    return (
      <NoAccess
        title='Settings are available to super-admins only'
        message='Ask a super-admin to change users, teams or system settings. You can see your own teams and access in your profile.'
      />
    )
  }
  return children
}
