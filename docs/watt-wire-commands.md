# ICC and Watt-extra wire commands

This document specifies the JSON frames exchanged on the application updates
WebSocket between ICC main and Watt-extra. It describes the contract expected
by the current main service, including scheduler-result correlation.

The canonical [JSON Schema](./schemas/watt-websocket.json) defines the command,
result, subscription, and acknowledgement frames. ICC accepts only
schema-valid frames received from Watt-extra.

## Connection and framing

Watt-extra opens one authenticated WebSocket per runtime:

```
GET {PLT_ICC_URL}/api/updates/applications/{applicationId}?runtimeId={runtimeId}
```

`applicationId` identifies the application registered by the pod. `runtimeId`
is optional from main's perspective and is used by scaler lifecycle reporting.
The WebSocket uses Watt-extra's machine authentication headers; main rejects a
machine that does not belong to the application in the path.

Every frame is a JSON object. Frames with a `requestId` are command-result
frames and are consumed by main's command correlation. Other incoming frames
are handled by the updates subscription protocol.

The application socket does not use the `welcome` frame emitted by ICC's
separate `/api/updates/icc` endpoint.

## Subscription commands

Watt-extra subscribes before receiving configuration updates. These commands
do not carry a `requestId`.

| Direction | Frame | Input | Output and notes |
| --- | --- | --- | --- |
| Watt-extra -> ICC | `subscribe` | `{ "command": "subscribe", "topic": "/config" }` | Subscribes to the application-relative configuration topic. |
| Watt-extra -> ICC | `unsubscribe` | `{ "command": "unsubscribe", "topic": "/config" }` | Removes that subscription. |
| ICC -> Watt-extra | `ack` | `{ "command": "ack" }` | Acknowledges either subscription operation. |

Main also publishes regular updates on this socket. Watt-extra currently
handles configuration changes with frames shaped as
`{ "topic": "/config", "type": "config-updated", "data": { ... } }`.
They are updates, not wire commands; `data` is intentionally unconstrained by
this protocol.

## Application commands

Main sends an application command to one open pod connection for the target
application. The command payload is JSON and `params` defaults to `{}` when
the caller omits it.

### `trigger-flamegraph`

| Direction | Input frame | Watt-extra action | Wire output |
| --- | --- | --- | --- |
| ICC -> Watt-extra | `{ "command": "trigger-flamegraph", "params": {} }` | Starts CPU profiling and uploads the collected flamegraphs through the scaler integration. | None. This is fire-and-forget. |

Main accepts this command through `POST /api/pods/:podId/command`; the HTTP
body is `{ "command": "trigger-flamegraph", "params": { ... } }`. It returns
`200` with `{ "success": true, "message": "...", "data": { "triggered": true } }`
once the WebSocket write succeeds.

ICC currently sends `{ "serviceIds": ["..."] }` when the scaler requests a
profile. Main forwards `params` unchanged, but current Watt-extra invokes
profiling without consuming `serviceIds`; the runtime profiles its discovered
workers. Consumers must not rely on service-level filtering until Watt-extra
implements it.

### `trigger-heapprofile`

| Direction | Input frame | Watt-extra action | Wire output |
| --- | --- | --- | --- |
| ICC -> Watt-extra | `{ "command": "trigger-heapprofile", "params": {} }` | Starts heap profiling and uploads the collected profiles through the scaler integration. | None. This is fire-and-forget. |

The HTTP entry point and response match `trigger-flamegraph`, with
`command: "trigger-heapprofile"`. As with CPU profiling, any `params` are
forwarded by main but are not currently used by Watt-extra.

### `start-profiling` / `stop-profiling`

| Direction | Input frame | Watt-extra action | Wire output |
| --- | --- | --- | --- |
| ICC -> Watt-extra | `{ "command": "start-profiling", "params": { "types": ["cpu", "heap"] } }` | Starts continuous profiling for the given types on every worker of the pod. | None. This is fire-and-forget. |
| ICC -> Watt-extra | `{ "command": "stop-profiling", "params": { "types": ["cpu", "heap"] } }` | Stops continuous profiling for the given types on every worker of the pod. | None. This is fire-and-forget. |

