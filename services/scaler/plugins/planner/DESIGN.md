# Planner and Scheduler

This document explains how the planner works around the pattern-prediction algorithm. It does not
explain the algorithm itself.

## The short version

The flow has four steps:

1. Record how many pods the reactive scaler wanted and how many pods were actually running.
2. Turn that history into future predictions and scaling suggestions.
3. Turn accepted suggestions and user schedules into one common schedule format.
4. Resolve those schedules into a concrete plan and apply it to the application.

```mermaid
flowchart LR
  reactive[Reactive scaler] --> history[(History)]
  history --> predictor[Pattern predictor]
  predictor --> predictions[(Predictions)]
  predictor --> suggestions[(Suggestions)]

  suggestions -->|accepted| schedules[(Schedules)]
  user[User schedule] --> schedules

  schedules --> builder[Plan builder]
  builder --> slots[(Scheduled slots)]
  slots --> scaler[Scaling limits]
```

## Main terms

**Time slot** is the small collection interval. It is usually five minutes.

**Time window** is the unit used by the planner. It is usually one hour and contains several time
slots.

**Suggestion** is a recurring scaling rule proposed by the pattern predictor.

**User schedule** is a recurring scaling rule created directly by a user.

**Schedule** is the common format used by the scheduler. The scheduler does not care whether it
came from a suggestion or a user.

**Scheduled slot** is one concrete result of the plan. For example: “from 17:00 to 18:00 on July 30,
keep at least 10 pods.”

## Planner and scheduler responsibilities

The planner decides **what should happen**:

- records historical pod demand;
- creates predictions;
- creates algorithm suggestions;
- manages accepted suggestions and user schedules;
- converts an accepted source into the common `schedules` format.

The planner owns:

- `time_slot_stats`;
- `time_window_stats`;
- `time_window_predictions`;
- `suggestions`;
- `user_schedules`;
- `application_pattern_configs`.

The scheduler decides **what should run now**:

- reads active `schedules`;
- expands their RRULEs;
- resolves overlaps and priorities;
- writes the concrete `scheduled_slots` plan;
- applies the current slot as a scaling limit.

The scheduler owns:

- `scheduled_slots`;
- temporary soft limits in Valkey.

`schedules` is the boundary between them. The planner creates or deactivates schedule rows. The
scheduler reads those rows without reading `suggestions` or `user_schedules`.

After changing a schedule, the planner calls:

```js
app.updateAppScheduledSlots(applicationId)
```

This is the scheduler's public update call. It rebuilds the concrete plan for that application.
The scheduler never calls the pattern predictor.

```mermaid
flowchart LR
  subgraph Planner
    history[(History)]
    predictor[Pattern predictor]
    suggestions[Suggestions]
    userSchedules[User schedules]

    history --> predictor
    predictor --> suggestions
  end

  schedules[(Schedules)]

  subgraph Scheduler
    update[updateAppScheduledSlots]
    slots[(scheduled_slots)]
    tick[Scheduler tick]
    limits[Soft scaling limits]

    update --> slots
    slots --> tick
    tick --> limits
  end

  suggestions -->|accept or cancel| schedules
  userSchedules -->|create or cancel| schedules
  schedules --> update
```

## 1. Recording history

The reactive scaler records two values:

- `unclamped`: how many pods the reactive algorithm thinks the application needs. It ignores
  scaling limits and cooldowns.
- `actual`: how many pods are running at that moment.

The final target used by the reactive scaler is not stored here. The planner wants to know the raw
demand and compare it with what was actually running.

```mermaid
flowchart TD
  decision[Reactive scaler decision<br/>unclamped + actual]
  decision --> bucket[Collect values for the current time slot]
  bucket --> slotStats[Calculate time-slot percentiles]
  slotStats --> windowStats[Build time-window stats]
  windowStats --> history[(time_window_stats)]
```

### Time-slot stats

Values are first collected in a temporary Valkey bucket.

When a time slot ends, the service calculates time-weighted percentiles for both values. It stores
all supported percentiles in `time_slot_stats`.

### Time-window stats

When a full time window ends, the service takes the configured percentile from each time slot and
averages it.

It saves one `time_window_stats` row:

- `pods` is the average raw demand;
- `actualPods` is the average number of running pods.

This table is the historical input for the pattern predictor. It is also the history shown in the
planner UI.

## 2. Creating predictions and suggestions

A prediction update reads `time_window_stats` and writes:

- `time_window_predictions`: predicted pod counts for future windows;
- `suggestions`: recurring scaling rules proposed to the user.

The code processes one application at a time. Inside an application, it processes one time-window
number at a time.

For each time-window number:

1. Read up to one year of history for that time of day.
2. Run the pattern predictor.
3. Save future predictions.
4. Replace the generated suggestions for that time-window number.

