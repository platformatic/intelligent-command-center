// Why the last login attempt failed, from the `?error=` the gateway adds when
// it sends the browser back here.
export function loginErrorMessage (code, email) {
  switch (code) {
    case 'unknown_user':
      return {
        title: 'This account is not registered in ICC',
        text: `${email ? `You signed in as ${email}, but that` : 'Your'} account has not been invited. Ask a super-admin to invite ${email || 'you'}, then log in again.`
      }
    case 'github_email_failed':
      return {
        title: 'Could not read your email from GitHub',
        text: 'ICC needs the primary email of your GitHub account to find your ICC account. Check your GitHub email settings and try again.'
      }
    case 'sso_failed':
      return {
        title: 'Single sign-on failed',
        text: 'ICC could not complete the login with your identity provider. Try again; if it keeps failing, ask your ICC administrator to check the SSO configuration.'
      }
    case 'sso_email_missing':
      return {
        title: 'Your identity provider sent no email',
        text: 'ICC needs your email to find the invitation for your account. Ask your administrator to include the email claim in the ICC login.'
      }
    case 'sso_email_unverified':
      return {
        title: 'Your email is not verified',
        text: 'ICC accepts an invitation only for an email your identity provider has verified. Ask your administrator for help.'
      }
    case 'sso_identity_conflict':
      return {
        title: 'This email belongs to another account',
        text: `${email ? `The ICC account of ${email}` : 'The ICC account with your email'} is linked to a different identity. Ask a super-admin to remove the old account and invite you again.`
      }
    case 'sso_account_bound':
      return {
        title: 'This account logs in with SSO',
        text: `${email ? `The ICC account of ${email}` : 'This ICC account'} is linked to your organization's identity provider. Use "Log in with SSO".`
      }
    default:
      return code ? { title: 'Login failed', text: 'Try again, or ask a super-admin for help.' } : null
  }
}
