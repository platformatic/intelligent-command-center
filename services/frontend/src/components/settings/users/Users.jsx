import React, { useEffect, useMemo, useState } from 'react'
import { WHITE, RICH_BLACK, DULLS_BACKGROUND_COLOR, TRANSPARENT, MODAL_POPUP_V2, MEDIUM, BLACK_RUSSIAN } from '@platformatic/ui-components/src/components/constants'
import typographyStyles from '~/styles/Typography.module.css'
import commonStyles from '~/styles/CommonStyles.module.css'
import styles from './Users.module.css'
import teamsStyles from '~/components/settings/teams/Teams.module.css'
import Icons from '@platformatic/ui-components/src/components/icons'
import { BorderedBox, Button, Modal, SearchBarV2 } from '@platformatic/ui-components'
import Forms from '@platformatic/ui-components/src/components/forms'
import TableUsers from './TableUsers'
import RemoveUser from './RemoveUser'
import InviteUser from './InviteUser'
import UserAccessPanel from './UserAccessPanel'
import {
  callApiRemoveUser,
  getApplicationsRaw,
  getTeams,
  getUsersGrantsSummary
} from '~/api'
import useICCStore from '~/useICCStore'
import { retryOnce } from '~/utilities/retry'
import { countSuperAdmins, userStatus } from '~/permissions'

const STATUS_OPTIONS = [
  { label: 'All statuses', value: 'all' },
  { label: 'Active', value: 'Active' },
  { label: 'Pending', value: 'Pending' }
]

export function filterUsers (users, search, status) {
  const query = (search ?? '').trim().toLowerCase()
  const out = []
  for (const user of users) {
    if (status && status !== 'all' && userStatus(user) !== status) continue
    if (query) {
      const haystack = `${user.username ?? ''} ${user.email ?? ''}`.toLowerCase()
      if (!haystack.includes(query)) continue
    }
    out.push(user)
  }
  return out
}

