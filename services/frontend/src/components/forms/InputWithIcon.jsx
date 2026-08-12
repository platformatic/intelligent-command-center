import React from 'react'
import styles from './InputWithIcon.module.css'

export default function InputWithIcon ({
  icon: IconComponent,
  iconColor = 'white',
  iconSize = 'small',
  children,
  className = '',
  gap = 'gap-3',
  ...props
}) {
  return (
    <div className={`${styles.container} ${gap} ${className}`} {...props}>
      {IconComponent && (
        <div className={styles.iconWrapper}>
          <IconComponent color={iconColor} size={iconSize} />
        </div>
      )}
      {children}
    </div>
  )
}
