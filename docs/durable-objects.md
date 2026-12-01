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
The registration response of its pods carries the context of the deployment,
`context: { version: { staged: true } }`, which Watt-extra gives to the
applications of the pod as it is, in the `PLT_DEPLOYMENT_CONTEXT` variable
(and `durableObjects: { staged: true }`, for a Watt-extra which predates the
context, and stages the Lavoratore applications itself),
and the Lavoratore applications of the pod, which read it, start staged: the pod receives no objects and its workers
forward the calls to the owners. A pod of an active version gets
`staged: false`. The first promotion with a generation which reaches the
catalog of the application adopts it: from then on the approvals of ICC order
its deployments, and the `durable-objects:apply` command needs `--approval`. The flag is returned for every version
under skew protection, since registration happens before ICC knows the types
of the applications; every application of the pod receives it, Lavoratore reads it,
and an older Watt-extra ignores it.

The order of the upgrades matters, for a pod of a staged version to start
staged:

1. ICC first. It speaks to both generations of Watt-extra: it sends both forms
   of the staging, and the commands each understands. An older ICC knows only
   the former ones, which a newer Watt-extra ignores.
2. Then the images, with Watt-extra and Lavoratore together: a Watt-extra which
   gives the context needs a Lavoratore which reads it
   (`PLT_DEPLOYMENT_CONTEXT`). With an older Lavoratore, which waits for its
   configuration to be patched, nobody stages the pod.

In either wrong combination the pod of a staged version starts as an active
one, and receives objects before its approval. Control-plane tells the second
case when a pod reports its state: a Watt-extra which gives the context, told by
its capabilities, next to a Lavoratore before `PLT_SKEW_MIN_LAVORATORE_VERSION`
(`0.12.1`) is logged as an error, with the applications. It is a warning, not a
refusal: by then the pod runs. The first case cannot be seen from the newer
side. Build the images with both packages at a version which has the context.

A pod whose registration is refused, for example because its version label is
already bound to another image, is part of no accepted version. The refusal
(a 4xx answer) carries `context: { version: { staged: true } }` next to the usual
error, and the Lavoratore applications of the pod start staged, so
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

When the scaler lowers the replica count of an application with Durable
Objects, it chooses the pods to remove, drains them while they still run, and
asks the provider to remove those pods and not others:

1. It asks every running pod of the controller how many objects it holds,
   with `durable-objects-list`, and chooses the pods which hold the fewest, as
   many as the count goes down by, so that the fewest objects move. Among the
   pods which hold as many, the newest go first, and those which cannot tell
   last. Machines which did not start yet are expected to go first, so fewer
   running pods are chosen when there are some. Only the machines which
   machinist reports as controlled by that controller are considered: its
   labels can also match the pods of another one. Each pod is judged by the
   deployment it registered with, not by the one of the controller: during an
   in-place rollout the pods of two versions share a controller, and only
   those of a deployment which runs Lavoratore and whose version is active are
   chosen.
2. It checks that the pods of each deployment can be resumed, by sending
   `durable-objects-resume` to one of the chosen pods, once per deployment. A
   pod which is not draining answers that it resumed, and nothing changes. When
   the pod does not answer, i.e. its Watt-extra predates the command, no pod of
   the deployment is drained.
3. It sends the chosen pods `durable-objects-drain` with `wait: false`, and
   again every `PLT_SCALER_DURABLE_OBJECTS_DRAIN_POLL_MS` (2 seconds) until
   they answer `drained`. The whole preparation, from the first read of the
   control plane and of machinist, takes
   `PLT_SCALER_DURABLE_OBJECTS_DRAIN_TIMEOUT_MS` at most (20 seconds), with
   the pods asked ten at a time. When the time runs out the count is
   lowered all the same: the pods finish draining while they stop, within
   `placement.drainTimeout` of the application, as any pod which is removed.
4. It lowers the count through machinist, naming the pods which took the drain
   as the machines to `remove`. Machinist answers with `removal`, which tells
   whether it could ask the provider for them: on Kubernetes they get the
   lowest pod deletion cost, which is a preference, and on ECS the other tasks
   are protected from the scale in. The scaler does not depend on which it is.
5. A pod which was sent a drain and is not removed receives no objects until
   it restarts, so it is resumed. Every such pod is tracked from before the
   command leaves, whatever it answered, until it is gone or confirmed that it
   resumed. It is resumed at once when machinist could not ask for it
   (`steered` is false, or machinist predates `remove` and answers no
   `removal`), when it did not take the drain, or when the count could not be
   lowered; and after `PLT_SCALER_DURABLE_OBJECTS_VERIFY_DELAY_MS` (60 seconds)
   when machinist could, if it is still there. A pod which does not confirm is
   asked again every `PLT_SCALER_DURABLE_OBJECTS_RECONCILE_MS` (10 seconds),
   for 30 minutes at most.

Whatever does not apply or fails, the count is lowered as without Durable
Objects: an application whose pods reported no Lavoratore service, a pod which
is not connected, a control plane or a main service which does not answer.
`PLT_SCALER_DURABLE_OBJECTS_DRAIN_TIMEOUT_MS=0` turns all of it off.

A newer decision for the controller supersedes a scale down which is still
draining: a higher minimum, a scale up for load, another scale down, or a
decision to keep the count. The one in progress stops, resumes the pods it
drained and writes nothing, neither to the provider nor to ICC, and the newer
one runs after it. So the requests which name machines for a controller also
reach machinist one at a time, as it requires.

