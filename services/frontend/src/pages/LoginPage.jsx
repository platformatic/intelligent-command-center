import React, { useEffect, useState } from 'react'
import styles from './LoginPage.module.css'
import typographyStyles from '~/styles/Typography.module.css'
import commonStyles from '~/styles/CommonStyles.module.css'
import loadingSpinnerStyles from '~/styles/LoadingSpinnerStyles.module.css'
import { Button, Forms, LoadingSpinnerV2 } from '@platformatic/ui-components'
import { RICH_BLACK, WHITE } from '@platformatic/ui-components/src/components/constants'
import Logo from '~/components/ui/Logo'
import BuildInfo from '~/components/ui/BuildInfo'
import { loginErrorMessage } from './loginError'

function readLoginError () {
  if (typeof window === 'undefined') return null
  const params = new URLSearchParams(window.location.search)
  return loginErrorMessage(params.get('error'), params.get('email'))
}

// Read once per page load: the app mounts this page more than once while it
// checks the session, and the reason is removed from the address bar after
// the first mount.
const initialLoginError = readLoginError()

// Development only: logs in as an existing account by email. Shown when
// VITE_SUPPORTED_LOGINS includes `dev`; the gateway also needs
// PLT_DEV_LOGIN_AS=true.
function DevLogin () {
  const [email, setEmail] = useState('')

  function login () {
    const value = email.trim()
    if (!value) return
    window.location.href = `${import.meta.env.VITE_SERVER_URL}/api/login/dev?${new URLSearchParams({ email: value })}`
  }

  return (
    <form
      className={commonStyles.smallFlexRow}
      onSubmit={(event) => {
        event.preventDefault()
        login()
      }}
    >
      <Forms.Input
        name='devLoginEmail'
        placeholder='Email of an existing account'
        borderColor={WHITE}
        backgroundColor={RICH_BLACK}
        inputTextClassName={`${typographyStyles.desktopBodySmall} ${typographyStyles.textWhite}`}
        value={email}
        onChange={(ev) => setEmail(ev.target.value)}
      />
      <Button
        type='submit'
        textClass={typographyStyles.desktopButtonSmall}
        paddingClass={commonStyles.smallButtonPadding}
        label='Log in as'
        bordered={false}
        color={RICH_BLACK}
        backgroundColor={WHITE}
        disabled={email.trim() === ''}
      />
    </form>
  )
}

function LoginControls ({ provider, loginHandler }) {
  const loginButtons = {
    google: (
      <Button
        textClass={typographyStyles.desktopButtonSmall}
        paddingClass={commonStyles.smallButtonPadding}
        onClick={() => loginHandler('google')}
        label='Log in with Google'
        bordered={false}
        color={RICH_BLACK}
        backgroundColor={WHITE}
        platformaticIcon={{ iconName: 'OtherLogosGoogleIcon', color: WHITE }}
      />
    ),
    github: (
      <Button
        textClass={typographyStyles.desktopButtonSmall}
        paddingClass={commonStyles.smallButtonPadding}
        onClick={() => loginHandler('github')}
        label='Log in with GitHub'
        bordered={false}
        color={RICH_BLACK}
        backgroundColor={WHITE}
        platformaticIcon={{ iconName: 'SocialGitHubIcon', color: RICH_BLACK }}
      />
    ),
    demo: (
      <Button
        textClass={typographyStyles.desktopButtonSmall}
        paddingClass={commonStyles.smallButtonPadding}
        onClick={() => { window.location.href = `${import.meta.env.VITE_SERVER_URL}/api/login/demo` }}
        label='Demo Login'
        bordered={false}
        color={RICH_BLACK}
        backgroundColor={WHITE}
      />
    ),
    dev: <DevLogin />
  }
  return loginButtons[provider]
}

