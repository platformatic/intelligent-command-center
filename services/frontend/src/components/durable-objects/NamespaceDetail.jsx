import React, { useCallback, useRef, useState } from 'react'
import ExperimentalTag from '@platformatic/ui-components/src/components/ExperimentalTag'
import { useNavigate, useParams, useRouteLoaderData, useSearchParams, generatePath } from 'react-router-dom'
import * as d3 from 'd3'

import callApi from '~/api/common'
import NoDataFound from '~/components/ui/NoDataFound'
import LineChart from '~/components/metrics/LineChart'
import { DURABLE_OBJECTS_PATH } from '~/paths'
import DataNotice from './DataNotice'
import ObjectsBrowser from './ObjectsBrowser'
import SummaryBox from './SummaryBox'
import { useDurableObjects } from './useDurableObjects'
import { usePolling } from './usePolling'
import { formatBytes, formatPercent, formatRate, formatSeconds, toSeries } from './utils'

import styles from './DurableObjects.module.css'
import typographyStyles from '~/styles/Typography.module.css'

const WINDOWS = [
  { label: '15 min', minutes: 15 },
  { label: '1 hour', minutes: 60 },
  { label: '6 hours', minutes: 360 },
  { label: '24 hours', minutes: 1440 }
]

const POLL_INTERVAL = 15000

// The values of these charts are often below one, where integer labels all
// read "0": two significant digits, as plain decimals, since the SI prefixes
// read badly below one ("19m" for 0.019). Thousands and above are shortened.
const compact = (value) => (Math.abs(value) >= 1000 ? d3.format('.2~s')(value) : d3.format('.2~r')(value))

function Chart ({ title, unit, labels, points, keys, scale = 1, windowMinutes, version, colorSet = 'mem', discrete = false }) {
  const [paused, setPaused] = useState(false)
  // The chart draws once per mount, and not at all while paused: it is
  // remounted when its data changes, except while paused, when it keeps what
  // it shows
  const shown = useRef({ version, points })

  if (!paused) {
    shown.current = { version, points }
  }

  return (
    <div className={styles.chartBox}>
      <LineChart
        key={`${title}-${shown.current.version}`}
        data={toSeries(shown.current.points, keys, scale)}
        title={title}
        unit={unit}
        labels={labels}
        colorSet={colorSet}
        lowerMaxY={0}
        windowMinutes={windowMinutes}
        yTickFormat={compact}
        discrete={discrete}
        paused={paused}
        setPaused={setPaused}
      />
    </div>
  )
}

