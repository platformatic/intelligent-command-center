import React, { useState, useMemo } from 'react'
import { RRule } from 'rrule'
import { Icons } from '@platformatic/ui-components'
import { NumberField, DatePicker, SelectDropdown } from '~/components/forms'
import styles from './CustomRecurrenceModal.module.css'

const FREQUENCIES = [
  { value: 'DAILY', label: 'Days' },
  { value: 'WEEKLY', label: 'Weeks' },
  { value: 'MONTHLY', label: 'Months' },
  { value: 'YEARLY', label: 'Years' }
]

const WEEKDAYS = [
  { key: 'MO', label: 'M' },
  { key: 'TU', label: 'T' },
  { key: 'WE', label: 'W' },
  { key: 'TH', label: 'T' },
  { key: 'FR', label: 'F' },
  { key: 'SA', label: 'S' },
  { key: 'SU', label: 'S' }
]

const END_TYPES = [
  { value: 'never', label: 'Never' },
  { value: 'on', label: 'On' },
  { value: 'after', label: 'After' }
]

export default function CustomRecurrenceModal ({ onSubmit, onCancel }) {
  const [interval, setInterval] = useState('1')
  const [frequency, setFrequency] = useState('WEEKLY')
  const [selectedDays, setSelectedDays] = useState(['MO', 'TU', 'WE', 'TH', 'FR'])
  const [endType, setEndType] = useState('never') // 'never', 'on', 'after'
  const [endDate, setEndDate] = useState('')
  const [occurrences, setOccurrences] = useState('')

  const toggleDay = (day) => {
    setSelectedDays(prev =>
      prev.includes(day)
        ? prev.filter(d => d !== day)
        : [...prev, day]
    )
  }

  const generatedRRule = useMemo(() => {
    try {
      const options = {
        freq: RRule[frequency],
        interval: parseInt(interval) || 1
      }

      if (frequency === 'WEEKLY' && selectedDays.length > 0) {
        options.byweekday = selectedDays.map(day => RRule[day])
      }

      if (endType === 'on' && endDate) {
        const date = new Date(endDate)
        options.until = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 23, 59, 59)
      } else if (endType === 'after' && occurrences) {
        options.count = parseInt(occurrences)
      }

      const rrule = new RRule(options)
      return rrule.toString()
    } catch (err) {
      return ''
    }
  }, [interval, frequency, selectedDays, endType, endDate, occurrences])

  const handleSubmit = () => {
    if (generatedRRule) {
      onSubmit(generatedRRule)
    }
  }

  return (
    <div className={styles.modal}>
      {/* Header */}
      <div className={styles.header}>
        <h2 className={styles.title}>Custom recurrence</h2>
        <button
          type='button'
          onClick={onCancel}
          className={styles.closeButton}
          aria-label='Close modal'
        >
          <Icons.CloseIcon color='white' size='small' />
        </button>
      </div>

      {/* Content */}
      <div className={styles.content}>
        {/* Repeat Every */}
        <div className={styles.section}>
          <label className={styles.label}>Repeat every</label>
          <div className={styles.repeatEveryRow}>
            <NumberField
              value={interval}
              onChange={(e) => setInterval(e.target.value)}
              min='1'
              max='999'
            />
            <SelectDropdown
              options={FREQUENCIES}
              value={frequency}
              onChange={(e) => setFrequency(e.target.value)}
              placeholder='Select frequency'
            />
          </div>
        </div>

        {/* Repeat On (only for weekly) */}
        {frequency === 'WEEKLY' && (
          <div className={styles.section}>
            <label className={styles.label}>Repeat on</label>
            <div className={styles.weekdaysGrid}>
              {WEEKDAYS.map(day => (
                <button
                  key={day.key}
                  type='button'
                  onClick={() => toggleDay(day.key)}
                  className={`${styles.weekdayButton} ${selectedDays.includes(day.key) ? styles.selected : ''}`}
                >
                  {day.label}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Ends */}
        <div className={styles.section}>
          <label className={styles.label}>Ends</label>

          <div className={styles.endTypeButtons}>
            {END_TYPES.map(type => (
              <button
                key={type.value}
                type='button'
                onClick={() => setEndType(type.value)}
                className={`${styles.endTypeButton} ${endType === type.value ? styles.selected : ''}`}
              >
                {type.label}
              </button>
            ))}
          </div>

          {endType === 'on' && (
            <div className={styles.endOptionContent}>
              <DatePicker
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                placeholder='Select date'
              />
            </div>
          )}

          {endType === 'after' && (
            <div className={styles.endOptionContent}>
              <NumberField
                value={occurrences}
                onChange={(e) => setOccurrences(e.target.value)}
                placeholder='10'
                min='1'
                max='999'
              />
            </div>
          )}
        </div>

        {/* Generated RRule Preview */}
        <div className={styles.preview}>
          <p className={styles.previewLabel}>Generated RRule:</p>
          <code className={styles.previewCode}>{generatedRRule}</code>
        </div>
      </div>

      {/* Footer */}
      <div className={styles.footer}>
        <button
          type='button'
          onClick={handleSubmit}
          className={styles.submitButton}
          disabled={!generatedRRule}
        >
          Done
        </button>
      </div>
    </div>
  )
}