A pod is resumed only by the scale down which drained it last: a later one
which drains the same pod takes it over, and the check of the earlier one
leaves it alone. The pods of a version which is being retired, i.e. draining
or expired, are drained by the control plane, which waits for them before the
version is torn down: the scaler neither drains nor resumes them, and lowers
the count of such a version as without Durable Objects.

Limits of this version:

- It is done by the leader of the scaler, which takes all the scaling
  decisions but one: a scale configuration saved through another replica of
  ICC is applied by that replica, which lowers the count without draining.
  Such a decision is not ordered with a scale down the leader is preparing.
- A scale down which removes more than 100 machines, which is what machinist
  takes, lowers the count without draining.
- The scale down of a controller waits for the drain, for 20 seconds at most.
  A scale up of the same controller decided meanwhile stops it, and waits for
  it to stop, which is quick.
- When several decisions wait behind a scale down which is draining, they run
  in the order they wake up in, not the one they were asked in.
- The pods to resume are kept in the memory of the scaler. If ICC restarts
  while a drained pod which the provider did not remove waits to be resumed,
  that pod stays drained until it restarts.
- A version which starts being retired just after the scaler checked that it
  is active can have a pod resumed under it: the check and the resume are two
  steps. The window is the time of one command. Closing it needs the pod to
  know which drain a resume ends, which Lavoratore does not have yet. For the
  same reason the check that the pods can be resumed sends a real resume.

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

## The Durable Objects page

A Watt running a Lavoratore application has a **Durable Objects** entry in its
sidebar. The page has two tabs:

- **Namespaces**: the classes, each with the application exporting it, since
  two applications of a Watt can export a class with the same name, and with
  its active and hibernated objects,
  the storage of the active ones, the calls per second, the share of failing
  calls and the p95 duration. A class opens its page: its objects, and its
  charts over 15 minutes, 1, 6 or 24 hours: calls and errors, duration
  percentiles, objects, storage, activations and evictions, event CPU time and
  replication time.
- **Deployments**: the versions running Durable Objects, with the generation
  of their approval, the pods which acknowledged it, and the drain of a
  retiring version: objects moved, left, blocked with their namespaces, failed,
  and whether it is overdue, and with the objects placed on its pods and
  those in memory. A version opens the list of its pods, each with its state
  (promoted, not promoted, draining, drained) and its numbers; the active
  version is open by default, and a pod leads to its page.

The two sources of the page fail apart. Without the metrics the deployments
are still shown, the numbers are missing rather than zero, and a notice says
so; when a refresh fails after one succeeded, the last numbers stay with their
age. Without skew protection ICC does not order the deployments and promotes
no pod: the pods then show the status they report, not a promotion.

The versions and their pods come from control-plane
(`GET /applications/:id/durable-objects`), so the Deployments tab works
without Prometheus, with no numbers for the pods. The numbers come from the `lavoratore_do_*` metrics of the pods,
read by the metrics service (`GET /apps/:appId/durable-objects` and
`.../durable-objects/charts?namespace=&window=`). The class of the objects is
the `namespace` label of those metrics, which Prometheus stores as
`exported_namespace` when the scrape keeps the namespace of the target: both
are read. The application is their `serviceId` label. The numbers are per class, not per object.

The objects themselves are listed a page at a time, and no page asks every
pod: one pod is asked, whatever the number of the pods and of the objects.

- The Namespaces tab lists every class of the Lavoratore applications, with
  the objects it has in all, read through any pod with the
  `durable-objects-classes` command
  (`GET /applications/:id/durable-objects/classes`). The metrics have a class
  only once a pod activated one of its objects, and count what is in memory:
  alone, they miss the classes which are idle. The other columns of a class
  are those of the metrics, zero for a class they do not have. With a
  Lavoratore which predates the `plt:lavoratore:classes` message the tab
  lists the classes of the metrics, without their total.
- The page of a namespace lists the objects of the class, all of them or those
  in memory, with the pod each is placed on. It reads the index Lavoratore
  keeps in Valkey, through any pod, with the `durable-objects-index` command
  (`GET /applications/:id/durable-objects/namespaces/:namespace/objects`): the
  objects which are on no pod, i.e. the idle ones, are listed too. It needs
  Lavoratore 0.13 or later with the coordinator placement, and says so
  otherwise.
- The Deployments tab shows the objects placed on each pod and on each
  version, from the members Lavoratore keeps in Valkey, read through any pod
  with the `durable-objects-members` command
  (`GET /applications/:id/durable-objects/members`). A pod of the active
  version which moves its objects away, i.e. which a scale down removes, is
  shown as draining. The expired versions are listed too, closed.
- The page of a pod lists the objects it holds, the active and the hibernated
  ones, by name, asked to that pod alone with the `durable-objects-list`
  command (`GET /applications/:id/durable-objects/pods/:podId/objects`), and
  how much room the pod has left in memory.

A pod which has no connection, or which fails, is passed over for the next
one, three at most, best first: the promoted pods of the active version, its
others, then those of the other versions. Control-plane stores nothing. Each
object has its name when it is known, its ID, its state (active, hibernated,
or idle), the size of its database and its open WebSockets. The lists are
searched by the start of a name, or by a whole ID, and are in the order of
the names: there is no other search and no other order. When an object was
last used is known only to the pod which holds it, and is not shown: showing
it for the objects of a class would mean asking the pod of every object of
the page. The storage of an object cannot be browsed.
