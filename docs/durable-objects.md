# Durable Objects under skew protection

Applications built with [Lavoratore](https://github.com/platformatic/lavoratore)
run Cloudflare-style Durable Objects on Watt. Under skew protection, the
versions of such an application run as separate Deployments but share one
cluster of Durable Objects: the same Valkey, key prefix and replica. Each
object has one owner at a time, and the versions forward calls to it. ICC
decides which version receives new and moved objects, through its approvals,
and tears a version down only once its objects moved to the newer one.

This page describes what control-plane, main and Watt-extra do for these
applications. The protocol with the pods is in
[watt-wire-commands.md](./watt-wire-commands.md); the behaviour of the
application itself is in the Lavoratore documentation (`durable-objects.md`,
"Deployments and promotion").

## Detection

Nothing is declared at deploy time. After the runtime starts, Watt-extra
reports the state of the pod with the type of every application, and
control-plane records it with the deployment. A version whose pods run an
application of type `@platformatic/lavoratore` is handled as below; every other
version is unchanged. The expire policies stay the two existing ones,
`http-traffic` and `workflow`: they decide when nobody needs the version
anymore, and the drain of its objects is an extra condition for tearing it
down.

Everything on this page needs skew protection (`PLT_FEATURE_SKEW_PROTECTION`):
without it ICC tells the pods nothing and sends no command, and the application
orders its deployments itself.

## Staging and promotion

A version registered under a policy with `requiresApproval` starts `staged`.
The registration response of its pods carries `durableObjects: { staged: true }`,
and Watt-extra starts the Lavoratore applications of the pod with
`placement.promoted: false`: the pod receives no objects and its workers
forward the calls to the owners. A pod of an active version gets
`staged: false`. The first promotion with a generation which reaches the
catalog of the application adopts it: from then on the approvals of ICC order
its deployments, and the `durable-objects:apply` command needs `--approval`. The flag is returned for every version
under skew protection, since registration happens before ICC knows the types
of the applications; Watt-extra applies it to Lavoratore applications only,
and an older Watt-extra ignores it.

A pod whose registration is refused, for example because its version label is
already bound to another image, is part of no accepted version. The refusal
(a 4xx answer) carries `durableObjects: { staged: true }` next to the usual
error, and Watt-extra starts the Lavoratore applications of the pod staged, so
it receives no objects. Watt-extra keeps retrying the registration: once ICC
accepts the pod, it promotes it as any other pod of an active version. A
failure of ICC itself, or an ICC which cannot be reached, tells the pod
nothing, and it starts as it would without ICC. An older Watt-extra ignores
the field.

When a version becomes active, by approval, by promotion of a draining version
(a rollback) or by confirmation of a pending apply, control-plane assigns it
the next **approval generation** of the application: an integer which grows
with every activation, persisted in `approval_generations` and bumped under
the application lock, so it follows commit order. It is recorded on the
version (`version_registry.approval_generation`), for every version, since the
pods' types may not be known yet at that moment.

After the commit, control-plane sends `durable-objects-promote` with the
generation to every pod of the version known to run Lavoratore, through main.
The pod applies the Durable Object classes of its deployment under that
generation and promotes itself; it answers whether it did. A pod which
acknowledged the generation is recorded (`instances.promoted_generation`) and
is not asked again. Every other pod is asked again:

- when it reports `running` after connecting or reconnecting to main, and when
  its state arrives, so a replacement or scale-up pod of an approved version
  receives the existing approval without a new one;
- from the leader, every `PLT_SKEW_CHECK_INTERVAL_MS`, for every active
  version, so a lost message or a refused promotion (the pod had not adopted
  the catalog yet, or its apply failed) is retried.

The pods of a version are those which registered with its deployment, found by
the `platformatic.dev/deployment-id` label ICC sets on every pod at
registration, not by the labels of the workload, which an external deployment
names as it likes. One which exists but lost its connection stays in the set and
counts as unreachable, so a version is never retired around it: a workload shared by several versions, or
carrying two images during an in-place rollout, never has the pods of one
commanded for another. An in-place rollout to a new image gives the active
version a new generation, so the pods of the new image are admitted.

A promotion which reaches the pods late, after a newer approval was applied,
is reported by the pod as `superseded` and changes nothing: the newer version
stays the newest. Pods of a staged version are never promoted; pods of a
draining version are reached by the drains below.

## Retiring a version

When a version is demoted to `draining`, control-plane asks every pod of it to
drain its objects, at once, as a deferred action of the transition. The pods
move their objects to the active version in parallel and report their
progress; the rebalancer inside the cluster does the same, round after round,
so the drain mostly finds the work done. The draining checker then, on every
check:

- sends `durable-objects-drain` to every pod of the version again, with
  `wait: false` and the generation of the active version, so that a pod drains
  only once the new version receives objects and refuses a drain which arrives
  after a rollback, and records the answers in `version_registry.drain_status` and
  in the audit (`durable-objects-drain`, once per change). A pod answers
  `draining`, `drained`, `blocked` (objects without an eligible target, with
  their count and namespaces) or `partial` (failed moves);
- applies the expire policy of the version as before, grace period, traffic
  window and policy check. The version is torn down only when the policy says
  so **and** every pod answered `drained`;
- past the max-alive time (`PLT_SKEW_HTTP_MAX_ALIVE_MS` or the workflow value),
  a version whose objects are not drained is marked **overdue**
  (`version_registry.overdue_at`, audit `overdue`) and a critical notification
  is sent, once. It is not killed: it keeps serving the objects it could not
  move, since killing it would lose their warm handover;
- the manual expiry (`POST /applications/:id/versions/:v/expire`) is the forced
  path: it records the audit `forced` with the last drain status, then tears
  the version down as usual. The pods drain what they can during their
  shutdown grace period, and the remaining objects restart on the newer version
  from their replicas.

In advise mode ICC drains the version too: the drain is a command to the
application, not a change to the cluster, and a version is draining only once
the customer applied the new one and ICC observed it live. The recommendation
to expire waits until every pod answered `drained`, so the customer tears down
a version which is empty; past max-alive an undrained version is reported as
overdue instead. The teardown itself stays with the customer. The `maxVersions`
limit still expires the oldest draining versions without waiting for their
drain.

## Scale-down

Scaling a version down is not driven by ICC yet. The pods removed by the
ReplicaSet drain their objects at shutdown, within `placement.drainTimeout` of
the application, which must stay below the termination grace period of the pod.
Objects left behind recover on demand on another pod from their replica once
the record of the member expires. Draining the chosen pods before the replica
count changes, and steering the ReplicaSet to remove those pods, is future work
in the scaler and machinist.

## Operations

- `durable-objects-drain`, `overdue` and `forced` appear in the version audit
  with their details.
- The counters live in `approval_generations` (one row per application label),
  `version_registry.approval_generation`, `version_registry.drain_status`,
  `version_registry.overdue_at` and `instances.promoted_generation`
  (migration 010).
- A pod whose Watt-extra or Lavoratore predates these commands never
  acknowledges a promotion and never answers a drain: its version stays in its
  state, and the audit shows the retries. Upgrade the image.
