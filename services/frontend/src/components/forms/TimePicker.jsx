import React, { useMemo } from 'react'
import dayjs from 'dayjs'
import SelectDropdown from './SelectDropdown'

function generateTimeOptions (timeFormat = 'h:mm A', interval = 15) {
  const options = []
  let current = dayjs().startOf('day')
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

export default function TimePicker ({
  value = '',
  onChange,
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
  const timeOptions = useMemo(() => generateTimeOptions(timeFormat, interval), [timeFormat, interval])

  return (
    <SelectDropdown
      options={timeOptions}
      value={value}
      onChange={(e) => onChange?.(e.target.value)}
      placeholder='Select time'
      error={error}
      errorMessage={errorMessage}
      disabled={disabled}
      label={label}
      required={required}
      id={id}
      className={className}
      {...props}
    />
  )
}
