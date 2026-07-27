# Watt cron detection and coordination

Watt applications can define cron jobs in two ways:

- the runtime `scheduler` configuration (each job is a cron expression plus an
  HTTP callback executed through the internal mesh);
- application-level schedulers, most notably **Nitro scheduled tasks** in Nuxt
  applications, detected and exposed by the `@platformatic/nuxt` capability.

When such an application runs with multiple pods, every pod triggers the jobs
on its own schedule, causing concurrent executions. ICC solves this by
detecting the jobs, registering them in the central cron table and taking over
their execution, triggering each job on exactly one pod per tick.

The feature is gated by the `PLT_FEATURE_CRON_COORDINATION` environment
variable on the control-plane (default: `false`).

## Flow

```
   pod (watt runtime + connector)          control-plane              cron                    main
   ────────────────────────────           ─────────────              ────                    ────
1. POST /pods/:podId/instance  ──────────►  returns scheduler.mode
                                            (external when enabled)
2. POST /pods/:id/instance/state  ───────►  syncApplicationScheduler
   { metadata, services, scheduler }        Jobs()  ────────────────►  POST /watt-jobs/sync
                                                                       upserts WATT jobs,
                                                                       pauses stale ones
3. connector pauses every runtime-owned job with
   runtime.pauseSchedulerJob(name)
4.                                                                     job fires ──────────►  POST /api/applications/
                                                                       (leader executor)      :applicationId/scheduler/run
5.                                                              ◄──────────────────────────   picks ONE connected pod,
   ◄──────────────────────  websocket command  ────────────────────────────────────────────   sends run-scheduled-job
   { command: 'run-scheduled-job', params: { name, ...legacyCallback } }
6. connector executes the job locally:
   - current runtime: runtime.runSchedulerJob(name)
   - older runtime: execute the configured HTTP callback from params
```

## Detection and registration

The runtime state report (`POST /pods/:id/instance/state`, control-plane)
accepts an optional `scheduler` array alongside `services`. Each entry is a job
returned by `runtime.getScheduler()`. Configured jobs use `source: "config"`
and include their callback details. Application jobs use
`source: "application"` and include `applicationId`, `scheduleId`, and `tasks`.
Both kinds include `name`, `cron`, `paused`, `maxRetries`, and runtime status
fields.

The control-plane checks the reported jobs against the central `jobs` table
through the cron service (`POST /watt-jobs/sync`):

- jobs are keyed by `name` + `jobType='WATT'` + `applicationId`: missing jobs
  are registered, changed jobs are updated, unchanged jobs are left alone;
- jobs which are no longer reported by the application are **paused** (not
  deleted) so history is preserved;
- jobs of other applications are never touched.

The registered job's callback does not point at a pod (pods are not directly
reachable): it points at
`POST {main}/api/applications/:applicationId/scheduler/run`. The body always
contains the runtime job name. Configured callback fields are also retained so
watt-extra can execute the job when it embeds an older runtime without the
scheduler control API.

## Coordinated execution

When the job fires, the cron leader executor performs the HTTP callback to the
main service, which persists a `run-scheduled-job` application command in
Valkey before dispatching it over a pod's websocket connection. ICC instances
compete for a renewable lease, so only the lease owner dispatches the command.
If that instance disappears without recording a result, another instance takes
over after the lease expires. Commands remain eligible for delivery for
`PLT_APPLICATION_COMMAND_TTL` (60 seconds by default).

The HTTP caller waits for `PLT_APPLICATION_COMMAND_TIMEOUT` (5 seconds by
default). If no result arrives in that time, main responds `503`; the persisted
command remains pending until it completes or its delivery TTL expires.

The pod connector executes current runtime jobs by name. Cron's
success/failure/retry accounting currently applies to WebSocket dispatch, not
to the eventual runtime execution result.

## Avoiding double execution

Pods learn the coordination mode at registration: the
`POST /pods/:podId/instance` response includes
`scheduler: { mode: 'external' | 'local' }`. When the mode is `external`, the
connector pauses all jobs through the runtime scheduler control API. This
uniformly covers runtime-configured callbacks and application jobs such as
Nuxt scheduled tasks. In `local` mode the connector resumes the jobs and ICC
pauses the application's centrally registered jobs when the pod reports its
state.

## Current delivery limits

- Main confirms that a command was sent to a pod; it does not yet wait for the
  runtime result. Result acknowledgement and command deduplication are a
  follow-up.
- Delivery is at least once. If an ICC instance sends the websocket command and
  disappears before recording the result, the next lease owner can send it
  again.
- A recorded command failure is terminal and is not retried on another ICC
  instance. Failover occurs only when the lease owner records no result.
- Pod selection is application-wide. Routing by reported job inventory during
  mixed-version rollouts is a follow-up.

## Touched components

- **cron**: `POST /watt-jobs/sync` (`plugins/watt-jobs.js`, `routes/index.js`)
- **control-plane**: `plugins/scheduler-coordination.js`,
  `routes/instances.js` (state schema + sync call, instance-init `scheduler`
  mode), `plugins/env.js` (`PLT_CRON_URL`, `PLT_FEATURE_CRON_COORDINATION`)
- **main**: `POST /api/applications/:applicationId/scheduler/run`
  (`lib/routes/watt-commands.js`), distributed application command routing
  (`lib/plugins/application-command-coordination.js`), and the per-application
  connection registry (`lib/plugins/watt-requests.js`, `lib/plugins/websocket.js`)
