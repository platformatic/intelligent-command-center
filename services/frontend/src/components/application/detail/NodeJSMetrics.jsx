import React, { useEffect, useState } from 'react'
import { WHITE, MEDIUM, BLACK_RUSSIAN, TRANSPARENT, RICH_BLACK } from '@platformatic/ui-components/src/components/constants'
import styles from './NodeJSMetrics.module.css'
import typographyStyles from '~/styles/Typography.module.css'
import commonStyles from '~/styles/CommonStyles.module.css'
import { BorderedBox } from '@platformatic/ui-components'
import Icons from '@platformatic/ui-components/src/components/icons'
import NodeJSMetric from './NodeJSMetric'
import { REFRESH_INTERVAL_METRICS } from '~/ui-constants'
import { getApiMetricsForApplication } from '../../../api'

function NodeJSMetrics ({
  gridClassName = '',
  application,
  versionLabel = null,
  provider = 'k8s'
}) {
  const [initialLoading, setInitialLoading] = useState(true)
  const [allData, setAllData] = useState({})

  useEffect(() => {
    setInitialLoading(true)
    setAllData({})
    let requestController = null

    async function loadMetrics () {
      requestController?.abort()
      requestController = new AbortController()
      const loaded = await loadNodeJSMetrics(requestController.signal)
      if (loaded) {
        setInitialLoading(false)
      }
    }

    loadMetrics()
    const intervalId = setInterval(loadMetrics, REFRESH_INTERVAL_METRICS)

    return () => {
      clearInterval(intervalId)
      requestController?.abort()
    }
  }, [application.id, versionLabel])

  async function loadNodeJSMetrics (signal) {
    try {
      const allData = {}
      const [mem, cpu, latency] = await Promise.all([
        getApiMetricsForApplication(application.id, 'mem', versionLabel, signal),
        getApiMetricsForApplication(application.id, 'cpu', versionLabel, signal),
        getApiMetricsForApplication(application.id, 'latency', versionLabel, signal)
      ])
      if (mem.ok) {
        allData.dataMem = await mem.json()
      }
      if (cpu.ok) {
        allData.dataCpu = await cpu.json()
      }
      if (latency.ok) {
        allData.dataLatency = await latency.json()
      }
      if (signal.aborted) return false
      setAllData(allData)
      return true
    } catch (error) {
      if (error.name !== 'AbortError') {
        console.error(`Error on loadMetrics ${error}`)
      }
      return false
    }
  }

  const isEcs = provider === 'ecs'
  // process_cpu_percent_usage is intentionally not used as an ECS fallback: it
  // is based on os.cpus() and can report host-wide rather than task CPU. Until
  // ECS task/container CPU is collected, show only the provider-neutral ELU.
  const cpuOptions = isEcs
    ? [{ label: 'ELU', internalKey: 'eventLoop', unit: '%' }]
    : [
        { label: 'CPU', internalKey: 'cpu', unit: '%' },
        { label: 'ELU', internalKey: 'eventLoop', unit: '%' }
      ]

  return (
    <BorderedBox classes={`${styles.borderexBoxContainer} ${gridClassName}`} backgroundColor={BLACK_RUSSIAN} color={TRANSPARENT}>
      <div className={`${commonStyles.smallFlexBlock} ${commonStyles.fullWidth}`}>
        <div className={`${commonStyles.smallFlexRow} ${commonStyles.fullWidth} ${commonStyles.justifyBetween}`}>
          <div className={`${commonStyles.tinyFlexRow} ${commonStyles.fullWidth} ${commonStyles.justifyBetween}`}>
            <div className={commonStyles.tinyFlexRow}>
              <Icons.NodeJSMetricsIcon
                color={WHITE}
                size={MEDIUM}
              />
              <div>
                <p className={`${typographyStyles.desktopBodySemibold} ${typographyStyles.textWhite}`}>NodeJS Metrics</p>
              </div>
            </div>
          </div>
        </div>

        <div className={styles.metricsContainer}>
          <NodeJSMetric
            title='Memory'
            unit='(GB)'
            metricURL='mem'
            dataValues={allData.dataMem}
            initialLoading={initialLoading}
            options={[{
              label: 'RSS',
              internalKey: 'rss',
              unit: 'GB'
            }, {
              label: 'Total Heap',
              internalKey: 'totalHeap',
              unit: 'GB'
            }, {
              label: 'Heap Used',
              internalKey: 'usedHeap',
              unit: 'GB'
            }]}
            backgroundColor={RICH_BLACK}
          />
          <NodeJSMetric
            title={isEcs ? 'ELU Average' : 'CPU & ELU Average'}
            metricURL='cpu'
            dataValues={allData.dataCpu}
            initialLoading={initialLoading}
            unit='(%)'
            options={cpuOptions}
            backgroundColor={RICH_BLACK}
          />
          <NodeJSMetric
            title='Entrypoint Latency'
            metricURL='latency'
            dataValues={allData.dataLatency}
            initialLoading={initialLoading}
            unit='(ms)'
            options={[{
              label: 'P90',
              internalKey: 'p90',
              unit: 'ms'
            }, {
              label: 'P95',
              internalKey: 'p95',
              unit: 'ms'
            }, {
              label: 'P99',
              internalKey: 'p99',
              unit: 'ms'
            }]}
            backgroundColor={RICH_BLACK}
          />
        </div>
      </div>
    </BorderedBox>
  )
}

export default NodeJSMetrics
