import React from 'react'
import styles from './HomeContainer.module.css'
import SideBar from '~/components/ui/SideBar'
import { generatePath, Outlet, useParams, useLoaderData } from 'react-router-dom'
import useICCStore from '~/useICCStore'
import NoAccess from '~/components/errors/NoAccess'

function AutoscalerPodDetailContainer () {
  const params = useParams()
  const { application } = useLoaderData()
  const noAccess = useICCStore((state) => state.isApplicationForbidden(application?.id) || !state.can('app:read', application?.id))
  if (noAccess) {
    return <NoAccess />
  }
  return (
    <div className={styles.content}>
      <SideBar
        topItems={[
          {
            link: generatePath('/'),
            label: 'All Watts',
            iconName: 'AllAppsIcon'
          },
          {
            separator: true
          },
          {
            link: generatePath('/watts/:applicationId/autoscaler', { applicationId: application.id }),
            label: 'Overview',
            iconName: 'HorizontalPodAutoscalerIcon',
            disabled: false
          },
          // {
          //   link: generatePath('autoscaler', { applicationId: application.id }),
          //   label: 'Autoscaler',
          //   iconName: 'HorizontalPodAutoscalerIcon'
          // },
          {
            separator: true
          },
          {
            link: generatePath('/watts/:applicationId/autoscaler/:podId', { applicationId: application.id, podId: params.podId }),
            label: 'Overview',
            iconName: 'PodDetailsIcon',
            disabled: false
          },
          {
            link: generatePath('/watts/:applicationId/autoscaler/:podId/signals-history', { applicationId: application.id, podId: params.podId }),
            label: 'Signals History',
            iconName: 'PodSignalsIcon',
            disabled: false
          },
          {
            link: generatePath('/watts/:applicationId/autoscaler/:podId/applications', { applicationId: application.id, podId: params.podId }),
            label: 'Applications',
            iconName: 'PodServicesIcon',
            disabled: false
          }]}
        bottomItems={[{
          link: generatePath('settings', { applicationId: params.applicationId }),
          label: 'Settings',
          iconName: 'AppSettingsIcon',
          disabled: false
        }]}
      />
      <Outlet />
    </div>
  )
}

export default AutoscalerPodDetailContainer