// Settings > Users, super-admin only (the Settings route is guarded).
function Users () {
  const showSplashScreen = useICCStore((state) => state.showSplashScreen)
  const loggedUser = useICCStore((state) => state.user)
  const config = useICCStore((state) => state.config)
  // Bumped when anyone changes users, teams or memberships (see AccessWatcher).
  const accessVersion = useICCStore((state) => state.accessVersion)
  const refreshAccess = useICCStore((state) => state.refreshAccess)
  const [users, setUsers] = useState([])
  const [teams, setTeams] = useState([])
  const [applicationNames, setApplicationNames] = useState({})
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('all')
  const [selectedUser, setSelectedUser] = useState(null)
  const [userToRemove, setUserToRemove] = useState(null)
  const [showModalInviteUser, setShowModalInviteUser] = useState(false)

  const canInvite = Boolean(config['invite-users'])
  const superAdminCount = countSuperAdmins(users)
  const filteredUsers = useMemo(() => filterUsers(users, search, status), [users, search, status])

  async function loadUsers () {
    try {
      const summaries = await retryOnce(() => getUsersGrantsSummary())
      setUsers(summaries)
      // Keep the open access panel in sync with the refreshed row.
      setSelectedUser(current => current ? (summaries.find(u => u.id === current.id) ?? null) : null)
    } catch (error) {
      console.error(`Error on loadUsers ${error}`)
      showSplashScreen({
        title: 'Error',
        message: `Failed to load users: ${error.message}`,
        type: 'error'
      })
    } finally {
      setLoading(false)
    }
  }

  async function loadTeamsAndWatts () {
    try {
      const [teamList, applications] = await Promise.all([
        getTeams(),
        getApplicationsRaw().catch(() => [])
      ])
      setTeams(teamList)
      const names = {}
      for (const application of applications ?? []) names[application.id] = application.name
      setApplicationNames(names)
    } catch (error) {
      console.error(`Error on loadTeams ${error}`)
    }
  }

  useEffect(() => {
    loadUsers()
    loadTeamsAndWatts()
  }, [accessVersion])

  async function handleModalConfirmRemoveUser () {
    try {
      const res = await callApiRemoveUser(userToRemove.id)
      if (res.ok) {
        showSplashScreen({
          title: 'User removed',
          message: 'You removed the user successfully.',
          type: 'success'
        })
      } else {
        const body = await res.json().catch(() => ({}))
        showSplashScreen({
          title: 'Error',
          message: `Failed to remove user: ${body.message ?? res.statusText}`,
          type: 'error'
        })
      }
    } catch (error) {
      console.error(`Error on callApiRemoveUser ${error}`)
      showSplashScreen({
        title: 'Error',
        message: `Failed to remove user: ${error.message}`,
        type: 'error'
      })
    } finally {
      setUserToRemove(null)
      loadUsers()
    }
  }

  return (
    <>
      <BorderedBox color={TRANSPARENT} backgroundColor={BLACK_RUSSIAN}>
        <div className={styles.container}>
          <div className={styles.header}>
            <div className={styles.headerTitle}>
              <Icons.UserIcon color={WHITE} size={MEDIUM} />
              <p className={`${typographyStyles.desktopBodyLargeSemibold} ${typographyStyles.textWhite}`}>Users</p>
              {users.length > 0 && <span className={`${typographyStyles.desktopBodySmallest} ${typographyStyles.textWhite} ${typographyStyles.opacity70}`}>({users.length} user{users.length > 1 ? 's' : ''})</span>}
            </div>
          </div>
          {canInvite && (
            <Button
              label='Invite users'
              onClick={() => setShowModalInviteUser(true)}
              color={RICH_BLACK}
              backgroundColor={WHITE}
              hoverEffect={DULLS_BACKGROUND_COLOR}
              paddingClass={commonStyles.smallButtonPadding}
              textClass={typographyStyles.desktopButtonSmall}
              platformaticIcon={{ iconName: 'AddUserIcon', color: RICH_BLACK }}
              bordered={false}
            />
          )}
        </div>

        <div className={teamsStyles.toolbar}>
          <div className={teamsStyles.search}>
            <SearchBarV2
              placeholder='Search name or email'
              onClear={() => setSearch('')}
              onChange={(value) => setSearch(value)}
              inputTextClassName={`${typographyStyles.desktopBodySmall} ${typographyStyles.textWhite}`}
            />
          </div>
          <Forms.Select
            options={STATUS_OPTIONS}
            value={STATUS_OPTIONS.find(option => option.value === status)?.label}
            onSelect={(event) => setStatus(event.detail.value)}
            backgroundColor={RICH_BLACK}
            borderColor={WHITE}
            mainColor={WHITE}
            borderListColor={WHITE}
            optionsBorderedBottom={false}
            defaultOptionsClassName={typographyStyles.desktopButtonSmall}
            inputTextClassName={`${typographyStyles.desktopButtonSmall} ${typographyStyles.textWhite}`}
            handleClickOutside
          />
        </div>

        <TableUsers
          users={filteredUsers}
          loading={loading}
          loggedUser={loggedUser}
          superAdminCount={superAdminCount}
          canInvite={canInvite}
          onClickAddUser={() => setShowModalInviteUser(true)}
          onClickOpen={(user) => setSelectedUser(user)}
          onClickRemove={(user) => setUserToRemove(user)}
        />
      </BorderedBox>
      {selectedUser && (
        <Modal
          key='ModalUserAccess'
          setIsOpen={() => setSelectedUser(null)}
          title='User access'
          titleClassName={`${typographyStyles.desktopBodyLargeSemibold} ${typographyStyles.textWhite}`}
          layout={MODAL_POPUP_V2}
          size={MEDIUM}
          permanent
        >
          <UserAccessPanel
            key={selectedUser.id}
            user={selectedUser}
            loggedUser={loggedUser}
            superAdminCount={superAdminCount}
            teams={teams}
            applicationNames={applicationNames}
            onChanged={() => {
              loadUsers()
              loadTeamsAndWatts()
            }}
            onRemoved={() => {
              setSelectedUser(null)
              showSplashScreen({ title: 'User removed', message: 'You removed the user successfully.', type: 'success' })
            }}
          />
        </Modal>
      )}
      {userToRemove && (
        <Modal
          key='ModalRemoveUser'
          setIsOpen={() => setUserToRemove(null)}
          title='Remove user'
          titleClassName={`${typographyStyles.desktopBodyLargeSemibold} ${typographyStyles.textWhite}`}
          layout={MODAL_POPUP_V2}
          permanent
        >
          <RemoveUser
            username={userToRemove.username}
            email={userToRemove.email}
            onClickCancel={() => setUserToRemove(null)}
            onClickConfirm={() => handleModalConfirmRemoveUser()}
          />
        </Modal>
      )}
      {showModalInviteUser && (
        <Modal
          key='ModalInviteUser'
          setIsOpen={() => setShowModalInviteUser(false)}
          title='Invite users'
          titleClassName={`${typographyStyles.desktopBodyLargeSemibold} ${typographyStyles.textWhite}`}
          layout={MODAL_POPUP_V2}
          size={MEDIUM}
          permanent
        >
          <InviteUser
            teams={teams}
            onClickCancel={() => setShowModalInviteUser(false)}
            onDone={(changed) => {
              setShowModalInviteUser(false)
              if (changed) {
                loadUsers()
                loadTeamsAndWatts()
                refreshAccess()
              }
            }}
          />
        </Modal>
      )}
    </>
  )
}

export default Users