export default function NamespaceDetail () {
  const { application } = useRouteLoaderData('appRoot')
  const { namespace } = useParams()
  // The application exporting the class, when the list of the namespaces knew it
  const [searchParams] = useSearchParams()
  const service = searchParams.get('service')
  const navigate = useNavigate()
  const applicationId = application?.id

  const [windowMinutes, setWindowMinutes] = useState(60)
  const [charts, setCharts] = useState(null)
  const [version, setVersion] = useState(0)
  const [error, setError] = useState(null)
  const data = useDurableObjects(applicationId)
  const { metrics } = data
  const current = (metrics?.namespaces ?? []).find(candidate => candidate.name === namespace && (service === null || candidate.service === service))

  // isCurrent: a slower request of the window selected before must not draw under this one. A poll does not
  // supersede the request running, see usePolling.
  const load = useCallback(async (isCurrent) => {
    if (!applicationId) return

    try {
      const query = new URLSearchParams({ namespace, window: String(windowMinutes) })
      if (service) query.set('service', service)
      const answer = await callApi('metrics', `apps/${applicationId}/durable-objects/charts?${query.toString()}`, 'GET')
      if (!isCurrent()) return
      setCharts(answer)
      setVersion(value => value + 1)
      setError(null)
    } catch (err) {
      if (!isCurrent()) return
      setError(err.message)
    }
  }, [applicationId, namespace, service, windowMinutes])

  usePolling(load, POLL_INTERVAL)

  const points = charts?.points ?? []

  function renderCharts () {
    if (error) {
      return <NoDataFound fullCentered title='Error loading the metrics' subTitle={error} />
    }

    if (!charts) {
      return <p className={styles.loadingText}>Loading metrics...</p>
    }

    if (points.length === 0) {
      return <NoDataFound fullCentered title='No metrics in this window' subTitle='Nothing was collected for this namespace in the selected time window.' />
    }

    const shared = { points, windowMinutes, version }

    return (
      <div className={styles.chartsColumn}>
        <Chart {...shared} title='Calls' unit='per second' labels={['Calls', 'Errors']} keys={['calls', 'errors']} colorSet='cpu' />
        <Chart {...shared} title='Call duration' unit='ms' labels={['p50', 'p95', 'p99']} keys={['p50', 'p95', 'p99']} scale={1000} />
        <Chart {...shared} title='Objects' unit='count' labels={['Active', 'Hibernated']} keys={['active', 'hibernated']} discrete />
        <Chart {...shared} title='Storage' unit='KB' labels={['SQLite, active objects']} keys={['storageBytes']} scale={1 / 1024} />
        <Chart {...shared} title='Activations and evictions' unit='per second' labels={['Activations', 'Evictions']} keys={['activations', 'evictions']} colorSet='cpu' />
        <Chart {...shared} title='CPU time and replication' unit='ms' labels={['Event CPU p95', 'Replication p95']} keys={['cpuP95', 'replicationP95']} scale={1000} />
      </div>
    )
  }

  return (
    <div className={styles.container}>
      <span className={styles.backLink} onClick={() => navigate(generatePath(DURABLE_OBJECTS_PATH, { applicationId }))}>
        &larr; All namespaces
      </span>

      <div className={styles.header}>
        <div>
          <div className={styles.titleRow}>
            <p className={`${typographyStyles.desktopBodyLargeSemibold} ${typographyStyles.textWhite}`}>{namespace}</p>
            <ExperimentalTag />
          </div>
          <p className={styles.subtitle}>Durable Object namespace{service ? ` of the application ${service}` : ''}</p>
        </div>
        <div className={styles.windows}>
          {WINDOWS.map(option => (
            <span
              key={option.minutes}
              className={`${styles.window} ${option.minutes === windowMinutes ? styles.windowSelected : ''}`}
              onClick={() => setWindowMinutes(option.minutes)}
            >
              {option.label}
            </span>
          ))}
        </div>
      </div>

      <div className={styles.summary}>
        <SummaryBox title='Active objects' value={current?.active ?? '-'} hint={current ? `${current.hibernated} hibernated` : null} />
        <SummaryBox title='Storage' value={formatBytes(current?.storageBytes)} hint='SQLite, active objects' />
        <SummaryBox title='Calls / s' value={formatRate(current?.callsPerSecond)} hint='last 2 minutes' />
        <SummaryBox title='Errors' value={formatPercent(current?.errorRate)} hint='of the calls' />
        <SummaryBox title='p95 duration' value={formatSeconds(current?.p95)} hint='last 5 minutes' />
      </div>

      {/* Only the metrics: the deployments are not shown here */}
      <DataNotice state={{ metrics: data.metrics, metricsError: data.metricsError, metricsUpdatedAt: data.metricsUpdatedAt }} />

      {/* The objects of the class, in memory or not, from the index of Lavoratore: one pod is asked for the page */}
      <div className={styles.detail}>
        <ObjectsBrowser
          key={`${namespace}/${service ?? ''}`}
          applicationId={applicationId}
          path={applicationId ? `applications/${applicationId}/durable-objects/namespaces/${encodeURIComponent(namespace)}/objects` : null}
          query={{ service }}
          tabs
          showPod
          empty='No object of this class yet. An object is listed from its first activation.'
        />
        {renderCharts()}
      </div>
    </div>
  )
}