If there is no history for a time-window number, its generated suggestions are removed.

Only suggestions with status `suggested` are replaced. Accepted and cancelled suggestions are
history and are never changed by prediction updates.

```mermaid
flowchart LR
  history[(time_window_stats)] --> update[Update application predictions]
  update --> future[(time_window_predictions)]
  update --> candidates[(suggestions: suggested)]
```

### When predictions are updated

The leader updates all applications:

- immediately after it becomes leader;
- after every midnight in the cluster timezone.

One application can also be updated:

- through `POST /applications/:applicationId/predictions`;
- after its scale config changes;
- during the seed/import flow.

A scale-config change starts prediction regeneration in the background. The API does not wait for
it.

## 3. Suggestion lifecycle

A generated suggestion has status `suggested`. It contains everything needed to show and accept the
suggestion. It does not have a schedule yet.

### Accepting

When a user accepts a suggestion, one transaction creates:

1. a new active `schedule`;
2. a new `suggestions` row with status `active`.

The active suggestion is a snapshot of what the user accepted. Later prediction updates do not
change it.

The original generated suggestion remains in the database. The API hides it while an active
suggestion with the same identity exists.

### Cancelling

Cancellation:

- changes the accepted suggestion status to `cancelled`;
- makes its schedule inactive.

Nothing is deleted. The generated suggestion can become visible again.

### Expiration

Expiration does not update the database status.

After `expiresAt`:

- the accepted suggestion is no longer returned as active;
- its schedule is no longer used;
- the matching generated suggestion can become visible again.

The old suggestion and schedule remain as history.

## 4. User schedule lifecycle

A user schedule is created directly through the API. It has a name, start time, duration, timezone,
minimum pods, and an optional RRULE.

Creation stores:

1. an active `user_schedules` row;
2. an active `schedules` row.

The RRULE is stored in the user's timezone. The scheduler generates occurrences in that timezone,
so recurring times follow its daylight-saving rules.

Cancelling a user schedule marks the user-facing row as cancelled and makes its schedule inactive.
The rows are kept as history.

## 5. Why `schedules` exists

Suggestions and user schedules are different client-facing entities. The scheduler should not know
their details.

Both are converted to the same `schedules` format:

- minimum pods;
- start time and duration;
- timezone;
- RRULEs;
- expiration;
- priority;
- conflict-resolution keys.

The keys are opaque to the scheduler. It only compares them. Algorithm `scopeKeys` stay on the
suggestion because they belong to the algorithm.

Schedules are created only for accepted suggestions and user schedules. Generated suggestions do
not have schedules.

Schedules are not deleted during normal operation. They are made inactive when cancelled.

## 6. Building the plan

The scheduler turns active schedules into `scheduled_slots`.

The plan starts at midnight in the cluster timezone and covers the configured prediction horizon.

For every active schedule, the scheduler:

1. Generates its occurrences in the schedule's timezone.
2. Splits each occurrence into time-window-sized slots.
3. Resolves schedules that overlap.
4. Clamps the winning minimum pods to the application's hard limits.
5. Stores the result in `scheduled_slots`.

`scheduled_slots` is derived data. It can always be rebuilt from `schedules`.

### Resolving overlaps

Higher priority wins:

1. User schedules.
2. Scoped algorithm schedules, such as Monday or the 15th.
3. Daily algorithm schedules.

If schedules have the same priority, the more specific key set wins. If they are still equal, the
higher minimum pod count wins.

```mermaid
flowchart LR
  schedules[Active schedules] --> occurrences[Generate occurrences]
  occurrences --> overlaps[Resolve overlaps]
  overlaps --> clamp[Apply hard limits]
  clamp --> slots[(scheduled_slots)]
```

### When the plan is rebuilt

The leader rebuilds all applications:

- immediately after it becomes leader;
- after every midnight in the cluster timezone.

One application's plan is rebuilt after:

- suggestion accept or cancel;
- user schedule create or cancel;
- scale-config changes.

These per-application rebuilds run in the background.

If several rebuild requests arrive for one application while a rebuild is running, the scheduler
runs only one extra rebuild.

## 7. Applying the plan

The scheduler runs on a regular tick.

For each application:

1. Find the `scheduled_slots` row active now.
2. Save its minimum pods as a temporary soft limit in Valkey.
3. Combine the soft limit with the application's hard limits.
4. Apply the result to the application controller.

If there is no active scheduled slot, the scheduler removes the soft limit.

The soft limit expires after one scheduler interval plus five minutes. This prevents an old
scheduled limit from remaining forever if the scheduler stops.

```mermaid
flowchart LR
  slot[Scheduled slot active now] --> soft[Valkey soft minimum]
  hard[Hard scale config] --> effective[Effective limits]
  soft --> effective
  effective --> controller[Application controller]
```
