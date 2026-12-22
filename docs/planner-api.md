# Planner API

The scaler's API for the Planner tab (v2 only; through the gateway under `/scaler`). Schedules are the only thing that
runs; suggestions are the model's output, which the UI can turn into schedules. Times are local
times (`YYYY-MM-DDTHH:mm:ss`) in a `timeZone`; a time window is `windowMinutes` long and follows the cluster's day.

Reads (load once: R1–R4, R5 for the visible past):

| | Request | Returns |
|---|---|---|
| R1 | `GET /applications/:id/planner/config` | the cluster's timezone, window length, category thresholds, hard limits |
| R2 | `GET /applications/:id/tags` | the application's tags |
| R3 | `GET /applications/:id/suggestions` | the model's suggestions grouped into stretches |
| R4 | `GET /applications/:id/schedules` | the schedules in force now and to come |
| R5 | `GET /applications/:id/history?from&to` | per past time window (and the current one): the applied limits and the pods used |
| R6 | `GET /timeWindowMetricStats?…` (generated) | a past day's metrics, for its details |
| R7 | `GET /applications/:id/settings` | the application's settings, its planner's among them |

Reads need `app:read`, writes `app:write` on the application.

## R1 — `GET /applications/:id/planner/config`

```jsonc
{ "timezone": "Europe/Berlin", "windowMinutes": 60,
  "thresholds": [5, 8, 11],         // null until worked out; a pod count's category is the first threshold it is below
  "minPods": 1, "maxPods": 20,      // the application's hard limits
  "firstDataAt": "2026-11-02T00:00:00.000Z" }   // the earliest recorded window (null: none); the past starts there
```

## R2 — tags

`GET /applications/:id/tags` → `[{ id, name, color }]`, in name order: the application's own set, as GitHub's labels,
shared by its schedules. See [Tags](#tags).

## R3 — `GET /applications/:id/suggestions`

Deviations below the application's `planner.suggestionMinConfidence` setting (default
`PLT_SCALER_SUGGESTION_MIN_CONFIDENCE`) dropped (every day's rows never are); neighbouring windows with the same rule,
value and confidence joined (over midnight for the every-day rule only). Each stretch in the schedules' shape:

```jsonc
[{ "timeZone": "UTC", "start": "2026-11-06T13:00:00", "end": "2026-11-06T15:00:00",
   "recurrence": ["RRULE:FREQ=WEEKLY;BYDAY=FR"],
   "pods": 13,               // the model's, not clamped into the hard limits (applied as it is; the plan enforcer clamps)
   "confidence": "high",     // high | medium | low
   "priority": 10 }]         // every day 0, a weekday or day-of-month deviation 10
```

`start` is the rule's first day since the stretch joined it, plus its hours; for a stretch over
midnight the day before, so that first day's hours past midnight are in it. `pods` is kept
within a schedule's 1 to 1000. Re-read only when the model runs.
Applying a suggestion is creating a schedule from it with `source: "suggestion"`.

## R4 — schedules

A schedule as the UI reads and writes it:

```jsonc
{
  "id": "…",                                    // in the list only
  "position": 1,                                // in the list only: its priority, 1 the top
  "name": "daily-evening",                      // the frontend always sends one; a deploy may leave it out: generated
  "tags": ["Black Friday", "Marketing"],        // the application's tags; new ones are made; patch: replaces them
  "timeZone": "Europe/Berlin",                  // optional: the cluster's; shared by every time below
  "start": "2026-12-18T07:00:00",               // the first occurrence's start and end, local
  "end": "2026-12-18T16:00:00",
  "recurrence": ["RRULE:FREQ=DAILY;UNTIL=20270131", "EXDATE:20261225T070000"],   // RFC 5545 lines, as Google; none: once
  "pods": 10,
  "source": "suggestion"                        // "user" (left out) or "suggestion": applied from one
}
```

The frontend's routes (session); a deploy token has its own, see [Public API](#public-api).

```
GET    /applications/:id/schedules
POST   /applications/:id/schedules/batch
```

`batch` runs `{ "operations": [{ "op": "create", "schedule", "placement"? } |
{ "op": "patch", "id", "changes", "placement"? } | { "op": "delete", "id" } |
{ "op": "order", "ids", "from", "to" }] }` all or nothing, the error naming the failing
operation. A `patch`'s `changes` take the same fields, all optional (`source: "user"`: an applied
suggestion changed by the user becoming theirs); a `delete` stops the schedule at the start of the
current time window. Writes answer `204` (re-read R4);
an unknown or stopped schedule `404`; an invalid time, timezone or recurrence `400`. Every occurrence must start on a
time window boundary of the cluster's day and last whole windows, up to a day. Pods outside the application's hard
limits are saved as they are (the plan enforcer clamps them), up to 1000; a create or patch leaving
the schedule no occurrence is refused (`400`).

