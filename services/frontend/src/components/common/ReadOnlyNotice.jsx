import React from 'react'
import typographyStyles from '~/styles/Typography.module.css'
import commonStyles from '~/styles/CommonStyles.module.css'
import Icons from '@platformatic/ui-components/src/components/icons'
import { SMALL, WHITE } from '@platformatic/ui-components/src/components/constants'

export const READ_ONLY_MESSAGE = 'You have viewer access to this Watt. Changes need an admin role in one of its teams.'

// Explains why the actions of a visible Watt are disabled.
export default function ReadOnlyNotice ({ message = READ_ONLY_MESSAGE }) {
  return (
    <div className={`${commonStyles.tinyFlexRow} ${commonStyles.itemsCenter}`} data-testid='read-only-notice'>
      <Icons.AlertIcon size={SMALL} color={WHITE} />
      <p className={`${typographyStyles.desktopBodySmall} ${typographyStyles.textWhite} ${typographyStyles.opacity70}`}>{message}</p>
    </div>
  )
}
