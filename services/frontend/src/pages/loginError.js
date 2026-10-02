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
    default:
      return code ? { title: 'Login failed', text: 'Try again, or ask a super-admin for help.' } : null
  }
}