Where schedules meet, the one higher in priority (`position`, 1 the top) wins, then more pods. The
scaler places a new schedule by the create's `placement` (`lib/planner/schedule-priorities.js`; the
UI sends one with every create):

- `"top"`: at the top. For a schedule drawn, and a suggestion (or a cut of an applied one) saved
  with other pods, the user's own.
- `"suggestion"`: by its pods, but under all the user's own; an every-day one also under all the
  applied ones of some days only; one of some days only just over the highest applied every-day
  one under all the user's own schedules it meets (in the 400 days after both have started), so
  the more specific wins, whichever is applied first. For a suggestion applied by hand (auto-apply
  places its own the same way), and a cut of an applied one kept applied.
- `"pods"`, or left out: by its pods, directly below the lowest one with more pods. For a cut of
  the user's own schedule.
- `{ "under": id }`: directly under that schedule (`404` when not in force). For a schedule's hours
  after a cut out of its middle.

A batch runs its operations in the order sent: the UI sends its creates and top patches before its
`order` (the drag), so the drag is applied to the priorities they made. A schedule
created with a deploy token always goes to the top. A `patch` with `"placement": "top"` moves the
schedule to the top (the UI sends it for an applied suggestion made the user's own); without, it
keeps its place.

`order` is the box's priority list, dragged: `ids` the schedules it shows, top first (2 to 50; one
created earlier in the batch named `"$<its operation's index>"`), `from`–`to` the day it shows
(ISO instants, `to` after `from` and at most 2 days after it, else `400`). The priorities are
re-sorted to it: every two schedules that meet (from now or that day, whichever is earlier, to 400
days past the later; two it would swap also in the 400 days after both have started) keep who is
above, but two in the list that meet on that day, which take the list's order; the priorities then
rebuilt top down, each time the highest of those no remaining one must be over. A list that cannot
be kept so (a loop: it would change who wins on other days) is refused (`409`,
`PLT_SCALER_SCHEDULES_ORDER_CONFLICT`).

While `autoApplySuggestions` is on, applied suggestions (`source: "suggestion"`) are auto-apply's:
a patch or delete of one is refused (`409`, `PLT_SCALER_APPLIED_SUGGESTION_LOCKED`), and so is an
`order` with one in its list (`409`, `PLT_SCALER_APPLIED_SUGGESTIONS_ORDER_LOCKED`); the user's
own schedules may still be ordered among themselves, and a suggestion may still be applied by hand
(a create with `source: "suggestion"`; one made in the batch may be in the list). Applied
suggestions then stay under all the user's own: after a batch, the user's own schedules are over
every applied suggestion (one saved by any `placement` too; an `order` re-sorts the priorities as
they will be so, a cut placed by its pods under an applied suggestion already over it), and each
auto-apply moves every applied suggestion, a kept one too, under them all, keeping their order,
but the ones of some days only over the every-day ones.

A patch keeps the schedule's name unless it sends one, its hours changed too.

Auto-apply keeps an applied suggestion that exactly matches a suggestion (its hours, rule and pods),
deletes every other applied suggestion (a partly applied one too) and creates the suggestions not
applied. It never changes the user's own schedules; it moves the applied ones under them (above).

## Public API

For a deploy token: the application is the token's, so no path has its id. Through the gateway:

```
GET    /scaler/schedules                  → the schedules in force now and to come
POST   /scaler/schedules                  → 200, the schedule made, as GET lists it
PATCH  /scaler/schedules/:scheduleId      → 204
DELETE /scaler/schedules/:scheduleId      → 204
```

Only the user's own schedules (`source: "user"`): applied suggestions are not listed, and a `PATCH`
or `DELETE` of one answers `404` as an unknown schedule does, whatever `autoApplySuggestions` is.

