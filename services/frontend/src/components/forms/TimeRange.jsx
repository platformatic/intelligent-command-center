import React, { useMemo } from 'react'
import dayjs from 'dayjs'
import SelectDropdown from './SelectDropdown'
import styles from './TimeRange.module.css'

function generateTimeOptionsFromStart (startTime, timeFormat = 'h:mm A', interval = 15) {
  if (!startTime) return []

  const options = []
  const [hours, minutes] = startTime.split(':').map(Number)
  let current = dayjs().startOf('day').hour(hours).minute(minutes).add(interval, 'minutes')
  const end = dayjs().startOf('day').add(1, 'day')

  while (current.isBefore(end) || current.isSame(end)) {
    options.push({
      value: current.format('HH:mm'),
      label: current.format(timeFormat)
    })
    current = current.add(interval, 'minutes')
  }

  return options
}

export default function TimeRange ({
  startTimeValue = '',
  onStartTimeChange,
  endTimeValue = '',
  onEndTimeChange,
  timeFormat = 'h:mm A',
  interval = 15,
  error = false,
  errorMessage = '',
  disabled = false,
  label = '',
  required = false,
  className = '',
  id = '',
  ...props
}) {
  const startTimeOptions = useMemo(() => {
    let current = dayjs().startOf('day')
    const end = dayjs().startOf('day').add(1, 'day')
    const options = []

    while (current.isBefore(end)) {
      options.push({
        value: current.format('HH:mm'),
        label: current.format(timeFormat)
      })
      current = current.add(interval, 'minutes')
    }

    return options
  }, [timeFormat, interval])

  const endTimeOptions = useMemo(() => {
    if (!startTimeValue) {
      // Show all available times when no start time is selected
      let current = dayjs().startOf('day')
      const end = dayjs().startOf('day').add(1, 'day')
      const options = []

      while (current.isBefore(end)) {
        options.push({
          value: current.format('HH:mm'),
          label: current.format(timeFormat)
        })
        current = current.add(interval, 'minutes')
      }

      return options
    }
    // Filter to only show times after start time
    return generateTimeOptionsFromStart(startTimeValue, timeFormat, interval)
  }, [startTimeValue, timeFormat, interval])

  return (
    <div className={styles.timeRangeContainer}>
      {label && (
        <label className={styles.label}>
          {label}
          {required && <span className={styles.required}> *</span>}
        </label>
      )}
      <div className={styles.selectorsWrapper}>
        <div className={styles.selectContainer}>
          <SelectDropdown
            options={startTimeOptions}
            value={startTimeValue}
            onChange={(e) => {
              onStartTimeChange?.(e.target.value)
              if (endTimeValue && dayjs(`2000-01-01 ${endTimeValue}`, 'YYYY-MM-DD HH:mm').isBefore(dayjs(`2000-01-01 ${e.target.value}`, 'YYYY-MM-DD HH:mm'))) {
                onEndTimeChange?.('')
              }
            }}
            placeholder='from'
            error={error}
            disabled={disabled}
            id={id ? `${id}-start` : ''}
          />
        </div>
        <div className={styles.separatorWrapper}>
          <span className={styles.separator}>-</span>
        </div>
        <div className={styles.selectContainer}>
          <SelectDropdown
            options={endTimeOptions}
            value={endTimeValue}
            onChange={(e) => onEndTimeChange?.(e.target.value)}
            placeholder='to'
            error={error}
            disabled={disabled || !startTimeValue}
            id={id ? `${id}-end` : ''}
          />
        </div>
      </div>
      {error && errorMessage && (
        <span className={styles.errorText}>{errorMessage}</span>
      )}
    </div>
  )
}
