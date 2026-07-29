# Universal Scheduler Implementation Plan

## Goal

Separate the scheduler from the pattern predictor and user-schedule business logic.

The pattern predictor and user-schedule plugin keep their own entities, APIs, lifecycle, and
presentation data. Both create a related `schedule` using one stable scheduler contract. The
scheduled-slot builder reads only schedules and produces `scheduled_slots`. The enforcement tick
reads only `scheduled_slots`.

```text
suggestions ───────┐
                   ├── schedules ── scheduled-slot builder ── scheduled_slots ── enforcement
user_schedules ──┘
```

The scheduler must not:

- Query `suggestions` or `user_schedules`.
- Import the pattern predictor or user-schedule libraries.
- Understand pattern scope names such as `dow`, `dom`, `eom`, `biweekly_dow`, or `p14`.
- Know why one schedule has a higher priority or more keys than another.
- Own prediction generation or source-entity lifecycle.

Changing the meaning of existing schedules after a cluster-timezone or time-window-duration
configuration change is outside this refactor. Do not add recompilation behavior until that policy
is discussed separately.

## Agreed domain model

### Schedule

`schedules` is the scheduler-owned representation. It contains everything required to expand and
compose a schedule, but no source-specific presentation data.

```js
{
  id,
  applicationId,
  minPods,
  priority,
  keys,
  startsAt,
  durationMinutes,
  timezone,
  rrules,
  expiresAt,
  isActive,
  createdAt,
  updatedAt
}
```

Rules:

- `keys` is a sorted, unique array of opaque strings.
- `priority` is an integer. A higher priority wins before keys are considered.
- `rrules` is an array of RRULE strings with **AND** semantics.
- Every RRULE uses the same `startsAt` and `timezone`.
- An empty `rrules` array means one occurrence at `startsAt`.
- `durationMinutes` is positive and must be a multiple of the configured time-window duration in
  minutes.
- `expiresAt`, when present, excludes occurrences starting at or after that instant.
- `expiresAt` is calculated for one-shot and finite RRULE schedules. It is null only for
  schedules that can continue indefinitely.
- `isActive` represents explicit activation or cancellation. Time passing does not mutate it.
- Reads include only schedules where `isActive` is true and `expiresAt` is either null or later
  than the query time.

Initial priorities:

```js
const DAILY_SCHEDULE_PRIORITY = 0
const PATTERN_SCHEDULE_PRIORITY = 10
const USER_SCHEDULE_PRIORITY = 20
```

The numbers have no meaning outside their ordering.

### Suggestion

`suggestions` remains owned by the pattern predictor. Every suggestion references one schedule.
Suggested schedules are inactive. Accepting a suggestion creates a separate frozen active
suggestion and active schedule; the latest suggested row remains available behind it.

```js
{
  id,
  scheduleId,
  applicationId,
  identity,
  name,
  timeWindowNumber,
  minPods,
  unclampedMinPods,
  status,
  details,
  distribution,
  acceptedAt,
  endedAt,
  createdAt,
  updatedAt
}
```

The suggestion owns the value shown by its API. The related schedule keeps a synchronized copy of
`minPods` for the scheduler, together with recurrence, priority, keys, and active limit.

### User schedule

`user_schedules` remains the user-owned entity. It references the scheduler representation and
keeps only its source-specific fields.

```js
{
  id,
  scheduleId,
  applicationId,
  name,
  minPods,
  status,
  endedAt,
  createdAt,
  updatedAt
}
```

The user schedule owns the value shown by its API. The related schedule keeps a synchronized copy
of `minPods` for the scheduler, together with start, duration, timezone, recurrence, priority, and
keys.

Duplicating `minPods` is intentional. Suggestions and user schedules are frequently returned to
the frontend, while schedules form the stable scheduler boundary. Every write must update both
copies in one transaction.

### Scheduled slot

`scheduled_slots` remains derived and replaceable.

