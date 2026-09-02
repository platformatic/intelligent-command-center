import React, { useEffect, useState, useRef } from 'react'
import { useLoaderData, useNavigate, generatePath, useRouteLoaderData } from 'react-router-dom'
import Paginator from '~/components/ui/Paginator'
import { DULLS_BACKGROUND_COLOR, MEDIUM, RICH_BLACK, SMALL, WHITE } from '@platformatic/ui-components/src/components/constants'
import { Button, Tooltip } from '@platformatic/ui-components'
import Icons from '@platformatic/ui-components/src/components/icons'

import styles from './Flamegraphs.module.css'
import typographyStyles from '~/styles/Typography.module.css'
import commonStyles from '~/styles/CommonStyles.module.css'
import tooltipStyles from '~/styles/TooltipStyles.module.css'

import { REFRESH_INTERVAL } from '~/ui-constants'

import { getFormattedTimeAndDate } from '~/utilities/dates'
import { unitSingularCap, unitPluralCap } from '~/components/application/autoscaler/v2/unitLabel'
import dayjs from 'dayjs'
import callApi from '~/api/common'
import { getProfilingStates, getLivePods, setPodProfiling, requestProfile } from '~/api/flamegraphs'
import {
  deriveProfilingStatus,
  groupProfilingStatesByPod,
  isProfilingEnabled,
  PROFILING_STATUS,
  PROFILING_STATUS_LABELS
} from './profilingStatus'
import useSubscribeToUpdates from '~/hooks/useSubscribeToUpdates'
import ExperimentalTag from '@platformatic/ui-components/src/components/ExperimentalTag'
import useRefreshData from '~/hooks/useRefreshData'

export const PAGE_SIZE = 10

