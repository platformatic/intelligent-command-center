import React, { useCallback, useEffect, useState } from 'react'
import { WHITE, TRANSPARENT, MEDIUM, BLACK_RUSSIAN } from '@platformatic/ui-components/src/components/constants'
import styles from './DeploymentsBox.module.css'
import typographyStyles from '~/styles/Typography.module.css'
import commonStyles from '~/styles/CommonStyles.module.css'
import loadingSpinnerStyles from '~/styles/LoadingSpinnerStyles.module.css'
import NoDataAvailable from '~/components/ui/NoDataAvailable'
import { BorderedBox, Button, LoadingSpinnerV2 } from '@platformatic/ui-components'
import useICCStore from '~/useICCStore'
import { getFormattedTimeAndDate } from '~/utilities/dates'
import Icons from '@platformatic/ui-components/src/components/icons'
import { getVersionRegistryByApplicationId, getApiDeploymentsHistory } from '~/api'
import { NavLink } from 'react-router-dom'
import DeploymentStatusPill from './deployments/DeploymentStatusPill'
import { truncateLabel } from '~/utilities/truncate'
import { imageTag } from '~/utilities/image'
import useSubscribeToUpdates from '~/hooks/useSubscribeToUpdates'

// Build a copy-pasteable, runnable plan: the stored `command` is
// `kubectl apply -f -` (reads the manifest from stdin), so embed each manifest as
// a heredoc -- otherwise a copied command has nothing to apply.
function buildPlanScript (steps) {
  return steps.map((s) => {
    const base = String(s.command || '').split('#')[0].trim() || 'kubectl apply -f -'
    const manifest = s.manifest ? JSON.stringify(s.manifest, null, 2) : ''
    return manifest
      ? `# ${s.kind}/${s.action}\n${base} <<'EOF'\n${manifest}\nEOF`
      : `# ${s.kind}/${s.action}\n${s.command || ''}`
  }).join('\n\n')
}

function DeploymentsBox ({
  gridClassName = '',
  application,
  selectedVersion,
  onVersionSelect
}) {
  const [innerLoading, setInnerLoading] = useState(true)
  const [showNoResult, setShowNoResult] = useState(false)
  const [disabledDeploymentHistory, setDisabledDeploymentHistory] = useState(true)
  const [versions, setVersions] = useState(
    /** @type {Array<{ id?: string, status: string, versionLabel?: string, createdAt?: string | null, namespace?: string }>} */ ([])
  )
  const [deployments, setDeployments] = useState(
    /** @type {Array<{ id: string, status: string, imageId?: string, createdAt?: string | null }>} */ ([])
  )

  const { lastMessage } = useSubscribeToUpdates('deployments')
  const { lastMessage: applicationsMessage } = useSubscribeToUpdates('applications')

  useEffect(() => {
    if (lastMessage !== null) {
      const message = JSON.parse(lastMessage.data)
      if (message.type === 'version-status-changed' &&
          message.data?.applicationId === application.id) {
        loadVersions()
      }
    }
  }, [lastMessage])

  // Plain deployment creation (no skew protection) is announced on the
  // applications topic, not the deployments one: without this the fallback
  // list stays stale until a page reload
  useEffect(() => {
    if (applicationsMessage !== null) {
      const message = JSON.parse(applicationsMessage.data)
      if (message.type === 'deployment-created' &&
          message.data?.applicationId === application.id) {
        loadVersions()
      }
    }
  }, [applicationsMessage])

  const loadVersions = useCallback(async () => {
    setInnerLoading(true)
    setShowNoResult(false)
    try {
      const versionList = await getVersionRegistryByApplicationId(application.id)
      setVersions(versionList)
      if (versionList.length > 0) {
        // Skew protection: the registry drives the box, one row per version
        setDisabledDeploymentHistory(false)
        if (!selectedVersion) {
          const active = versionList.find(v => v.status === 'active')
          onVersionSelect?.(active ?? versionList[0])
        }
      } else {
        // No skew protection: no version is ever registered, but the
        // application still has plain deployment records — show those
        const { deployments: deploymentList } = await getApiDeploymentsHistory({
          limit: 10,
          offset: 0,
          filterDeploymentsByApplicationId: application.id
        })
        setDeployments(deploymentList ?? [])
        setDisabledDeploymentHistory((deploymentList ?? []).length === 0)
        setShowNoResult((deploymentList ?? []).length === 0)
      }
    } catch (error) {
      console.error(`Error loading deployments ${error}`)
      setShowNoResult(true)
    } finally {
      setInnerLoading(false)
    }
  }, [application.id])

  useEffect(() => {
    loadVersions()
  }, [loadVersions])

  function renderContent () {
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

    if (showNoResult) { return <NoDataAvailable iconName='NoDeploymentsIcon' title='There are no deployments yet' /> }
    if (versions.length > 0) {
      return versions.map((version) => (
        <DeploymentItem
          key={version.id}
          version={version}
          applicationId={application.id}
          isSelected={selectedVersion?.id === version.id}
          onSelect={() => onVersionSelect?.(version)}
        />
      ))
    }
    return deployments.map((deployment, index) => (
      <PlainDeploymentItem key={deployment.id} deployment={deployment} isLatest={index === 0} />
    ))
  }

  return (
    <BorderedBox classes={`${styles.borderexBoxContainer} ${gridClassName}`} backgroundColor={BLACK_RUSSIAN} color={TRANSPARENT}>
      <div className={`${commonStyles.smallFlexBlock} ${commonStyles.fullWidth} ${styles.addFullHeight}`}>
        <div className={`${commonStyles.smallFlexRow} ${commonStyles.fullWidth} ${commonStyles.justifyBetween} ${styles.flexWrap}`}>
          <div className={`${commonStyles.tinyFlexRow} ${commonStyles.fullWidth}`}>
            <Icons.RocketIcon
              color={WHITE}
              size={MEDIUM}
            />
            <div className={styles.applicationName}>
              <p className={`${typographyStyles.desktopBodySemibold} ${typographyStyles.textWhite} ${typographyStyles.ellipsis}`}>Deployments</p>
            </div>
          </div>
          <div className={styles.buttonContainer}>
            <NavLink to={`/watts/${application.id}/deployment-history`}>
              <Button
                type='button'
                label='View Deployment History'
                color={WHITE}
                backgroundColor={TRANSPARENT}
                paddingClass={commonStyles.smallButtonPadding}
                textClass={typographyStyles.desktopButtonSmall}
                disabled={disabledDeploymentHistory}
              />
            </NavLink>

          </div>
        </div>
        <div className={styles.scrollableContent}>
          {renderContent()}
        </div>
      </div>
    </BorderedBox>
  )
}