```js
{
  id,
  applicationId,
  scheduleId,
  slotStart,
  slotEnd,
  timeWindowNumber,
  minPods,
  unclampedMinPods,
  createdAt
}
```

It has one non-null `scheduleId`. It no longer has separate suggestion and user-schedule owner
columns.

## Universal recurrence contract

Use RRULE as the standard recurrence primitive and add only one composition rule: every RRULE in a
schedule must match the occurrence.

Examples:

```js
// Every day
['FREQ=DAILY']

// Every Monday
['FREQ=WEEKLY;BYDAY=MO']

// The 15th of every month
['FREQ=MONTHLY;BYMONTHDAY=15']

// Last day of every month
['FREQ=MONTHLY;BYMONTHDAY=-1']

// Monday and the 15th
[
  'FREQ=WEEKLY;BYDAY=MO',
  'FREQ=MONTHLY;BYMONTHDAY=15'
]

// Last day of the month and day 28: only non-leap Februaries
[
  'FREQ=MONTHLY;BYMONTHDAY=-1',
  'FREQ=MONTHLY;BYMONTHDAY=28'
]
```

The intersection is evaluated over concrete occurrence timestamps in the schedule timezone. This
avoids trying to merge conditions into one RRULE, which cannot represent every current pattern.

### Pattern conversion

The pattern predictor converts its scopes before saving a schedule:

| Pattern scope | Schedule recurrence |
| --- | --- |
| Baseline | `FREQ=DAILY` |
| `dow` | `FREQ=WEEKLY;BYDAY=...` |
| `dom` | `FREQ=MONTHLY;BYMONTHDAY=...` |
| `eom` | `FREQ=MONTHLY;BYMONTHDAY=-1` |
| `biweekly_dow` | Anchored `FREQ=WEEKLY;INTERVAL=2;BYDAY=...` |
| `p14` | Anchored `FREQ=DAILY;INTERVAL=14` |

The converter:

1. Converts each scope into one RRULE.
2. Finds a matching wall-clock occurrence at or before schedule creation and uses it as `startsAt`.
3. Uses the cluster timezone.
4. Uses the configured time-window duration as `durationMinutes`.
5. Normalizes the specificity keys.

The converter must add implied keys before crossing the scheduler boundary. For example, a
biweekly Monday schedule includes both:

```js
['dow|1', 'biweekly_dow|2']
```

The scheduler compares strings only. It does not know that `biweekly_dow|2` implies `dow|1`.

### User conversion

The user-schedule plugin converts user input as follows:

```js
const expiresAt = getScheduleExpiresAt(startsAt, durationMinutes, rrule)

{
  startsAt,
  durationMinutes,
  timezone,
  rrules: rrule ? [rrule] : [],
  expiresAt,
  priority: USER_SCHEDULE_PRIORITY,
  keys: []
}
```

The user-schedule HTTP API accepts `startsAt`, `durationMinutes`, `rrule`, and `timezone`.
The RRULE and timezone are stored without conversion. Occurrences are expanded in that timezone,
so the schedule follows the user's wall clock and its DST rules. Creation returns only the new
user-schedule ID.

User-schedule validation remains responsible for input rules such as time-window alignment, duration,
timezone validity, and RRULE validity.

`getScheduleExpiresAt` returns:

- `startsAt + durationMinutes` for a one-shot schedule.
- The end of the last occurrence for an RRULE bounded by `COUNT` or `UNTIL`.
- `null` for an unbounded RRULE.

For an accepted algorithm suggestion, the optional accepted-until value becomes `expiresAt`.
There is no expiration update: source and scheduled-slot queries exclude the schedule once this
time passes.

## Scheduled-slot composition

The schedule expander returns concrete candidates:

```js
{
  scheduleId,
  applicationId,
  slotStart,
  slotEnd,
  minPods,
  priority,
  keys
}
```

For each `slotStart`, the composer:

