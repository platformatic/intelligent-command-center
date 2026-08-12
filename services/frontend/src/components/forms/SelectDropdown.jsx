import React from 'react'
import styles from './SelectDropdown.module.css'

export default function SelectDropdown ({
  options = [],
  value = '',
  onChange,
  placeholder = 'Select an option',
  error = false,
  errorMessage = '',
  disabled = false,
  label = '',
  required = false,
  className = '',
  id = '',
  ...props
}) {
  return (
    <div className={styles.selectContainer}>
      {label && (
        <label htmlFor={id} className={styles.label}>
          {label}
          {required && <span className={styles.required}> *</span>}
        </label>
      )}
      <select
        id={id}
        value={value}
        onChange={onChange}
        disabled={disabled}
        className={`${styles.selectInput} ${error ? styles.error : ''} ${className}`}
        {...props}
      >
        <option value=''>{placeholder}</option>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>

      {error && errorMessage && (
        <span className={styles.errorText}>{errorMessage}</span>
      )}
    </div>
  )
}
