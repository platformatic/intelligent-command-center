import React from 'react'
import styles from './TextField.module.css'

export default function TextField ({
  value = '',
  onChange,
  placeholder = '',
  error = false,
  errorMessage = '',
  disabled = false,
  label = '',
  required = false,
  className = '',
  id = '',
  type = 'text',
  ...props
}) {
  return (
    <div className={styles.fieldWrapper}>
      {label && (
        <label htmlFor={id} className='block text-white text-sm mb-1 font-medium'>
          {label}
          {required && <span className='text-red-500'> *</span>}
        </label>
      )}
      <input
        id={id}
        type={type}
        value={value}
        onChange={onChange}
        placeholder={placeholder}
        disabled={disabled}
        className={`${styles.textField} ${error ? styles.error : ''} ${className}`}
        {...props}
      />
      {error && errorMessage && (
        <span className='text-red-500 text-xs mt-1 block'>{errorMessage}</span>
      )}
    </div>
  )
}