1. Finds the highest priority among matching candidates.
2. Removes candidates below that priority.
3. Removes a candidate when another remaining candidate has a strict superset of its keys.
4. Selects the highest `minPods` among the remaining incomparable candidates.
5. Uses `scheduleId` as a stable deterministic tie-breaker when values are equal.
6. Saves the selected value as `unclampedMinPods`.
7. Clamps it into the current application hard limits and saves the result as `minPods`.

Examples:

```js
daily.keys = []
monday.keys = ['dow|1']
day15.keys = ['dom|15']
mondayAnd15.keys = ['dom|15', 'dow|1']
p14.keys = ['p14|4']
```

- `mondayAnd15` dominates `monday` and `day15`.
- `mondayAnd15` and `p14` are incomparable, so the higher `minPods` wins.
- A user schedule wins before key comparison because it has a higher priority.
- Overlapping user schedules have equal priority and empty keys, so the higher `minPods` wins.

This reproduces the current behavior without exposing pattern concepts to the composer.

## Module responsibilities

### `plugins/planner/suggestions.js`

- Own suggestion persistence and lifecycle.
- Build suggestion API objects.
- Convert generated patterns to the universal schedule contract.
- Create inactive schedules with generated suggestions.
- Copy a suggested schedule into a frozen active schedule on acceptance.
- Disable the related schedule on cancellation.
- Exclude outdated accepted suggestions through their related schedule instead of changing them to
  an `expired` status.
- Lock the candidate row during acceptance and reject it only when another non-outdated accepted
  schedule currently exists for its application and identity.
- Replace candidates by deleting their obsolete schedule rows so the source rows are removed by
  the foreign-key cascade; never delete only the suggestion and leave an orphan schedule.
- Never build or resolve scheduled slots directly.
- Never query `user_schedules`.

### `plugins/planner/user-schedules.js`

- Own user-schedule persistence and lifecycle.
- Validate and parse user-schedule input.
- Convert user-schedule input to the universal schedule contract.
- Create the user-schedule entity and related schedule together.
- Represent an edit as cancellation followed by creation so the old user schedule remains in
  history.
- Disable the related schedule on cancellation.
- Exclude outdated user schedules through their related schedule instead of running an
  expiration mutation.
- Never build or resolve scheduled slots directly.
- Never query `suggestions`.

### `plugins/planner/scheduler.js`

Keep this plugin source-neutral.

Decorators:

```js
updateAppScheduledSlots(applicationId, updateScheduleSources, now)
getAppScheduledSlots(applicationId, fromTs, toTs)
startScheduler()
stopScheduler()
```

`updateAppScheduledSlots` is the transactional boundary:

1. Begin a database transaction.
2. Run the source-provided mutation.
3. Read active schedules for the application.
4. Expand and compose them.
5. Replace the application's scheduled slots.
6. Commit everything together.

This multi-step function is appropriate because the source mutation and scheduled-slot replacement form one
atomic invariant.

The plugin must not import either source library or query either source table.

### `lib/scheduler/schedule-occurrences.js`

- Expand the universal recurrence contract.
- Intersect multiple recurrence rules.
- Preserve current wall-clock timezone and DST behavior.
- Split an occurrence duration into configured time-window slots.
- Contain no entities, Fastify instance, logger, or store access.

This is substantial scheduling logic and belongs in `lib`.

### `lib/scheduler/schedule-composer.js`

- Resolve priority.
- Resolve strict key-set containment.
- Resolve incomparable schedules by maximum pod count.
- Return selected schedule ownership and unclamped pod count.
- Contain no source-specific vocabulary.

### `plugins/planner/scheduler.js`

Own periodic enforcement and scheduled-slot regeneration:

- Keep scheduler-owned reads and background operations private.
- Expose only operations used by routes or other plugins.
- List application IDs from scheduler-owned data.
- Read the current scheduled slot.
- Set or clear Valkey soft limits.
- Enforce the effective scaling limits.
- Rebuild scheduled slots.
- Keep the next cluster-midnight regeneration time in scheduler memory.
- Retry failed regeneration calls with bounded exponential backoff.
- Process prediction applications sequentially.
- Run regeneration and enforcement through one scheduler loop under leader ownership.