export default function Flamegraphs () {
  const { flamegraphs, total: initialTotal, pods: initialPods, profilingStates: initialProfilingStates } = useLoaderData()
  const [currentFlamegraphs, setCurrentFlamegraphs] = useState(flamegraphs)
  const [totalFlamegraphs, setTotalFlamegraphs] = useState(initialTotal)
  const [currentPage, setCurrentPage] = useState(0)
  const currentPageRef = useRef(0)
  const { application } = useRouteLoaderData('appRoot')
  const [rows, setRows] = useState([])
  const [scaleEventId] = useState(null) // TODO: add setScaleEventId function when needed.
  const [pods, setPods] = useState(initialPods ?? [])
  const [profilingStates, setProfilingStates] = useState(initialProfilingStates ?? { states: [], desired: [] })
  const [togglingPods, setTogglingPods] = useState({})
  const { lastMessage } = useSubscribeToUpdates('flamegraphs')

  useEffect(() => {
    if (lastMessage !== null) {
      const message = JSON.parse(lastMessage.data)
      if (message.type === 'profiling-state-changed' || message.type === 'profiling-state-requested') {
        refreshProfilingStates()
        return
      }
      if (message.type === 'flamegraph-created') {
        setTotalFlamegraphs(prev => prev + 1)
        // Refetch the first page instead of appending: the server keeps the
        // page capped at PAGE_SIZE, ordered, and with the alert grouping.
        // Debounced, since one collection produces a burst of events.
        if (currentPageRef.current === 0) {
          scheduleFlamegraphsRefresh()
        }
      }
    }
  }, [lastMessage])

  const flamegraphsRefreshTimeoutRef = useRef(null)

  function scheduleFlamegraphsRefresh () {
    if (flamegraphsRefreshTimeoutRef.current) {
      return
    }
    flamegraphsRefreshTimeoutRef.current = setTimeout(() => {
      flamegraphsRefreshTimeoutRef.current = null
      refreshFlamegraphs()
    }, 500)
  }

  // Cleanup timeouts on unmount
  useEffect(() => {
    return () => {
      if (flamegraphsRefreshTimeoutRef.current) {
        clearTimeout(flamegraphsRefreshTimeoutRef.current)
      }
    }
  }, [])

  useRefreshData(REFRESH_INTERVAL, refreshAll)

  async function refreshAll () {
    await Promise.all([refreshFlamegraphs(), refreshProfilingData()])
  }

  async function refreshProfilingStates () {
    try {
      const states = await getProfilingStates(application.id)
      setProfilingStates(states)
    } catch (error) {
      console.error(error)
    }
  }

  async function refreshProfilingData () {
    try {
      const [states, livePods] = await Promise.all([
        getProfilingStates(application.id),
        getLivePods(application.id)
      ])
      setProfilingStates(states)
      setPods(livePods)
    } catch (error) {
      console.error(error)
    }
  }

  useEffect(() => {
    if (currentFlamegraphs.length > 0) {
      // TODO:  get all the scale events id for the current flamegraphs
      // setScaleEventId(currentFlamegraphs[0].alertId)
    }
  }, [currentFlamegraphs])

  function getFlamegraphsForRow (row) {
    const [date, alertId] = row.split('|')
    return currentFlamegraphs.filter((flamegraph) => {
      if (alertId) {
        return flamegraph.alertId === alertId && dayjs(flamegraph.createdAt).format('YYYY-MM-DD HH:mm:ss') === date
      }
      return dayjs(flamegraph.createdAt).format('YYYY-MM-DD HH:mm:ss') === date
    })
  }

  useEffect(() => {
    if (currentFlamegraphs.length === 0) {
      return
    }
    const tempRows = []
    currentFlamegraphs.forEach((fg) => {
      const fgDate = dayjs(fg.createdAt).format('YYYY-MM-DD HH:mm:ss')
      if (fg.alertId) {
        const id = `${fgDate}|${fg.alertId}`
        if (!tempRows.includes(id)) {
          tempRows.push(id)
        }
      } else {
        if (!tempRows.includes(fgDate)) {
          tempRows.push(fgDate)
        }
      }
    })
    // order temprows by date, newest first
    tempRows.sort().reverse()
    setRows(tempRows)
  }, [currentFlamegraphs])

  async function refreshFlamegraphs () {
    const offset = currentPageRef.current * PAGE_SIZE
    const flamegraphsQuery = `applicationId=${application.id}&limit=${PAGE_SIZE}&offset=${offset}`
    const alertsQuery = `where.applicationId.eq=${application.id}`
    const [result, alerts] = await Promise.all([
      callApi('scaler', `flamegraphs?${flamegraphsQuery}`, 'GET'),
      callApi('scaler', `alerts?${alertsQuery}`, 'GET')
    ])

    // Build a map of flamegraphId -> array of alertIds (one flamegraph can have multiple alerts)
    const flamegraphToAlerts = {}
    if (Array.isArray(alerts)) {
      for (const alert of alerts) {
        if (alert.flamegraphId) {
          if (!flamegraphToAlerts[alert.flamegraphId]) {
            flamegraphToAlerts[alert.flamegraphId] = []
          }
          flamegraphToAlerts[alert.flamegraphId].push(alert.id)
        }
      }
    }

    // Create flamegraph entries - duplicate flamegraphs for each related alert
    const flamegraphsWithAlerts = []
    const flamegraphsList = result?.flamegraphs ?? []
    for (const fg of flamegraphsList) {
      const alertIds = flamegraphToAlerts[fg.id]
      if (alertIds && alertIds.length > 0) {
        // Create one entry per alert
        for (const alertId of alertIds) {
          flamegraphsWithAlerts.push({ ...fg, alertId })
        }
      } else {
        // No alerts - add without alertId
        flamegraphsWithAlerts.push({ ...fg, alertId: null })
      }
    }

    setCurrentFlamegraphs(flamegraphsWithAlerts)
    if (result?.total !== undefined) {
      setTotalFlamegraphs(result.total)
    }
  }

  async function handlePageChange (page) {
    currentPageRef.current = page
    setCurrentPage(page)
    await refreshFlamegraphs()
  }

  async function toggleProfiling (podId) {
    const grouped = groupProfilingStatesByPod(profilingStates)
    const podData = grouped[podId] ?? { states: [], desired: null }
    const nextEnabled = !isProfilingEnabled(podData.states, podData.desired)

    setTogglingPods(prev => ({ ...prev, [podId]: true }))
    // Optimistic: record the desired state locally so the row shows pending
    // until the pod reports the new state
    setProfilingStates(prev => ({
      states: prev.states,
      desired: [
        ...prev.desired.filter(desired => desired.podId !== podId),
        { podId, enabled: nextEnabled, types: ['cpu', 'heap'] }
      ]
    }))

    try {
      await setPodProfiling(application.id, podId, nextEnabled)
    } catch (error) {
      console.error(error)
      setProfilingStates(prev => ({
        states: prev.states,
        desired: prev.desired.filter(desired => desired.podId !== podId)
      }))
      window.alert(`Could not ${nextEnabled ? 'activate' : 'deactivate'} profiling on ${unitSingularCap.toLowerCase()} ${podId}`)
    } finally {
      setTogglingPods(prev => ({ ...prev, [podId]: false }))
    }
  }

  async function collectPodProfile (podId, type) {
    const serviceIds = application.state.services.map(service => service.id)
    try {
      const res = await requestProfile(application.id, serviceIds, type, podId)
      if (!res?.success) {
        throw new Error('Profile not collected')
      }
    } catch (error) {
      console.error(error)
      window.alert(`Could not collect the ${type === 'heap' ? 'Heap' : 'CPU'} profile from ${unitSingularCap.toLowerCase()} ${podId}`)
    }
  }

  function renderPodRow (pod, groupedStates) {
    // The control-plane instance identifies the replica as machineId (pod in
    // K8s, task in ECS); the profiling states are keyed by the same id
    const machineId = pod.machineId
    const podData = groupedStates[machineId] ?? { states: [], desired: null }
    const status = deriveProfilingStatus(podData.states, podData.desired)
    const enabled = isProfilingEnabled(podData.states, podData.desired)

    const statusClasses = {
      [PROFILING_STATUS.ACTIVE]: styles.statusActive,
      [PROFILING_STATUS.IDLE]: styles.statusIdle,
      [PROFILING_STATUS.OVERLOADED]: styles.statusOverloaded,
      [PROFILING_STATUS.PARTIAL]: styles.statusPartial,
      [PROFILING_STATUS.OFF]: styles.statusOff,
      [PROFILING_STATUS.PENDING]: styles.statusPending,
      [PROFILING_STATUS.UNKNOWN]: styles.statusUnknown,
      [PROFILING_STATUS.UNSUPPORTED]: styles.statusUnsupported
    }

    return (
      <div key={machineId} className={styles.podRow}>
        <div className={styles.podInfo}>
          <span className={styles.podId}>{machineId}</span>
          <span className={`${styles.podStatus} ${statusClasses[status]}`}>
            {PROFILING_STATUS_LABELS[status]}
          </span>
        </div>
        <div className={styles.podActions}>
          <Button
            textClass={typographyStyles.desktopButtonSmall}
            paddingClass={commonStyles.smallButtonPadding}
            label='Get CPU profile'
            onClick={() => collectPodProfile(machineId, 'cpu')}
            disabled={!enabled || status === PROFILING_STATUS.UNSUPPORTED}
            color={WHITE}
            backgroundColor={RICH_BLACK}
            hoverEffect={DULLS_BACKGROUND_COLOR}
          />
          <Button
            textClass={typographyStyles.desktopButtonSmall}
            paddingClass={commonStyles.smallButtonPadding}
            label='Get Heap profile'
            onClick={() => collectPodProfile(machineId, 'heap')}
            disabled={!enabled || status === PROFILING_STATUS.UNSUPPORTED}
            color={WHITE}
            backgroundColor={RICH_BLACK}
            hoverEffect={DULLS_BACKGROUND_COLOR}
          />
          <Button
            textClass={typographyStyles.desktopButtonSmall}
            paddingClass={commonStyles.smallButtonPadding}
            label={enabled ? 'Deactivate profiling' : 'Activate profiling'}
            onClick={() => toggleProfiling(machineId)}
            disabled={togglingPods[machineId] === true || status === PROFILING_STATUS.UNSUPPORTED}
            color={WHITE}
            backgroundColor={RICH_BLACK}
            hoverEffect={DULLS_BACKGROUND_COLOR}
          />
        </div>
      </div>
    )
  }

  const groupedProfilingStates = groupProfilingStatesByPod(profilingStates)

  function renderRow (row) {
    const [date, alertId] = row.split('|')
    const flamegraphs = getFlamegraphsForRow(row)
    return (
      <div key={row} className={styles.flamegraphItem}>
        <FlamegraphRow
          key={row}
          date={date}
          flamegraphs={flamegraphs}
          application={application}
          alertId={alertId}
          scaleEventId={scaleEventId}
        />
      </div>
    )
  }

  return (
    <div className={styles.container}>
      <div className={styles.header}>
        <div className={`${commonStyles.tinyFlexRow} ${commonStyles.itemsCenter}`}>
          <Icons.FlamegraphsIcon color={WHITE} size={MEDIUM} />
          <h1 className={typographyStyles.desktopBodyLargeSemibold}>Flamegraphs</h1>
          <ExperimentalTag />
        </div>

      </div>
      {pods.length > 0 && (
        <div className={styles.podsSection}>
          <div className={styles.podsSectionTitle}>
            <h2 className={typographyStyles.desktopBodySemibold}>{unitPluralCap}</h2>
            <Tooltip
              tooltipClassName={tooltipStyles.tooltipDarkStyle}
              content={(<span>The profiler runs while the ELU is between the profiling threshold and the overload cutoff: <br />Idle means paused for lack of load, Overloaded means paused because the {unitSingularCap.toLowerCase()} is saturated — <br />and a preserved profile of what saturated it can still be collected.</span>)}
              offset={40}
              direction='right'
              immediateActive={false}
            >
              <Icons.InfoCircleIcon color={WHITE} size={MEDIUM} />
            </Tooltip>
          </div>
          {pods.map((pod) => renderPodRow(pod, groupedProfilingStates))}
          <span className={styles.podHelper}>
            Deactivating profiling on a {unitSingularCap.toLowerCase()} also stops its automatic and
            alert-triggered flamegraphs. A restarted {unitSingularCap.toLowerCase()} reverts to its
            default profiling configuration.
          </span>
        </div>
      )}
      <div className={styles.flamegraphsContainer}>
        {rows.map((row) => renderRow(row))}
      </div>
      {Math.ceil(totalFlamegraphs / PAGE_SIZE) > 1 && (
        <Paginator
          pagesNumber={Math.ceil(totalFlamegraphs / PAGE_SIZE)}
          selectedPage={currentPage}
          onClickPage={handlePageChange}
        />
      )}
    </div>
  )
}