A schedule is the one of R4 (Google Calendar's event shape); `GET` and `POST` return it with `id`
and `source`, but in a body `source` is refused (`400`). No `position`: the API has no
priority order (a schedule it makes is placed at the top of the priorities, as R4 says).
Times and recurrences follow the same rules, but pods sent outside the application's
hard limits are refused (`400`; a change leaving them out is not). No deploy token: `401`.

A name left out (empty or spaces count as left out) is generated from the schedule's days and hours in its own timezone,
lowercase words joined with dashes (`daily-evening`, `friday-evening`, `dec-25-daytime`), made unique in the application
with a number (`daily-evening-2`): `services/scaler/plugins/planner/schedule-name.js`, the same
rules as the frontend's. Every schedule in `GET` has a name.

## Tags

```
GET    /applications/:id/tags                  → [{ id, name, color }]
POST   /applications/:id/tags          { name, color? } → { id, name, color }
PATCH  /applications/:id/tags/:tagId   { name?, color? } → 204; renamed or recolored on every schedule at once
DELETE /applications/:id/tags/:tagId                    → 204; taken off its schedules
```

A tag's name is unique in its application whatever its case (`409` when taken); an unknown tag `404`. `color`:
`#rrggbb` (`null` refused, `400`); a tag made without one (a `POST` leaving it out, or made with a
schedule) gets one picked from its name. Unknown fields are refused (`400`). A schedule's `tags`
are names: matched whatever their case, a new one made with the schedule. A patch with `tags`
replaces them; without, keeps them.

## The plan now — `GET /applications/:id/plan/now`

```jsonc
{ "current": { "minPods": 6, "scheduleId": "…", "source": "user", "endsAt": "…" },   // endsAt null: no change in 24 h
  "next": { "minPods": 2, "scheduleId": null, "source": null, "startsAt": "…" } }  // null: no change in 24 h
```

`scheduleId` null (and `source` null): only the application's own minimum.

## R5 — `GET /applications/:id/history?from=<instant>&to=<instant>`

At most 400 days (a year of history and a margin). One row per time window up to the current one (included, as recorded so far) that has applied
limits or recorded pods; limits changed inside a window (a schedule added, changed or deleted) are its last ones:

```jsonc
[{ "windowStart": "2026-11-13T07:00:00.000Z",
   "windowEnd": "2026-11-13T08:00:00.000Z",
   "minPods": 6,                     // the minimum the plan enforcer applied (null: not recorded)
   "scheduleId": "…", "source": "user",   // the schedule setting it; null: the app's own minimum
   "pods": 5 }]                      // the pods used
```

With a half-hour timezone (e.g. Asia/Kolkata, 60-minute windows) the pods come from the UTC-aligned window containing `windowStart`, half a window off.

## R6 — a past day's metrics (generated read)

`GET /timeWindowMetricStats?where.applicationId.eq=:id&where.slotStart.gte=…&where.slotStart.lt=…` — per window the
max ELU, heap and requests per second across the application's services.

## R7 — settings

```
GET   /applications/:id/settings            → { live, planner }: its overrides over the defaults
GET   /applications/:id/settings/defaults   → { defaults: { live, planner }, minimums }
PATCH /applications/:id/settings   { live?, planner? } → { live, planner }; only those sent change
```

`minimums`: `{ live: { scaleDownAfterScaleUpMs } }`, lower bounds from the scaler's configuration.
The planner's part:

```jsonc
{ "suggestionMinConfidence": "medium",  // low | medium | high: deviations below it not listed (R3)
  "autoApplySuggestions": false,        // after each model run, what R3 lists applied as schedules;
                                        // an applied suggestion exactly matching one kept, every
                                        // other applied suggestion deleted, the rest created
  "scheduleFields": [{ "key": "pods", "isDisplayed": true }, …] }  // each key once: pods, hours,
                                                                  // repeat, name, tags;
                                                                  // at least one displayed
```

A setting set back to its default follows the default again; an unknown one is refused (`400`).
A change of
`suggestionMinConfidence` or `autoApplySuggestions` auto-applies at once while
`autoApplySuggestions` is on (switched off, no schedule changes): the answer waits for it on
the leader instance, not on another one (a later read shows it). Reads
need `app:read`, a patch `app:write`.