Source plugins write their related schedule entities in the same transaction as their own entities.
Algorithm-generated schedules rely on the algorithm's output contract.

### Routes

Routes continue to own HTTP parsing and serialization. Plugins return domain objects. Join the
related schedule and flatten its fields where the frontend entity needs scheduler-owned data. The
database schema must not dictate the HTTP shape.

Canonical APIs:

```text
GET  /applications/:applicationId/suggestions
GET  /applications/:applicationId/user-schedules
POST /applications/:applicationId/suggestions/:suggestionId/accept
POST /applications/:applicationId/suggestions/:suggestionId/cancel
POST /applications/:applicationId/user-schedules
POST /applications/:applicationId/user-schedules/:userScheduleId/cancel
```

- `GET .../suggestions` returns suggested and active algorithm suggestions.
- `GET .../user-schedules` returns active user schedules.
- Accept/cancel under `suggestions` operates only on algorithm suggestions.
- Create/cancel under `user-schedules` operates only on user schedules.
- There is no user-schedule update API. Editing means cancel plus create.

The intentional user-schedule API change is:

```js
// Before
{ dtstart, dtend, rrule }

// After
{ startsAt, durationMinutes, rrule, timezone }
```

The frontend combines active suggestions and user schedules for presentation. The source APIs
remain independent.

Every operation must validate `applicationId`; an ID from another application must not be accepted,
cancelled, updated, or returned.

## Database migration

Create a new `027.do.sql` and `027.undo.sql`. Do not modify migrations `021` through `026`.

### Create `schedules`

```sql
CREATE TABLE schedules (
  id               uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  application_id   uuid NOT NULL,
  min_pods         integer NOT NULL,
  priority         integer NOT NULL,
  keys             text[] NOT NULL DEFAULT '{}',
  starts_at        timestamptz NOT NULL,
  duration_minutes integer NOT NULL,
  timezone         varchar(64) NOT NULL,
  rrules           text[] NOT NULL DEFAULT '{}',
  expires_at     timestamptz,
  is_active        boolean NOT NULL DEFAULT false,
  created_at       timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at       timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT schedules_min_pods CHECK (min_pods >= 1),
  CONSTRAINT schedules_duration CHECK (duration_minutes > 0)
);

CREATE INDEX schedules_app_active
  ON schedules (application_id, is_active, expires_at);
```

Validate user-provided time-window alignment, RRULE contents, and timezone in the user-schedule
plugin because those rules depend on runtime configuration or parsing libraries. Do not repeat
those checks in routes or scheduler libraries.

### Update `suggestions`

- Add `schedule_id`, unique and non-null, referencing `schedules(id) ON DELETE CASCADE`.
- Add `name`.
- Rename `slot_of_day` to `time_window_number`.
- Rename `value` to `min_pods`.
- Rename `unclamped_value` to `unclamped_min_pods`.
- Remove scheduling fields now owned only by `schedules`: `scope_keys` and `until`.
- Remove `expired` from the status constraint. Accepted suggestions remain `active` in history
  after their schedule becomes outdated.
- Keep candidate uniqueness by `(application_id, identity)`.
- Remove the partial unique index for active rows because multiple historical accepted rows may
  share an identity after their schedules end naturally.
- Add a non-unique `(application_id, identity, status)` index for accepted-history lookups.
- Enforce one currently usable acceptance in the accept transaction after locking the candidate
  row.

### Update `user_schedules`

- Add `schedule_id`, unique and non-null, referencing `schedules(id) ON DELETE CASCADE`.
- Keep `application_id`, `name`, `min_pods`, status, and lifecycle timestamps.
- Remove `dtstart`, `dtend`, `rrule`, and `timezone`.

### Update `scheduled_slots`

- Keep one non-null `schedule_id` referencing `schedules(id)`.
- Remove `suggestion_id`.
- Rename `slot_of_day` to `time_window_number`.
- Rename `value` to `min_pods`.
- Rename `unclamped_value` to `unclamped_min_pods`.
- Preserve the unique `(application_id, slot_start)` constraint.