function FlamegraphRow ({ date, flamegraphs, application, alertId = null, scaleEventId = null }) {
  const [expanded, setExpanded] = useState(false)
  const navigate = useNavigate()

  const rowIcon = alertId
    ? <Icons.GearAlertIcon color={WHITE} size={MEDIUM} />
    : <Icons.GearUserIcon color={WHITE} size={MEDIUM} />

  return (
    <div className={styles.row} onClick={() => setExpanded(!expanded)}>
      <div className={styles.rowHeader}>
        <div>
          {rowIcon}
          <div className={styles.date}>{getFormattedTimeAndDate(date)}</div>
          {scaleEventId && (
            <div className={styles.link}>View Scaling Event</div>
          )}
        </div>
        <div>
          {expanded && (
            <Icons.ArrowDownIcon color={WHITE} size={MEDIUM} />
          )}
          {!expanded && (
            <Icons.ArrowRightIcon color={WHITE} size={MEDIUM} />
          )}
        </div>
      </div>
      {expanded && (
        <div className={styles.expandedContent}>
          <div>
            {flamegraphs.map((fg) => (
              <div key={fg.id} className={styles.flamegraph}>
                <div key={fg.id} className={styles.flamegraphDetails}>
                  <div>
                    <span className={styles.label}>Application:</span>
                    <div className={styles.value}>{fg.serviceId}</div>
                  </div>
                  <div className={styles.separator}>|</div>
                  <div>
                    <span className={styles.label}>{unitSingularCap} ID:</span>
                    <div className={styles.value}>{fg.podId}</div>
                  </div>
                  <div className={styles.separator}>|</div>
                  <div>
                    <span className={styles.label}>Type:</span>
                    <div className={styles.value}>{fg.type || 'cpu'}</div>
                  </div>
                </div>
                <div
                  className={styles.flamegraphLink} onClick={(e) => {
                    e.stopPropagation()
                    const newPath = generatePath('/watts/:applicationId/flamegraphs/:flamegraphId', {
                      applicationId: application.id,
                      flamegraphId: fg.id
                    })
                    navigate(newPath)
                  }}
                >
                  View Flamegraph <Icons.InternalLinkIcon
                    color={WHITE} size={SMALL}
                                  />
                </div>
              </div>

            ))}
          </div>
        </div>
      )}
    </div>
  )
}