const selectedClassByStatus = {
  active: styles.selectedActive,
  draining: styles.selectedDraining
}

// Non-skew applications have no version registry rows: render the plain
// control-plane deployment records instead. Read-only, no version selection
// and no lifecycle actions, since without skew protection there is nothing
// to route, drain or expire.
function PlainDeploymentItem ({ deployment, isLatest = false }) {
  const imageId = deployment.imageId ?? deployment.image_id
  // Without skew protection a deployment never leaves the 'started' status
  // (nothing demotes it), so only the newest is actually current. Show the
  // rest as 'previous' instead of every row reading LATEST; a truthful
  // terminal status (failed/stopped) is kept as-is.
  const status = (isLatest || deployment.status !== 'started')
    ? deployment.status
    : 'previous'
  return (
    <div className={styles.deploymentItem}>
      <div className={styles.deploymentItemHeader}>
        <DeploymentStatusPill status={status} />
      </div>

      <div className={styles.deploymentDetailsRow}>
        <DeploymentDetail label='Image' value={imageTag(imageId) ?? '-'} title={imageId} />
        <DeploymentDetail label='Deployed on' value={getFormattedTimeAndDate(deployment?.createdAt ?? '-')} />
      </div>
    </div>
  )
}

function DeploymentItem ({ version, applicationId, isSelected, onSelect }) {
  const { showSplashScreen, config } = useICCStore()
  const planSteps = version.plan?.steps ?? []

  function copyPlan (e) {
    e.stopPropagation()
    navigator.clipboard?.writeText(buildPlanScript(planSteps))
    showSplashScreen({
      title: 'Plan copied to clipboard',
      content: 'Paste and run it against your cluster; ICC confirms the version once its pods register.',
      type: 'success',
      timeout: 3000
    })
  }
  const isExpired = version.status === 'expired'
  const statusClass = isSelected
    ? (selectedClassByStatus[version.status] ?? styles.selectedActive)
    : ''
  const versionLabel = version.versionLabel ?? version.version_label ?? version.id ?? ''
  const autoscalerPath = config['scaler-algorithm-version'] === 'v2' ? 'autoscaler-v2' : 'autoscaler'
  const versionQuery = versionLabel ? `?versionLabel=${encodeURIComponent(versionLabel)}` : ''
  const autoscalerUrl = `/watts/${applicationId}/${autoscalerPath}${versionQuery}`

  // Lifecycle actions (expire, etc.) live in the Version Manager. This box is a
  // read-only deployment list; draining versions only offer a details link.
  function renderRightSide () {
    // Advise (skew off): no live workload to view; always offer the plan.
    if (version.status === 'pending-apply' && planSteps.length > 0) {
      return (
        <button type='button' className={styles.viewDetailsButton} onClick={copyPlan}>
          Copy Plan
        </button>
      )
    }
    // "Currently Viewing" marks the SELECTED row (the version the metrics below
    // reflect), not the active one -- clicking another row moves it.
    if (isSelected) {
      return <div className={styles.currentlyViewing}>Currently Viewing</div>
    }
    if (version.status === 'draining') {
      return (
        <div className={styles.actionsRow}>
          <NavLink to={autoscalerUrl} className={styles.viewDetailsButton}>
            View Details <Icons.ArrowLongRightIcon color={WHITE} size={MEDIUM} />
          </NavLink>
        </div>
      )
    }
  }
  return (
    <div className={`${styles.deploymentItem} ${statusClass} ${isExpired ? styles.expiredItem : ''}`} onClick={isExpired ? undefined : onSelect} role={isExpired ? undefined : 'button'} tabIndex={isExpired ? -1 : 0} onKeyDown={isExpired ? undefined : (e) => { if (e.key === 'Enter') onSelect?.() }}>
      <div className={styles.deploymentItemHeader}>
        <DeploymentStatusPill status={version.status} />
        {renderRightSide()}
      </div>

      <div className={styles.deploymentDetailsRow}>
        <DeploymentDetail label='Version' value={truncateLabel(version.versionLabel) ?? '-'} title={version.versionLabel} />
        <DeploymentDetail label='Deployed on' value={getFormattedTimeAndDate(version?.createdAt ?? '-')} />
        <DeploymentDetail label='Service Name' value={version.serviceName ?? '-'} />
      </div>
    </div>
  )
}

function DeploymentDetail ({ label, value, title = undefined }) {
  return (
    <div className={styles.detailColumn}>
      <span className={`${typographyStyles.desktopBodySmall} ${typographyStyles.textWhite} ${typographyStyles.opacity70}`}>{label}:</span>
      <span className={`${typographyStyles.desktopBodySmall} ${typographyStyles.textWhite}`} title={title}>{value}</span>
    </div>
  )
}
export default DeploymentsBox