### Existing branch data

SQL cannot correctly convert pattern scopes into anchored recurrence intersections because the
conversion needs runtime timezone and time-window configuration.

The feature has not shipped and there is no production schedule history. Migration `027` should
therefore clear `scheduled_slots`, `suggestions`, and `user_schedules` before applying their
non-null schedule references. Predictions will regenerate suggestion candidates.

If this assumption changes before implementation, stop and write an application-level backfill
instead of truncating source history.

## Implementation sequence

### 1. Lock the pure scheduler contract with tests

Add tests before changing plugins:

- One-shot recurrence.
- Daily, weekday, day-of-month, and end-of-month recurrence.
- Multiple recurrence rules use intersection, not union.
- `eom AND dom|28` matches only non-leap February.
- Biweekly and 14-day anchors remain stable across rebuild dates.
- Cluster timezone and DST behavior matches the current tests.
- Multi-window occurrences split into the correct slots.
- `expiresAt` excludes a slot starting exactly at the limit.
- One-shot and finite RRULE schedules calculate `expiresAt`.
- Active-schedule queries exclude outdated schedules without changing their source status.
- A candidate becomes visible and can be accepted again after the previous accepted schedule ends.
- Concurrent accepts for one identity create only one non-outdated accepted schedule.
- Invalid recurrence, timezone, duration, and unsorted/duplicate keys are rejected.

Add composer tests:

- Higher priority wins even with lower `minPods`.
- Strict key superset wins even with lower `minPods`.
- Incomparable keys use maximum `minPods`, including sets with different lengths.
- Equal keys use maximum `minPods`.
- Empty baseline keys are dominated correctly.
- Equal values use deterministic schedule ownership.

### 2. Add migration `027`

- Create `schedules`.
- Transform the three existing source and scheduled-slot tables.
- Regenerate Platformatic entities and verify camel-cased field names.
- Add migration and entity smoke tests.

### 3. Add the schedules plugin

- Read environment configuration once at plugin initialization.
- Add focused CRUD decorators.
- Test that source-independent schedule reads work without either source plugin registered.

### 4. Replace source-specific scheduled-slot building

- Implement occurrence expansion and composition in `lib/scheduler`.
- Make `scheduler.js` read only active schedules when building slots.
- Replace both ownership columns with `scheduleId`.
- Keep hard-limit clamping in one scheduled-slot-building location.
- Remove source-specific imports from the plugin.
- Delete `lib/pattern-predictor/horizon.js` and
  `lib/pattern-predictor/suggestion-resolver.js` after replacement tests cover their behavior.
- Remove `lib/user-schedules/schedule-floors.js` after universal expansion covers it.

### 5. Connect algorithm suggestions

- Add pattern-to-schedule conversion.
- Normalize implied keys before saving the schedule.
- Save generated suggestion and inactive schedule in one transaction.
- Accept by copying both source metadata and the schedule into frozen active rows.
- Lock the candidate row and check for another non-outdated acceptance before copying.
- Cancel by updating source status and disabling the schedule.
- Hide outdated accepted suggestions and stop using them to shadow new candidates without changing
  their status.
- Preserve candidate shadowing, frozen accepted values, re-offering after cancel or temporal end,
  and accepted history.
- Rebuild the application scheduled slots in the same transaction as every active-schedule change.

### 6. Connect user schedules

- Save user-schedule entity and active universal schedule in one transaction.
- Read user-schedule API fields by joining and flattening the schedule.
- Accept `startsAt` and `durationMinutes` without changing units at the scheduler boundary.
- Calculate `endsAt` only while serializing the response.
- Cancel by updating source status and disabling the schedule.
- Represent edits as cancel plus create.
- Hide outdated user schedules without changing their status.
- Preserve user-over-algorithm priority and maximum value among overlapping user schedules.