`types` defaults to `["cpu", "heap"]` when omitted. The commands are
idempotent: starting an already profiling worker or stopping an idle one is
treated as success. `PLT_DISABLE_FLAMEGRAPHS` only sets the boot default to
off: `start-profiling` still activates profiling on such a pod for the
lifetime of the pod.

The outcome is not reported through a command reply. Watt-extra reports the
real profiling state of its workers to the scaler
(`POST /scaler/flamegraphs/states`) periodically and immediately after every
toggle; the UI reads that channel. A Watt-extra that predates these commands
ignores them, never reports state, and the UI presents the pod's profiling
state as unknown.

The toggle only affects the running pod. A restarted or newly scaled pod
boots with the default profiling configuration.

Main accepts both commands through `POST /api/pods/:podId/command`. The
dispatch is coordinated across ICC replicas: any replica accepts the HTTP
request and the one holding the pod's WebSocket delivers it. There is no
fallback to another pod; if no replica holds a connection for the pod, main
returns `503` with `No active connection for machine {podId}`.

### `run-scheduled-job`

This command is sent only through the application WebSocket. ICC dispatches it

**ICC to Watt-extra**

```json
{
  "requestId": "4a55d02b-0a57-4fce-a254-2e259e1c70b8",
  "command": "run-scheduled-job",
  "params": {
    "name": "nightly",
    "callbackUrl": "http://service.plt.local/tasks/nightly",
    "method": "POST",
    "headers": { "content-type": "application/json" },
    "body": { "source": "cron" },
    "source": "config"
  }
}
```

`requestId` is generated by main and is required for the result reply. `name`
is required by the ICC scheduler endpoint. `callbackUrl`, `method`, `headers`,
and `body` are retained for the fallback used with older runtimes. `source` is
either `config` or `application`.

Current runtimes execute `runtime.runSchedulerJob(name)`, covering configured
and application-defined jobs. Older runtimes execute `callbackUrl`: `.plt.local`
hosts are routed through `runtime.inject()`, while other URLs are requested over
HTTP. A non-2xx fallback callback is a failed execution.

**Watt-extra to ICC**

On success, Watt-extra replies on the same WebSocket:

```json
{
  "requestId": "4a55d02b-0a57-4fce-a254-2e259e1c70b8",
  "success": true,
  "result": {}
}
```

On failure, it replies:

```json
{
  "requestId": "4a55d02b-0a57-4fce-a254-2e259e1c70b8",
  "success": false,
  "error": {
    "name": "Error",
    "message": "Scheduled job \"nightly\" failed with HTTP 500"
  }
}
```

`result` and `error` are command-specific objects. Main treats an omitted
`success` as success, but Watt-extra must send an explicit boolean. Main only
accepts a reply when its `requestId` is pending and it comes from the pod to
which that request was dispatched; duplicate or unknown replies are ignored.

Cron invokes the command with:

```
POST /api/applications/{applicationId}/scheduler/run
x-plt-cron-message-id: {messageId}
```

The request body requires `name` and may include the remaining `params` fields.
The immediate `200` response is a dispatch acknowledgement:

```json
{
  "success": true,
  "machineId": "pod-123",
  "data": {
    "triggered": true,
    "requestId": "4a55d02b-0a57-4fce-a254-2e259e1c70b8"
  }
}
```

It does not mean the scheduled job succeeded. Main reconciles the later
WebSocket reply with the cron run identified by `x-plt-cron-message-id`.

### `application-command`

Sends a message to the applications of a pod, through the ITC of its runtime,
and answers with what each said. Watt-extra knows nothing of the message: ICC
names it, and reads the answers. It is how ICC reaches a capability, such as
the Durable Objects of Lavoratore below.

**ICC to Watt-extra**

```json
{
  "requestId": "...",
  "command": "application-command",
  "params": { "application": "objects", "name": "plt:lavoratore:promote", "payload": { "generation": 3 } }
}
```

`name` is the message, which must start with `plt:`, and `payload` what it
carries. Without `application` every application of the runtime is asked, at
the same time. `silent: true` tells Watt-extra not to log the command, for the
ones ICC repeats while somebody looks at a page.

`queue` names a queue: Watt-extra runs the commands of a queue one at a time,
in the order they arrived, so that commands which undo each other, as a drain
and a resume, reach the applications in the order ICC sent them, and a drain
repeated after a resume runs again. Within a queue, a command which repeats the
last one, while that one still runs, joins it. Without a queue every command
runs at once.

