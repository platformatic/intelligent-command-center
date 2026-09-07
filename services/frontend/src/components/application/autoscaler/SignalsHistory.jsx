import React, { useEffect, useState } from 'react'
import Table from '../../common/Table'
import { getFormattedTimeAndDate } from '../../../utilities/dates'
import callApi, { callApiPaginated } from '../../../api/common'
import useICCStore from '../../../useICCStore'
import { toPercentage } from '../../../utils'
import { useNavigate } from 'react-router-dom'
import { SMALL, WHITE } from '@platformatic/ui-components/src/components/constants'
import { Icons } from '@platformatic/ui-components'

import styles from './SignalsHistory.module.css'
import { truncatePodId } from '../../../utilities/truncate'
import Paginator from '../../ui/Paginator'

export default function SignalsHistory ({ wattId, limit }) {
  const ROWS = 10
  const { config } = useICCStore()
  const [instances, setInstances] = useState([])
  const [visibleData, setVisibleData] = useState([])
  const [page, setPage] = useState(0)
  const [total, setTotal] = useState(0)
  const navigate = useNavigate()
  const algorithmVersion = config['scaler-algorithm-version']

  // The page number belongs to the previous data set: react-router can reuse
  // this component when navigating between watts, so start over rather than
  // requesting page N of a different application.
  useEffect(() => {
    setPage(0)
  }, [wattId, algorithmVersion])

  useEffect(() => {
    let cancelled = false
    async function loadInstances () {
      const instances = await callApi('control-plane', `/instances?where.applicationId.eq=${wattId}`, 'GET')
      if (!cancelled) {
        setInstances(instances)
      }
    }
    loadInstances()
    return () => { cancelled = true }
  }, [wattId])

  // Server-side pagination: one request per page, newest first. The
  // X-Total-Count header gives the full row count for the paginator, so the
  // whole history is never loaded at once. The `limit` prop caps how far back
  // one can page (the most recent `limit` rows), which also bounds the OFFSET
  // depth. The cancelled flag drops a response whose request has been
  // superseded, so a slow page cannot overwrite a newer one.
  useEffect(() => {
    let cancelled = false
    async function loadData () {
      const offset = page * ROWS
      // The last page is partial when `limit` does not divide by ROWS: asking
      // for a full page there would return rows beyond the configured cap.
      const pageSize = limit ? Math.min(ROWS, limit - offset) : ROWS
      if (pageSize <= 0) {
        setVisibleData([])
        return
      }

      const query = new URLSearchParams()
      query.set('where.applicationId.eq', wattId)
      query.set('orderby.createdAt', 'desc')
      query.set('totalCount', 'true')
      query.set('limit', pageSize)
      query.set('offset', offset)
      const endpoint = algorithmVersion === 'v2' ? '/signals' : '/alerts'

      const { items, total: serverTotal } = await callApiPaginated('scaler', `${endpoint}?${query.toString()}`)
      if (cancelled) {
        return
      }
      setVisibleData(items)
      setTotal(limit ? Math.min(serverTotal, limit) : serverTotal)
    }
    loadData()
    return () => { cancelled = true }
  }, [page, wattId, limit, algorithmVersion])
  const columns = [
    {
      label: 'Timestamp',
      key: 'createdAt',
      render: (row, value) => <span className={styles.timestamp}>{getFormattedTimeAndDate(value)}</span>
    },
    {
      label: 'Application',
      key: 'serviceId',
      render: (row, value) => {
        return <div className={styles.serviceId}>{value}</div>
      }
    },
    {
      label: 'Pod Id',
      key: 'podId',
      render: (row, value) => {
        const instance = instances.find(instance => instance.machineId === value)
        if (!instance) {
          console.warn(`Instance not found for podId: ${value}`)
          return
        }
        if (instance?.status === 'running') {
          return <div className={styles.machineId} title={instance.machineId}>{truncatePodId(instance.machineId)}</div>
        } else {
          return <div className={styles.machineId} title={instance.machineId}>{truncatePodId(instance.machineId)} <span className={styles.terminated}>(terminated)</span></div>
        }
      }
    }
  ]
  if (algorithmVersion === 'v2') {
    columns.push({
      label: 'Signal Type',
      key: 'type',
      render: (row, value) => {
        if (row.type === 'elu') {
          return (
            <div className={styles.signalType}>
              <Icons.HeartBeatIcon size={SMALL} color={WHITE} />
              ELU
            </div>
          )
        } else {
          return (
            <div className={styles.signalType}>
              <Icons.TechIcon size={SMALL} color={WHITE} />
              Heap
            </div>
          )
        }
      }
    })
    columns.push({
      label: 'Signal Value',
      key: 'value',
      render: (row, value) => {
        if (row.type === 'elu') {
          return <span className={styles.signalValue}>{toPercentage(value)} %</span>
        } else {
          return <span className={styles.signalValue}>{value} MB</span>
        }
      }
    })
  } else {
    columns.push({
      label: 'ELU',
      key: 'elu',
      render: (row, value) => `${toPercentage(value)} %`
    })
    columns.push({
      label: 'Heap',
      key: 'heapUsed',
      render: (row, value) => `${(value / 1024 / 1024).toFixed(1)} MB`
    })
  }

  columns.push({
    label: 'Scale Event',
    key: 'scaleEventId',
    render: (row, value) => {
      if (value) {
        return (
          <div
            onClick={() => {
              navigate(`/watts/${wattId}/autoscaler?tab=scaling_history&eventId=${value}`)
            }} className={styles.viewScaleEventLink}
          >View Scale Event
          </div>
        )
      } else {
        return null
      }
    }
  })
  return (
    <div className={styles.signalsHistoryContainer}>
      <Table data={visibleData} columns={columns} />
      {total > ROWS && (
        <Paginator
          pagesNumber={Math.ceil(total / ROWS)}
          onClickPage={(page) => {
            setPage(page)
          }}
          selectedPage={page}
        />
      )}
    </div>
  )
}
