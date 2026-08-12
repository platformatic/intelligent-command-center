import React, { useState, useRef, useEffect } from 'react'
import dayjs from 'dayjs'
import { Icons } from '@platformatic/ui-components'
import styles from './DatePicker.module.css'

export default function DatePicker ({
  value = '',
  onChange,
  placeholder = 'Select a date',
  error = false,
  errorMessage = '',
  disabled = false,
  label = '',
  required = false,
  className = '',
  id = '',
  dateFormat = 'YYYY-MM-DD',
  ...props
}) {
  const [isOpen, setIsOpen] = useState(false)
  const [currentMonth, setCurrentMonth] = useState(value ? dayjs(value) : dayjs())
  const [selectedDate, setSelectedDate] = useState(value || null)
  const [calendarPosition, setCalendarPosition] = useState({ top: 0, left: 0 })
  const containerRef = useRef(null)
  const buttonRef = useRef(null)

  useEffect(() => {
    if (isOpen && buttonRef.current) {
      const rect = buttonRef.current.getBoundingClientRect()
      setCalendarPosition({
        top: rect.bottom + window.scrollY + 8,
        left: rect.left + window.scrollX
      })
    }
  }, [isOpen])

  useEffect(() => {
    const handleClickOutside = (event) => {
      if (containerRef.current && !containerRef.current.contains(event.target)) {
        handleCancel()
      }
    }

    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        handleCancel()
      }
    }

    if (isOpen) {
      document.addEventListener('mousedown', handleClickOutside)
      document.addEventListener('keydown', handleKeyDown)
      return () => {
        document.removeEventListener('mousedown', handleClickOutside)
        document.removeEventListener('keydown', handleKeyDown)
      }
    }
  }, [isOpen])

  const handlePrevMonth = () => {
    setCurrentMonth(currentMonth.subtract(1, 'month'))
  }

  const handleNextMonth = () => {
    setCurrentMonth(currentMonth.add(1, 'month'))
  }

  const handleSelectDate = (date) => {
    setSelectedDate(date.format(dateFormat))
    onChange?.({ target: { value: date.format(dateFormat) } })
    setIsOpen(false)
  }

  const handleCancel = () => {
    if (value) {
      setCurrentMonth(dayjs(value))
    }
    setIsOpen(false)
  }

  const renderCalendar = () => {
    const firstDay = currentMonth.startOf('month')
    const lastDay = currentMonth.endOf('month')
    const startDate = firstDay.startOf('week')
    const endDate = lastDay.endOf('week')

    const days = []
    let current = startDate

    while (current.isBefore(endDate) || current.isSame(endDate)) {
      days.push(current)
      current = current.add(1, 'day')
    }

    const weeks = []
    for (let i = 0; i < days.length; i += 7) {
      weeks.push(days.slice(i, i + 7))
    }

    return weeks.map((week, weekIdx) => (
      <div key={weekIdx} className={styles.weekRow}>
        {week.map((day) => {
          const isCurrentMonth = day.isSame(currentMonth, 'month')
          const isSelected = selectedDate && day.format(dateFormat) === selectedDate
          const isToday = day.isSame(dayjs(), 'day')

          return (
            <button
              key={day.format('YYYY-MM-DD')}
              type='button'
              onClick={() => handleSelectDate(day)}
              className={`${styles.dayCell} ${!isCurrentMonth ? styles.otherMonth : ''} ${isSelected ? styles.selected : ''} ${isToday && !isSelected ? styles.today : ''}`}
              disabled={!isCurrentMonth}
            >
              {day.date()}
            </button>
          )
        })}
      </div>
    ))
  }

  const displayValue = selectedDate || value

  return (
    <div ref={containerRef} className={styles.datePickerContainer}>
      {label && (
        <label htmlFor={id} className={styles.label}>
          {label}
          {required && <span className={styles.required}> *</span>}
        </label>
      )}
      <button
        ref={buttonRef}
        id={id}
        type='button'
        onClick={() => !disabled && setIsOpen(!isOpen)}
        disabled={disabled}
        className={`${styles.dateInput} ${error ? styles.error : ''} ${className}`}
        {...props}
      >
        <span className={displayValue ? styles.dateDisplay : styles.dateDisplayPlaceholder}>
          {displayValue || placeholder}
        </span>
      </button>

      {error && errorMessage && (
        <span className={styles.errorMessage}>{errorMessage}</span>
      )}

      {isOpen && (
        <div
          className={styles.calendarModal}
          style={{
            top: `${calendarPosition.top}px`,
            left: `${calendarPosition.left}px`
          }}
        >
          <div className={styles.calendarHeader}>
            <span className={styles.calendarTitle}>
              {currentMonth.format('MMMM YYYY')}
            </span>
            <div className={styles.calendarNavButtons}>
              <button
                type='button'
                onClick={handlePrevMonth}
                className={styles.calendarNavButton}
              >
                <Icons.ArrowLeftIcon color='white' size='small' />
              </button>
              <button
                type='button'
                onClick={handleNextMonth}
                className={styles.calendarNavButton}
              >
                <Icons.ArrowRightIcon color='white' size='small' />
              </button>
            </div>
          </div>

          <div className={styles.weekRow}>
            {['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'].map((day) => (
              <div key={day} className={styles.weekDayHeader}>
                {day}
              </div>
            ))}
          </div>

          {renderCalendar()}
        </div>
      )}
    </div>
  )
}