function LoginPage () {
  const [innerLoading, setInnerLoading] = useState(false)
  const loginError = initialLoginError

  // The reason is shown once: drop it from the address bar so a reload or a
  // shared link does not repeat it.
  useEffect(() => {
    if (loginError && window.location.search) {
      window.history.replaceState(null, '', window.location.pathname + window.location.hash)
    }
  }, [])

  const supportedLogins = (import.meta.env.VITE_SUPPORTED_LOGINS ?? '')
    .split(',')
    .filter(login => !!login && login !== '')
    // The password and SSO logins are not part of the OSS version
    .filter(login => login !== 'password' && login !== 'sso')
  // The development login is a form, not a provider: it goes on its own row,
  // under the provider buttons, whatever the order of VITE_SUPPORTED_LOGINS.
  const providerLogins = supportedLogins.filter(login => login !== 'dev')
  const devLogin = supportedLogins.includes('dev')

  function handleLoginButton (provider) {
    setInnerLoading(true)
    window.location.href = `${import.meta.env.VITE_SERVER_URL}/api/login/${provider}`
  }

  if (innerLoading) {
    return (
      <LoadingSpinnerV2
        loading
        applySentences={{
          containerClassName: `${commonStyles.mediumFlexBlock} ${commonStyles.itemsCenter}`,
          sentences: [{
            style: `${typographyStyles.desktopBodySmall} ${typographyStyles.textWhite}`,
            text: 'Loading ...'
          }]
        }}
        containerClassName={loadingSpinnerStyles.loadingSpinner}
        spinnerProps={{ size: 40, thickness: 3 }}
      />
    )
  }

  return (
    <div className={styles.container}>
      <div className={styles.content}>
        <div className={`${commonStyles.largeFlexBlock} ${styles.leftContainer}`}>
          <div className={commonStyles.mediumFlexBlock}>
            <Logo width={80} height={54.37} />

            <div className={commonStyles.tinyFlexBlock}>
              <div className={commonStyles.flexBlockNoGap}>
                <h2 className={`${typographyStyles.desktopHeadline2} ${typographyStyles.textWhite} ${typographyStyles.opacity70}`}>
                  Welcome to the
                </h2>
                <h2 className={`${typographyStyles.desktopHeadline2} ${typographyStyles.textWhite}`}>
                  Intelligent Command Center
                </h2>
              </div>

              <p className={`${typographyStyles.desktopBody} ${typographyStyles.textWhite} ${typographyStyles.opacity70}`}>
                The single point of truth and observability for managing your Node.js applications.
              </p>
            </div>
            {loginError && (
              <div className={styles.loginError} role='alert' data-testid='login-error'>
                <p className={`${typographyStyles.desktopBodySemibold} ${typographyStyles.textWhite}`}>{loginError.title}</p>
                <p className={`${typographyStyles.desktopBodySmall} ${typographyStyles.textWhite} ${typographyStyles.opacity70}`}>{loginError.text}</p>
              </div>
            )}
            <div className={`${commonStyles.smallFlexRow}`}>
              {providerLogins.map((provider, idx) =>
                <LoginControls key={idx} provider={provider} loginHandler={handleLoginButton} />
              )}
              {supportedLogins.length === 0 &&
                <p className={`${typographyStyles.desktopBody} ${typographyStyles.textErrorRed} ${typographyStyles.opacity70}`}>
                  No login providers configured via <code>VITE_SUPPORTED_LOGINS</code>.
                </p>}
            </div>
            {devLogin && (
              <div className={`${commonStyles.tinyFlexBlock} ${styles.devLogin}`} data-testid='dev-login'>
                <p className={`${typographyStyles.desktopBodySmall} ${typographyStyles.textWhite} ${typographyStyles.opacity70}`}>
                  Development only
                </p>
                <DevLogin />
              </div>
            )}
          </div>

        </div>
        <div className={styles.rightContainer}>
          <img alt='hero-image' loading='lazy' width='500' height='500' decoding='async' className={styles.imgHero} src='/backgrounds/home_page_background.svg' style={{ color: 'transparent' }} />
        </div>
      </div>
      <BuildInfo className={styles.version} />
    </div>
  )
}

export default LoginPage
