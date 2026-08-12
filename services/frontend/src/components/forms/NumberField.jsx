import React from 'react'
import TextField from './TextField'

export default function NumberField ({
  value = '',
  onChange,
  min,
  max,
  step = 1,
  placeholder = '',
  error = false,
  errorMessage = '',
  disabled = false,
  label = '',
  required = false,
  className = '',
  id = '',
  ...props
}) {
  const handleChange = (e) => {
    const numValue = e.target.value
    if (numValue === '') {
      onChange?.({ target: { value: '' } })
      return
    }
    const num = parseFloat(numValue)
    if (!isNaN(num)) {
      onChange?.({ target: { value: numValue } })
    }
  }

  return (
    <TextField
      type='number'
      value={value}
      onChange={handleChange}
      placeholder={placeholder}
      error={error}
      errorMessage={errorMessage}
      disabled={disabled}
      label={label}
      required={required}
      className={className}
      id={id}
      min={min}
      max={max}
      step={step}
      {...props}
    />
  )
}
