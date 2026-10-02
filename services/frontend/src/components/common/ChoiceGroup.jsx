import React from 'react'
import styles from './ChoiceGroup.module.css'

// A radio group for the dark theme. The library RadioGroup is styled for light
// backgrounds (dark labels, small hit area); here each option is a bordered
// row where the whole label is clickable and the selection is highlighted.
export default function ChoiceGroup ({ name, value, options = [], onChange = () => {}, disabled = false }) {
  return (
    <div className={styles.group} role='radiogroup'>
      {options.map((option) => {
        const checked = option.value === value
        let className = styles.option
        if (checked) className += ` ${styles.checked}`
        if (disabled) className += ` ${styles.disabled}`
        return (
          <label key={option.value} className={className} htmlFor={`${name}-${option.value}`}>
            <input
              id={`${name}-${option.value}`}
              className={styles.input}
              type='radio'
              name={name}
              value={option.value}
              checked={checked}
              disabled={disabled}
              onChange={onChange}
            />
            <span className={styles.dot} aria-hidden='true' />
            <span className={styles.text}>
              <span className={styles.label}>{option.label}</span>
              {option.description && <span className={styles.description}>{option.description}</span>}
            </span>
          </label>
        )
      })}
    </div>
  )
}