### 7. Regenerate scheduled slots

- Run regeneration and enforcement on the same periodic tick.
- Regenerate first so enforcement reads the updated scheduled slots.
- Start and stop the loop through `startScheduler` and `stopScheduler`.
- Keep periodic prediction updates in the predictions plugin.
- Make schedule application discovery query scheduler-owned data only.
- Delete `expireDueSuggestions`; temporal filtering replaces it.
- Preserve per-application error isolation.
- Preserve sequential prediction calculation.

Reconcile every application that has at least one row in `schedules`. This keeps cancellation and
expiration transitions simple: the application remains discoverable after its last schedule stops
being active, and scheduled-limit application clears any previous soft limit. Valkey TTL remains the failure
fallback.

### 8. Update APIs and facade composition

- Join schedules when returning suggestions and user schedules.
- Return suggested and active algorithm suggestions from `GET .../suggestions`.
- Return active user schedules from `GET .../user-schedules`.
- Keep source-specific accept/cancel routes and remove mixed-source cancellation fallback.
- Apply the agreed user-schedule field changes.
- Keep accepted suggestions and user schedules in their source-specific APIs.
- Fix application ownership checks on every ID-based operation.
- Return `scheduleId` from scheduled-slot rows instead of polymorphic owner IDs.

### 9. Remove obsolete code and vocabulary

- Remove source queries from the scheduler and scheduled-slot builder.
- Remove source-specific scheduled-slot owner fields.
- Remove `value`, `scopeKeys`, and `slotOfDay` names at the new scheduling boundary.
- Use `minPods`, `keys`, and `timeWindowNumber` consistently.
- Remove comments that narrate code or describe the superseded architecture.
- Sort declarations and functions by their use in each file.
- Update `SUGGESTIONS.md` so it describes the universal schedule boundary and no longer names the
  removed source-specific resolvers.

## Transaction invariants

Test every invariant with a forced failure before commit:

- A suggestion cannot become active while its schedule remains inactive.
- A user schedule cannot be created without its schedule.
- An active or inactive schedule cannot be orphaned from both source entities.
- A source entity and its related schedule must always contain the same `minPods`.
- A source cancellation cannot commit without disabling its schedule.
- A schedule mutation cannot commit with old `scheduled_slots`.
- A failed scheduled-slot rebuild rolls back the source and schedule mutations.
- A failed source mutation leaves the previous schedule and scheduled slots unchanged.

Valkey writes and controller enforcement happen after the database commit. They are retried by the
enforcement tick and bounded by the soft-limit TTL.

## Required test passes

Run focused tests while implementing:

```sh
node --test test/lib/scheduler/*.test.js
node --test test/user-schedules/*.test.js
node --test test/pattern-predictor/plugins/suggestions.test.js
node --test test/pattern-predictor/plugins/suggestion-lifecycle.test.js
node --test test/pattern-predictor/plugins/scheduled-slots-invariant.test.js
node --test test/pattern-predictor/plugins/horizon-rebuild.test.js
node --test test/pattern-predictor/plugins/cluster-tz.test.js
node --test test/plugins/scheduler.test.js
node --test test/planner-route.test.js
```

Then run:

```sh
npm test
npm run test:patterns
```

## Completion criteria

The refactor is complete when:

- The scheduled-slot builder and enforcement scheduler work with only `schedules` and
  `scheduled_slots`.
- Neither imports or queries suggestion/user-schedule implementation details.
- Suggestions and user schedules implement the agreed source-specific APIs and temporal
  visibility rules.
- All priority and fallback scenarios produce the same scheduled slots as before.
- Pattern intersections are expressed through the universal recurrence contract.
- Every source, schedule, and scheduled-slot mutation is atomic.
- Cancelling the last schedule clears the existing soft limit.
- A schedule ending naturally clears the existing soft limit.
- Accepted and user schedules disappear from active reads when outdated without a status update.
- Existing accepted and cancelled history behavior remains covered by tests.
- All focused, service, and pattern test suites pass.