A Watt-extra which has the command tells so when it connects, with
`capabilities=application-command` in the query of the WebSocket URL. To a pod
which does not, ICC sends the commands of its time, below.

**Watt-extra to ICC**

```json
{
  "requestId": "...",
  "success": true,
  "result": {
    "applications": { "objects": { "promoted": true, "status": "applied", "generation": 3, "admission": 2 } },
    "skipped": ["front"],
    "errors": {},
    "types": { "objects": "lavoratore", "front": "next" }
  }
}
```

`applications` has the answer of each application, as it gave it, whatever
its value. `skipped` lists the applications which have no handler for the
message, for which the runtime answers `{}`, and `errors` those which failed,
with the message of their error. `types` has the type of each application
which was asked, as its capability tells it: ICC tells from it an application
which was meant to answer from one which could not. `success: false` means
that Watt-extra refused the command: an unknown application, or a name which
does not start with `plt:`. A repeated command joins the one still running.

An older Watt-extra ignores the command, and main reports the missing reply as
a timeout.

### `durable-objects-promote` / `durable-objects-drain`

These commands orchestrate the Durable Objects of Lavoratore applications
(`@platformatic/lavoratore`) across the versions of an application under skew
protection. Control-plane sends them to one pod at a time through
`POST /api/pods/:podId/command`, and the HTTP response carries the pod's
answer: unlike the scheduler command, the caller waits for the reply, within
`PLT_APPLICATION_COMMAND_TIMEOUT`.

They are commands of ICC: main sends each to the pod as an
`application-command` with the message of Lavoratore, `plt:lavoratore:promote`,
`plt:lavoratore:drain`, `plt:lavoratore:resume` or `plt:lavoratore:objects`,
and its parameters as the payload, and makes one answer of those of the
applications (`services/main/lib/durable-objects-commands.js`). The drain and
the resume share a queue. The answers below are the ones main gives to the
services of ICC.

A pod whose Watt-extra did not tell that it has `application-command` is an
older one, which has these four commands itself: main sends them to it as they
are, with the frames below, and the pod makes the answer. Such a pod has none of
the commands added since.

```json
{ "command": "durable-objects-promote", "params": { "generation": 3 } }
{ "command": "durable-objects-drain", "params": { "wait": false, "generation": 3 } }
```

`generation` is the approval generation of the application: an integer which
grows with every approval, persisted by control-plane and shared by every pod
and retry of that approval.

**The answer**

Both commands answer `success: true` once they ran; what they did is in the
`result`. `success: false` with an `error` means the command itself failed: in
watt-extra, in an application, or because no application of the pod handles
it. Every application of the pod is asked, and only the Lavoratore ones answer:
main tells them by their types. A Lavoratore application which has no handler
for the command, i.e. a version which predates it, is listed under `skipped`,
and so is one whose type the pod could not tell, which may be a Lavoratore; the
other applications are of no concern. While an application is listed there the
command is not done, whatever the others answered: the pod is not `promoted`,
not `drained` (it is `partial` at best) and not `resumed`, and ICC sends the
command again. An application which answers `unsupported` answered: it has
nothing to do. A pod with no application which answered or was meant to
promoted, drained or resumed nothing, and the command fails. A promotion
reports whether every application was promoted:

```json
{
  "requestId": "...",
  "success": true,
  "result": {
    "promoted": true,
    "applications": { "objects": { "promoted": true, "status": "applied", "generation": 3, "admission": 2 } }
  }
}
```

`status` is `applied` (the generation applied the classes of the deployment),
`duplicate` (it was applied already), `superseded` (a newer approval was applied
meanwhile), `unadopted` (the catalog of the application is not ordered by ICC)
or `generation-required`. A promotion which did not promote the pod answers
`promoted: false` in the same `result`, and control-plane sends it again
later.

A drain answers `success: true` with the progress of the drain:

```json
{
  "requestId": "...",
  "success": true,
  "result": {
    "status": "draining",
    "applications": { "objects": { "status": "draining" } }
  }
}
```

The drain carries the approval generation of the version which replaced the
draining one. An application drains only once that approval is the last one it
applied: before, it answers `waiting`, which the aggregate reports as
`draining`; after, the version was approved again, and it answers
`superseded`, reported as `partial`.

