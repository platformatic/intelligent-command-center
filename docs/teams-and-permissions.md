# Roles and permissions

ICC uses a person's global role and their role in the `Default` team to decide
what they can do with Watts.

## Roles

Each account has one global role:

- `super-admin` can do anything in ICC. Only super-admins can manage users
  and system settings such as Sync, System Jobs, compliance rules and cluster
  recommendations.
- `user` gets access through the `Default` team; the global role grants
  nothing on its own.

The `Default` team covers all Watts, including ones created later. Each
member has a role in it:

- `admin` can read and change every Watt, including deployments, version
  decisions, scaling and actuation settings, cache invalidation, deploy
  tokens, jobs, schedules, profiling and archiving. Admins can also create
  Watts and create and edit scheduled jobs.
- `viewer` can read every Watt but cannot change them.

An account that is not a member of `Default` sees no Watts.

Only super-admins see activities without a Watt, such as logins and user
management, and the account list. Everyone else sees their own account.

A super-admin cannot demote or remove their own account. The last super-admin
cannot be demoted or removed either.

Teams of selected Watts, and creating, editing or deleting teams, are part of
the enterprise version of ICC.

## Granting access

Open Settings > Users as a super-admin and open a user's access panel:

- Add the user to `Default` as `Admin` or `Viewer`, change that role, or
  remove the user from the team.
- Make the user a super-admin, or remove that role.

You can also invite someone and choose `Default` as the initial team with a
role. People can see their own access in Profile.

Permission changes take effect on the next request. No one needs to log in again.

## Upgrading an existing installation

The upgrade keeps existing Watt access:

- The new `Default` team covers all Watts. Former global `admin` accounts
  become admins of that team and keep read/write access to every Watt. Former
  `user` accounts become viewers.
- Former global admins can no longer manage users or system settings unless
  they become super-admins.
- Existing super-admins keep their role.

### Super-admin bootstrap

Set `PLT_USER_MANAGER_SUPER_ADMIN_EMAIL` to a comma-separated list of email
addresses. When user-manager starts, it promotes matching accounts to
super-admin and creates any missing accounts with that role. Repeating this
on later starts has no further effect.

ICC still starts if there is no super-admin, but it logs a warning. People
keep their Watt access, while user and system management remain unavailable.
To recover, set the variable to an existing or new email address and restart
user-manager. No rollback is needed.

### Before deploying: duplicate emails

Migration 004 adds a unique index on email addresses after trimming spaces and
lowercasing them. If two accounts have the same normalized address, the
migration fails and user-manager cannot start. Run the audit before deploying
and resolve any duplicates it reports:

```bash
PLT_USER_MANAGER_DATABASE_URL=postgres://... \
  node services/user-manager/scripts/audit-duplicate-emails.js
```

If it finds duplicates, the script lists the accounts and exits with status 1.

## Invitations

ICC uses GitHub or Google to identify people; it has no passwords. An
invitation creates a `Pending` account with the global `user` role and an
optional membership in `Default`. The person can log in immediately with a
matching GitHub or Google email address. For GitHub, either the public or
primary email can match. Their first login changes the account to `Active`. People without
an invitation cannot log in.

To show the "Invite users" button, set `PLT_FEATURE_INVITE_USERS=true` on the
gateway. With the Helm chart, set `services.icc.features.invite_users.enable`
(available after chart 4.3.0). You can add existing users to `Default`
without enabling invitations.

Email delivery is optional. It requires both
`PLT_USER_MANAGER_SEND_INVITE_EMAILS=true` and `PLT_RESEND_API_KEY`. Each
invitation records `sent`, `failed` or `unknown`. Inviting the same email again
retries a failed delivery, as does the Resend action. An email marked `sent`
is not sent again. `unknown` means user-manager stopped while sending; it will
not retry automatically. Use Resend if the person did not receive the email.

## For developers

The gateway (`services/main`) checks each browser request with user-manager's
`POST /authorize`. User-manager reloads the account and its grants, then the
gateway passes the principal to services in `x-user`:
`{ id, email, username, role, grants: { all, apps } }`. If the principal is
larger than 8 KiB, the header carries `grantsRef` instead and the service
loads the grants from user-manager's internal endpoint. The gateway removes
any client-supplied `x-user` header.

Services register `lib/permissions-plugin.js` to get `req.can`,
`req.assertCan`, `req.allowedApplicationIds` and `req.applicationFilter`.
Requests without `x-user` come from other ICC services or allowlisted machine
routes, so the plugin does not restrict them.

`/authorize` checks writes when the application id is in the path. Other
writes require an all-Watts admin unless the route is listed as service-checked
in `services/user-manager/lib/authorize-decision.js`. Add a route to that list
only after its service resolves the Watt and checks `app:write`.

Browser sessions cannot call user-manager's `/login`, `/authorize`,
`/internal/*` or `/graphql`, or write activity audit events. Those routes are
for ICC services. User-manager and each service cache grants in memory for 5
seconds. User-manager therefore needs to run as a single instance unless the
cache moves to Valkey.

## Testing with several users

GitHub login gives each GitHub user one account. For local tests, a
development-only "Log in as" option lets you sign in as an account that
already exists in user-manager:

- `PLT_DEV_LOGIN_AS=true` enables `GET /api/login/dev?email=...` on the
  gateway. Otherwise the route returns 404.
- `dev` in `VITE_SUPPORTED_LOGINS` shows the "Log in as" field on the login
  page.

This option bypasses authentication. Do not enable it on a shared or
production installation. The gateway logs a startup warning when it is on.

On a local cluster, the desk `development` profile sets both variables and
`PLT_FEATURE_INVITE_USERS=true`. Start it with
`desk cluster up --profile development`.

For example, to test several roles:

1. Log in with GitHub using an email in `GITHUB_OAUTH_VALID_EMAILS`. That
   account is the super-admin.
2. In Settings > Users, invite accounts such as `admin@test.dev`,
   `viewer@test.dev` and `nobody@test.dev`. Invitation emails are off by
   default, so this sends nothing.
3. Open each account's access panel and add it to `Default` as Admin or
   Viewer, or leave it out of the team.
4. Log in as each account in a separate session. Cookies are scoped to the
   host: separate browser profiles or private windows at `https://icc.plt`
   give you independent sessions. With a local `pnpm dev`, you can also use
   `localhost` and `127.0.0.1` side by side.
