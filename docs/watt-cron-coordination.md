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
   { requestId, command: 'run-scheduled-job', params: { name, ...legacyCallback } }
6. connector executes the job locally:
   - current runtime: runtime.runSchedulerJob(name)
   - older runtime: execute the configured HTTP callback from params
7. connector replies with the execution result  ───────────────────────────►  POST {cron}/messages/:id/result
   { requestId, success, result | error }                                     reconciles the run record
```

The exact WebSocket frames, including profiling commands and the scheduler
reply, are specified in [ICC and Watt-extra wire commands](./watt-wire-commands.md).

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

The pod connector executes current runtime jobs by name.

## Redis/Valkey coordination

Valkey is the Redis-compatible shared coordination store used by all main
instances. It makes application-command delivery independent of the particular
ICC instance that received cron's HTTP request or owns a pod WebSocket.

For each command, main writes a JSON message containing `requestId`,
`applicationId`, `command`, `params`, `metadata`, and `expiresAt` to
`application-commands:requests:{requestId}` with the command TTL. It also adds
the request ID to the `application-commands:pending` sorted set, scored by
`expiresAt`. The write is performed before notification, so a process crash or
lost pub/sub notification cannot discard the command.

ICC publishes the request ID to `application-commands:wakeup`. Every main
instance subscribes to that channel and also polls the pending sorted set.
Polling removes expired requests and discovers requests missed while an
instance was disconnected from pub/sub. An instance that has an eligible pod
claims a request with an NX key at `application-commands:claims:{requestId}`.
The claim contains an opaque owner token, has a short renewable lease, and is
renewed while that instance performs delivery. Lua scripts renew and release a
claim only when the owner token matches, preventing a previous lease owner from
changing a command claimed by another instance.

After a successful or failed delivery attempt, the claim owner atomically
checks its token, stores the completion at
`application-commands:completions:{requestId}`, removes the request from the
pending sorted set, and deletes the request and claim keys. It then publishes
the serialized completion to `application-commands:replies:{requestId}`. The
originating main instance subscribes to that reply channel and polls the
completion key as a recovery path for a missed reply publication.

The command TTL is separate from the HTTP timeout. The latter only bounds how
long cron waits for a dispatch result; the persisted request remains available
until its TTL expires. A crashed lease owner leaves its claim to expire, after
which another eligible ICC instance can dispatch the same command. This is why
delivery is at least once rather than exactly once.

The application updates protocol also uses Valkey through `mqemitter-redis`
with the `updates` key prefix. That channel carries subscription updates such
as `config-updated`; it is separate from the application-command keys and does
not provide command delivery, claims, or result correlation.

## Execution result acknowledgement

The `200` returned to cron acknowledges the **dispatch**: the pod accepted the
command. A scheduled job can run for far longer than that HTTP request, so its
result is reported **out of band**:

```
   cron                         main                        pod
   ────                         ────                        ───
1. POST .../scheduler/run  ──►
   x-plt-cron-message-id: 42
2.                              { requestId, command:
                                  'run-scheduled-job',
                                  params }              ──►  runs the job
3.                         ◄──  200 { machineId,
                                  data: { triggered, requestId } }
   run record: dispatched
4.                              ◄── { requestId, success, result | error }
5. POST /messages/42/result ◄── reconcile
   run record: success | failure (+ retry)
```

- cron sends the id of the run record (the `messages` row) on every callback as
  the `x-plt-cron-message-id` header.
- main includes a `requestId` in the frames of the commands whose result it
  expects (currently only `run-scheduled-job`) and keeps the correlation in
  memory on the ICC instance which owns the pod connection.
- when the pod answers on the same WebSocket, main posts the result to
  `POST {cron}/messages/:id/result`. Cron stores it on the run record
  (`result_reported_at`, `result_success`, `result_body`), sets the job status
  accordingly and, on failure, schedules a retry with the job's backoff policy.
  The retry does not reschedule the cron: the next occurrence was already
  queued when the dispatch succeeded.
- the first result reported for a run wins. A duplicate execution — delivery is
  at least once — is recorded once and produces a single retry.
- if the pod disconnects, or does not answer within
  `PLT_APPLICATION_COMMAND_RESULT_TIMEOUT` (15 minutes by default), the run is
  recorded as a failure, since the result can no longer be delivered.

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

- Delivery is at least once. If an ICC instance sends the websocket command and
  disappears before recording the result, the next lease owner can send it
  again. The job then runs twice; only the first reported result is recorded.
- The correlation between a dispatched command and its result lives in the
  memory of the ICC instance holding the pod connection. If that instance
  restarts while the job is running, the result is never reconciled and the run
  stays recorded as dispatched.
- A pod reconnection while a job is running is indistinguishable from a pod
  loss: the run is recorded as failed and retried.
- A recorded command failure is terminal and is not retried on another ICC
  instance. Failover occurs only when the lease owner records no result.
- Pod selection is application-wide. Routing by reported job inventory during
  mixed-version rollouts is a follow-up.

## Touched components

- **cron**: `POST /watt-jobs/sync` (`plugins/watt-jobs.js`, `routes/index.js`),
  `POST /messages/:id/result` (`plugins/job-results.js`), the
  `x-plt-cron-message-id` callback header (`lib/executor.js`)
- **control-plane**: `plugins/scheduler-coordination.js`,
  `routes/instances.js` (state schema + sync call, instance-init `scheduler`
  mode), `plugins/env.js` (`PLT_CRON_URL`, `PLT_FEATURE_CRON_COORDINATION`)
- **main**: `POST /api/applications/:applicationId/scheduler/run`
  (`lib/routes/watt-commands.js`), distributed application command routing
  (`lib/plugins/application-command-coordination.js`), the per-application
  connection registry and the reply correlation
  (`lib/plugins/watt-requests.js`, `lib/plugins/websocket.js`), and the result
  reporting to cron (`lib/plugins/job-results.js`)