`status` is `draining` while the pod moves its objects away, then `drained`,
`blocked` (some objects have no eligible target, with their count and
namespaces) or `partial` (some moves failed, with the counts). A Lavoratore
application without Durable Objects placed across pods answers `unsupported`,
which counts as done. With
`wait: false`, which control-plane always sends, the application answers at
once: it starts the drain, or reports the result of the last one, so
control-plane repeats the command on every check until every pod of the
version answers `drained`. Without it the application waits for the drain,
which can take longer than the command timeout.

`durable-objects-resume` ends the drain of a pod, which then receives objects
again. It takes no parameter, and answers
`{ "resumed": true, "applications": { ... } }`, with `skipped` for the
applications which were meant to answer and did not: `resumed` is then false,
since such an application can still be draining. The scaler sends it around a scale down,
see [Durable Objects](durable-objects.md#scale-down): once per deployment to a
pod it is about to drain, which tells that the pods can be resumed, and to the
drained pods which were not removed. Watt-extra runs the drains and the resumes of a pod one at a
time, in the order they arrived, see the queue above.

Main accepts these commands from the services of ICC only, the
control plane and the scaler, not from a user.

### `durable-objects-list`

Asks a pod for the Durable Objects it holds. It is sent like the commands
above, to one pod at a time, and its answer is awaited. It changes nothing in
the pod. The scaler sends it to choose the pods to remove on a scale down, the
ones which hold the fewest objects.

```json
{ "command": "durable-objects-list", "params": {} }
```

The Durable Objects page sends it to the pod somebody looks at, for a page of
its objects by name: `{ "order": "name", "offset": 40, "limit": 20 }`, with
`className` for the objects of a class and `prefix` for those whose name
starts with it, or whose ID is it. `total` then counts the objects which
match.

With `application` in its parameters, only that application of the pod is
asked: main names it in the frame, not in the message. So do the commands
which read from the index of Lavoratore, `durable-objects-index`
(`plt:lavoratore:objects:index`, a page of the objects of a class),
`durable-objects-classes` (`plt:lavoratore:classes`, the classes with the
number of their objects), `durable-objects-members`
(`plt:lavoratore:members`) and `durable-objects-diagnose`
(`plt:lavoratore:diagnose`): they answer
`{ "applications": { ... } }`, with what each application said.

Main sends it as an `application-command` with the message
`plt:lavoratore:objects`, marked `silent`, and answers with the objects of the
applications which listed theirs:

```json
{
  "requestId": "...",
  "success": true,
  "result": {
    "total": 2,
    "truncated": false,
    "applications": ["objects"],
    "objects": [
      { "application": "objects", "className": "Counter", "internal": false, "id": "5855...b4c0", "name": "b", "state": "active", "storageBytes": 12288, "webSockets": 0, "inflight": 0, "lastUsed": 1794999600000 }
    ]
  }
}
```

`state` is `active`, or `hibernated` for an object evicted while its
hibernatable WebSockets stay open. An application lists at most its 1000 most
recently used objects: `total` counts them all, and `truncated` tells when some
are missing. `applications` are those which listed their objects, even none,
and `skipped` those whose Lavoratore predates the message: a pod where none
listed and some were skipped cannot list, one where some listed misses the
objects of the skipped ones, and one where all listed and `objects` is empty
holds no object. A watt-extra which predates the command does not answer it.

## Delivery and failure semantics

- Main returns `503` if no ICC instance has an open connection for the
  application within `PLT_APPLICATION_COMMAND_TIMEOUT` (5 seconds by default).
- The accepted scheduler command remains deliverable for
  `PLT_APPLICATION_COMMAND_TTL` (60 seconds by default), even after the HTTP
  caller times out.
- Main waits `PLT_APPLICATION_COMMAND_RESULT_TIMEOUT` (15 minutes by default)
  for the result after dispatch. A missing reply or socket close records the
  cron run as failed.
- Delivery is at least once. ICC can send the command again after a lease-owner
  failure; cron accepts only the first result reported for a run.

See [Watt cron detection and coordination](./watt-cron-coordination.md) for
the Redis/Valkey coordination and cron reconciliation details.
