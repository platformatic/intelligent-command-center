import React, { useState, useEffect } from 'react'
import styles from './DoubleRangeSlider.module.css'
const DoubleRangeSlider = ({
  min = 0,
  initialMax = 100,
  value = { min: 25, max: 75 },
  onChange,
  step = 1,
  disabled = false,
  label = ''
}) => {
  const minValue = value.min
  const maxValue = value.max
  const rangeIncrement = initialMax - min
  const [rangeMax, setRangeMax] = useState(() => Math.max(
    initialMax,
    min + (Math.floor((Math.max(minValue, maxValue) - min) / rangeIncrement) + 1) * rangeIncrement
  ))
  const max = Math.max(rangeMax, minValue, maxValue)

  // Accommodate a larger configuration loaded after the slider has mounted.
  useEffect(() => {
    const highestValue = Math.max(minValue, maxValue)
    if (highestValue > rangeMax) {
      setRangeMax(min + (Math.floor((highestValue - min) / rangeIncrement) + 1) * rangeIncrement)
    }
  }, [minValue, maxValue, rangeMax, min, rangeIncrement])

  function adjustRange () {
    if (disabled) return

    // Wait until the gesture ends so the scale does not move under the pointer.
    const highestValue = Math.max(minValue, maxValue)
    if (highestValue >= min + (max - min) * 0.9) {
      setRangeMax(min + (max - min) * 2)
      return
    }

    // A separate shrink threshold keeps the range stable near either boundary.
    let nextMax = max
    while (nextMax > initialMax && highestValue < min + (nextMax - min) * 0.25) {
      const smallerMax = Math.max(initialMax, min + Math.ceil((nextMax - min) / (2 * step)) * step)
      if (smallerMax >= nextMax) break
      nextMax = smallerMax
    }
    setRangeMax(nextMax)
  }

  const minPercent = ((minValue - min) / (max - min)) * 100
  const maxPercent = ((maxValue - min) / (max - min)) * 100
  const scaleValues = [...new Set(Array.from({ length: 5 }, (_, index) => (
    index === 4 ? max : Math.min(max, min + Math.round((max - min) * index / (4 * step)) * step)
  )))]

  return (
    <div className={styles.doubleRangeSlider}>

      <div className={styles.labelContainer}>{label}</div>
      <div className={styles.rangeContainer}>
        <div className={styles.sliderValues}>
          <span className={styles.label}>Min:</span>
          <span className={styles.value}>{minValue}</span>
        </div>
        <div className={styles.sliderContainer}>
          <div className={styles.sliderTrack}>
            <div
              className={styles.sliderRange}
              style={{
                left: `${minPercent}%`,
                width: `${maxPercent - minPercent}%`
              }}
            />
          </div>
          <input
            type='range'
            aria-label={`${label} minimum`}
            aria-valuemax={maxValue}
            min={min}
            max={max}
            value={minValue}
            onChange={(e) => onChange?.('min', Math.min(Number(e.target.value), maxValue))}
            onPointerUp={adjustRange}
            onKeyUp={adjustRange}
            step={step}
            disabled={disabled}
            className={styles.sliderInput}
          />
          <input
            type='range'
            aria-label={`${label} maximum`}
            aria-valuemin={minValue}
            min={min}
            max={max}
            value={maxValue}
            onChange={(e) => onChange?.('max', Math.max(Number(e.target.value), minValue))}
            onPointerUp={adjustRange}
            onKeyUp={adjustRange}
            step={step}
            disabled={disabled}
            className={styles.sliderInput}
          />
          <div className={styles.sliderScale} aria-hidden='true'>
            {scaleValues.map(tick => (
              <div
                key={tick}
                className={styles.scaleTick}
                style={{ left: `${((tick - min) / (max - min)) * 100}%` }}
              >
                <span>{tick}</span>
              </div>
            ))}
          </div>
        </div>
        <div className={styles.sliderValues}>
          <span className={styles.label}>Max:</span>
          <span className={styles.value}>{maxValue}</span>
        </div>
      </div>
      <div className={styles.rangeHint}>
        Range: {min}–{max} pods. The range adjusts after you release the handle.
      </div>
    </div>
  )
}

export default DoubleRangeSlider
