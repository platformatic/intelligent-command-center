# Notifications

`services/notifications` owns email and Slack delivery and stores installation-wide settings in PostgreSQL. Other ICC services call it through `lib/notifications-plugin.js`. No notification triggers are enabled automatically, and there is no dashboard UI yet.

## Setup

Set `PLT_NOTIFICATIONS_ENABLED=false` to disable all delivery without clearing provider settings. Requests return `disabled`, and provider credentials are not required while disabled. This environment-only switch requires a restart and cannot be overridden through the settings API. It defaults to `true` for compatibility; an empty provider list also disables delivery.

Set `PLT_NOTIFICATIONS_DATABASE_URL` to a PostgreSQL database and set the existing `PLT_ICC_SESSION_SECRET`. Fresh development databases are created by `pg-init/docker-postgres-init.sql`; existing installations need a `notifications` database provisioned separately. The service applies its table migration automatically.

Environment variables seed settings only when the settings row does not exist. Subsequent starts retain saved settings. Provider credentials and transport options remain environment-only and require a restart to change. The SMTP dependency, Nodemailer, belongs to the notifications service package.

## Call from an ICC service

Register a wrapper in `services/<service>/plugins/notifications.js`:

```js
'use strict'

const fp = require('fastify-plugin')
const notificationsPlugin = require('../../../lib/notifications-plugin')

module.exports = fp(async function (app) {
  await app.register(notificationsPlugin, { sourceService: 'scaler' })
})
```

Use the calling service's name for `sourceService`. The plugin sets it on every notification, overriding any value in the message. Plugins that use notifications during initialization should declare `icc-notifications` as a Fastify plugin dependency.

```js
app.sendNotification({
  level: 'warn',
  title: 'Application approaching capacity',
  message: 'The application is using 90% of its configured limit.'
}).catch(err => app.log.error({ err }, 'Notification delivery failed'))
```

Call after the primary action succeeds. Handling the rejection this way avoids delaying or failing that action. Callers should send only from the instance that owns the event to avoid duplicates across replicas.

The client uses `http://notifications.plt.local/internal/notifications`, following ICC's internal runtime routing. `PLT_NOTIFICATIONS_URL` overrides the base URL for standalone development or tests. This is normal inter-service routing, not the runtime management API. The client adds the internal session-secret header and has a 30-second request timeout, configurable with the plugin's `timeout` option in milliseconds. Graceful client shutdown waits for outstanding calls.

## Settings API

Through the ICC gateway:

- `GET /notifications/notificationSettings/1` returns the current settings, including its `id`.
- `GET /notifications/notificationSettings` is the generated collection route, returning an array and supporting standard filters and pagination.
- `PATCH /notifications/settings` changes supplied fields; omitted fields remain unchanged. Arrays are replaced as a whole.

Read routes use the gateway's normal user authentication. PATCH requires a super-admin user or a trusted internal caller using the session-secret header. Generated write routes are disabled so updates always go through validation and admin authorization. None of these endpoints returns credentials. For example, the following PATCH body enables both providers for warnings and critical events from every service except metrics:

```json
{
  "providers": ["email", "slack"],
  "emailRecipients": ["ops@example.com", "on-call@example.com"],
  "slackChannel": "C0123456789",
  "minimumLevel": "warn",
  "excludedServices": ["metrics"]
}
```

- `providers`: `email`, `slack`, both, or an empty array to disable delivery. Enabling a provider requires its environment credentials and destination settings.
- `emailRecipients`: plain email addresses without display names.
- `slackChannel`: destination channel ID.
- `minimumLevel`: `info`, `warn`, or `critical`, independent of ICC's logger level. `warn` includes both warnings and critical notifications.
- `excludedServices`: services whose notifications are muted. Defaults to an empty array, allowing every service, including newly added services. Updates replace the whole list; clearing it enables every service again.

Source services are ICC services such as `scaler`, not services inside a managed Watt. Their names use lowercase letters, digits, and hyphens.

Changes take effect for subsequent notification requests without restarting ICC. A delivery already in progress uses the settings it read when it started. Every request reads the database, so replicas see the same committed settings. Concurrent PATCH requests merge under a row lock; when both change the same field, the later update wins.

## Internal delivery API

`POST /internal/notifications` on the notification service requires `x-plt-icc-session-secret` and rejects browser-user requests. Browser sessions cannot reach it through the gateway, including super-admin sessions.

```json
{
  "sourceService": "scaler",
  "level": "warn",
  "title": "Application approaching capacity",
  "message": "The application is using 90% of its configured limit."
}
```

Title and message must contain non-whitespace text, with maximum lengths of 200 and 3500 characters respectively. Email subjects and Slack messages include severity and source service.

A successful response uses HTTP 200:

```json
{
  "status": "sent",
  "deliveries": [
    { "provider": "email", "status": "sent" },
    { "provider": "slack", "status": "sent" }
  ]
}
```

Filtered notifications return `{"status":"filtered","deliveries":[]}`. With no providers enabled, an otherwise eligible notification returns `{"status":"disabled","deliveries":[]}`.

Provider attempts run concurrently and independently. If any fails, the service logs the error and returns HTTP 502 with `status: "failed"` and each provider's `sent` or `failed` status. Provider errors and credentials are not included in this response. The shared client rejects non-200 responses; its error contains `statusCode` and, for delivery failures, `deliveries`.

Delivery is best effort: no queue, persistence of messages, retries, deduplication, or rate limiting. A crash or timeout can lose a notification or leave its delivery status unknown. Do not automatically retry an entire notification after a partial failure: some providers or email recipients may already have received it. SMTP acceptance does not guarantee inbox delivery.

## Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `PLT_NOTIFICATIONS_DATABASE_URL` | required | PostgreSQL database for settings. |
| `PLT_NOTIFICATIONS_ENABLED` | `true` | Master delivery switch; `false` disables every provider without clearing settings. |
| `PLT_ICC_SESSION_SECRET` | required | Existing ICC internal authentication secret. |
| `PLT_NOTIFICATIONS_PROVIDERS` | empty | Initial comma-separated providers: `email`, `slack`, or both. |
| `PLT_NOTIFICATIONS_EMAIL_TO` | empty | Initial comma-separated recipient addresses. |
| `PLT_NOTIFICATIONS_SLACK_CHANNEL` | empty | Initial Slack channel ID. |
| `PLT_NOTIFICATIONS_MINIMUM_LEVEL` | `info` | Initial severity threshold. |
| `PLT_NOTIFICATIONS_EXCLUDED_SERVICES` | empty | Initial comma-separated list of muted services. Empty allows every service. |
| `PLT_NOTIFICATIONS_TIMEOUT` | `10000` | Overall Slack request timeout; SMTP DNS, connection, greeting, and inactivity timeouts, in milliseconds. Not an overall SMTP deadline. |
| `PLT_NOTIFICATIONS_SMTP_HOST` | empty | SMTP server, required when email is enabled. |
| `PLT_NOTIFICATIONS_SMTP_PORT` | `587` | SMTP port. Set to `465` for immediate TLS. |
| `PLT_NOTIFICATIONS_SMTP_SECURE` | `false` | `true` for immediate TLS; otherwise STARTTLS. |
| `PLT_NOTIFICATIONS_SMTP_REQUIRE_TLS` | `true` | Require STARTTLS when not using immediate TLS. Set `false` only for a relay permitting unencrypted delivery. |
| `PLT_NOTIFICATIONS_SMTP_USER` | empty | Optional SMTP username; configure with the password. |
| `PLT_NOTIFICATIONS_SMTP_PASSWORD` | empty | Optional SMTP password. |
| `PLT_NOTIFICATIONS_EMAIL_FROM` | empty | Sender address, required when email is enabled. |
| `PLT_NOTIFICATIONS_SLACK_TOKEN` | empty | Bot token with `chat:write`, required when Slack is enabled. Invite the bot to the destination channel. |

Email uses [Nodemailer's SMTP transport](https://nodemailer.com/smtp). Slack uses [`chat.postMessage`](https://docs.slack.dev/reference/methods/chat.postMessage/), checking HTTP status and the response's `ok` field.

## Tests

From the repository root:

```sh
node --test test/notifications-plugin.test.js services/notifications/test/*.test.js
```

Provider tests use mocked Slack requests and an in-memory email transport, with no external delivery. The PostgreSQL integration suite runs when `PLT_NOTIFICATIONS_TEST_DATABASE_URL` is set. Point it at a dedicated test database: it creates the service table and removes its settings row on completion.

```sh
PLT_NOTIFICATIONS_TEST_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5433/notifications_test node --test services/notifications/test/service.test.js
```
