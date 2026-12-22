# Planner: history and suggestions

This document explains how the planner records history and turns it into suggestions around the
pattern-prediction algorithm. What runs (schedules, the plan enforcer and `applied_limits`) is
described in `services/scaler/CLAUDE.md`, and its HTTP API in `docs/planner-api.md` (icc-3 root).

## The short version

1. Record how many pods the reactive scaler wanted and how many pods were actually running.
2. Turn that history into suggestions (the model's output only).
3. A user (or a deploy) applies what they want as **schedules**; applying a suggestion creates a schedule with the
   `suggestion` source. Nothing marks a suggestion as taken.
4. The plan enforcer resolves the schedules into the next 24 hours of winners, enforces the current time window's as
   soft limits and records it in `applied_limits`.

```mermaid
flowchart LR
  reactive[Reactive scaler] --> history[(History)]
  history --> predictor[Pattern predictor]
  predictor --> suggestions[(Suggestions)]

  suggestions -. pre-fill .-> schedules[(Schedules)]
  user[User / deploy] --> schedules

  schedules --> enforcer[Plan enforcer: 24-hour plan]
  enforcer --> limits[Soft limits]
  enforcer --> applied[(applied_limits)]
```

## Main terms

**Time slot** is the small collection interval. It is usually five minutes.

**Time window** is the unit used by the planner. It is usually one hour and contains several time
slots.

**Suggestion** is the model's minimum for one time window and rule (every day, or a deviation on a weekday or a
day of the month). It is read grouped into stretches: neighbouring windows with the same rule, value and confidence.

**Schedule** is pods for some hours, once or recurring, at a place in its application's
priorities. Schedules are the only thing that runs.

**Applied limit** is the record of one past time window: the limits the plan enforcer applied and the schedule they
came from.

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

## 2. Creating suggestions

A model update (`plugins/planner/predictions.js`) reads `time_window_stats` and writes:

- `suggestions`: recurring scaling rules proposed to the user;
- `time_window_decompositions`: one row per time-window number with the history's baseline
  segments, calendar effects and the predictor's model state, read back by its next run.

The code processes one application at a time. Inside an application, it processes one time-window
number at a time.

For each time-window number:

1. Read up to one year of history for that time of day.
2. Read the last run's model state from `time_window_decompositions`.
3. Run the pattern predictor.
4. Replace the generated suggestions for that time-window number.
5. Overwrite its decomposition row.

If there is no history for a time-window number, its suggestions and its decomposition are removed.

A time window's suggestions are replaced as a whole (`app.saveTimeWindowSuggestions`, one transaction); a row is
keyed by (application, time window, rule). A rule the model keeps keeps its `starts_on`, the day it joined the rule:
a stretch starts on the rule's first day since. Schedules made from a suggestion are not touched: they hold their own
pods.

```mermaid
flowchart LR
  history[(time_window_stats)] --> update[Update the application's model]
  update --> candidates[(suggestions)]
  update --> decompositions[(time_window_decompositions)]
```

### When the model is updated

The leader updates all applications:

- immediately after it becomes leader;
- after every midnight in the cluster timezone.

One application can also be updated:

- through `POST /applications/:applicationId/predictions`;
- during the seed/import flow.

## 3. Schedules and the plan enforcer

The old suggestion lifecycle (accept, cancel, expire), user schedules, the old `schedules` table (unrelated to today's)
and the pre-generated `scheduled_slots` were removed with the planner rewrite.
`services/scaler/CLAUDE.md` describes schedules and their recurrence, resolution
(`lib/planner/schedule-resolver.js`), the plan enforcer's 24-hour plan
(`plugins/planner/plan-enforcer.js`) and `applied_limits`; `docs/planner-api.md` their HTTP API.

## Prediction model

Each time-of-day window is modeled independently from its historical `pods`
values in cluster-local calendar dates. The database/API contracts are unchanged.

The predictor separates a baseline from weekday (`dow|0..6`) and day-of-month
(`dom|1..31`) effects in two passes. These are the only scope kinds: a suggestion's rule is
`FREQ=DAILY`, `FREQ=WEEKLY;BYDAY=..` or `FREQ=MONTHLY;BYMONTHDAY=..`.

Pass 1 finds approximate effects, each scope's effect over the whole history. Each weekday is read
against the median of the seven days centred on each day (one period of the weekly
pattern, so a weekend is a minority the median ignores, and a level change moves it
within days); its residual series is cut into regimes by the same segmenter the baseline
uses, with the regime model's prior noise (at least one pod and twice the band), and each
regime takes its median — a step function in time, so an effect that started or changed
mid-history is removed with the right value everywhere. With the weekly structure removed
the series has no period left, and day-of-month scopes are read against its regime
baseline (the construction pass 2 uses; a four-day month-end window is a deviation to it,
while to a seven-day median it would be the majority of the week around it); the ones
that are real effects get an approximate value too. Pass 2 replaces the baseline with the line
segments of the values minus those approximate effects (`segments.js`, described below), centres
the weekday effects so the median weekday's whole-history median residual is zero (a recent
rise the baseline has not segmented yet shows in the current regime levels, not in the
medians, so it does not shift the whole history), and re-estimates every scope. Weekday scopes skip days that carry a real
day-of-month effect; day-of-month scopes subtract the confident weekday effects.

`regime.js` holds the per-scope model. A scope's residual series is a sequence of
regimes: the current regime has an unknown age `r`, the series has seen `c` changes,
and the hazard of a change at the next occurrence is `(c + 1) / (n + 2)`. Each regime's
level is, with equal prior odds, exactly zero (no effect) or free: a normal-inverse-gamma
level whose prior noise is at least twice the tolerance band. The free level always fits a
little better but pays for its freedom in the marginal likelihood, so a few residuals a
little off zero stay "no effect" (on pure noise the gate applies an effect in well under
one run in fifty) while a clear offset is an effect at once; one surprising occurrence never
establishes an effect, two agreeing ones can for a large effect, and an effect of twice
the band needs about six. The posterior over `(r, c)` is exact. The readout picks the
integer whose Student-t predictive probability of the level staying inside the band for
the remaining horizon is highest (ties go to the value nearest the level); that
probability is the confidence. The band is two percent of the baseline, at least one pod,
and widened to the current regime's own noise once the regime is at least three
occurrences old, so a steady but noisy effect is judged against its own variability.

An effect's applied value changes only when the new value is more likely right than
wrong (confidence above 0.5). The applied values are the decomposition's effects whose stretch
is still running (`to` null); the next run reads them back as `previousEffects`, so a single
new observation changes neither the forecast nor the suggestions until a second one agrees. A
spike reads as a low-confidence level change; there is no separate spike mechanism.

Before the baseline forecast, the applied effects are subtracted from every day inside their
current regime; earlier occurrences are cleaned of the effect where it fits within the band.
The days keep their real values, so the noise of the forecast series stays real. A surprise on
an effect day may be the effect changing rather than the baseline, so such a day carries its
effect's own scatter (the spread of the regime's readings) as extra variance in the fit: a
steady effect's day counts almost fully, a scattered one's (a noisy Monday) little. The forecast
(`baseline.js`) is the last line segment of that series, its slope projected for 14 days
from the last day with data and then held. The
same model draws the history baseline and gives the forecast, so there is no second
detector and no separate smoother. Applied effects are added back, rounded, and bounded
below by zero. The forecast
remains uncapped by application maximums; a suggestion stores this unclamped value, read capped to
1..1000 pods; applied, the schedule keeps those pods, and the plan enforcer clamps them to the hard
limits in each time window.

`segments.js` is one model with no rules after it. A segment is a stretch of days with one
line through it. With equal prior odds the line is exactly flat or leaning (the
spike-and-slab used for effects), so a flat series has no slope that comes and goes from
day to day; a leaning slope has a loose prior of 2% of the level per day that the data
overrule as far as they fit a line. The noise is one scale for every segment: what the segments
leave unexplained. The segments are fitted once at the noise of the day-to-day jumps (the mean of
the smaller 75% of jumps), the noise is the robust scale of the residuals, pooled with the jump
noise as a prior worth a week of days so a short history keeps a wide noise, and the segments are
fitted again. Jumps alone miss slow swings the segments cannot explain; the residuals see them.
The noise has heavy tails (Student-t, 4 degrees of freedom), so one odd day does not start a
segment. A finished segment lasts at least a week. In the forecast series, where the calendar
structure is already out, a segment may last three days, so a short surge is its own segment
instead of bending the line around it; but not in the first two weeks of a history, where a
short segment cannot be told from a weekday effect not yet learned. The running segment needs two
days: one surprising day is not yet a new level. The chance of a change is fixed per day
(1/180), not tied to how long the history is. The segmentation is the most probable one, found
exactly by dynamic programming over prequential (day-by-day predictive) scores. Fewer than four points give a level and
nothing else. The baseline also gets a confidence, defined as for an effect: the
probability that tomorrow's baseline is within the band of the value shown, summed over
the possible starts of the current segment.

The gate applies a value only when it is more likely right than wrong, lies outside the
band of "no effect", and "no effect" is itself more likely wrong than right. With a band as
wide as the noise, a value at the band's edge can win by catching a little mass of a short
recent regime while "no effect" is nearly as likely; the third condition stops that.

Known limitation: around a bump at the end of the history the running segment follows the
bump once it has two days, so while the bump runs the forecast follows it, and for a few
days after it ends the weekday effects falling on the ambiguous days can be lost; the
proper answer fits the baseline and the effects jointly for those days. It is recorded as a
pending test.

The line-segment search is the cost of a run: it scores every start against every end, so it
grows with the square of the days it covers; each fit runs it twice (once to measure the noise). The model state carries
each line-segment fit's starts (the pass-1 approximate baseline, the pass-2 baseline and the
forecast series) to the next run, as day numbers. That run keeps the segments before its last 120 days as they were
and searches only those days; the segment running into them may continue across. A boundary is
therefore searched freely for its first 120 days with data and frozen after; the start of the
segment running into the window is part of today's estimate and may still move by up to two
weeks. A missing or
unrecognised state, a state whose last day ended before those 120 days (the days between were
never searched), or a stored start on a day the history lacks makes the run search everything,
so the state can always be dropped. Effects
still read the whole history: they are cheap, and month-day effects need it.

`time_window_decompositions.baseline` and `.effects` are what the next run reads back: the
baseline as segments `[startDay, endDay, startLevel, endLevel]` (the baseline may jump between
segments), and each scope's effect stretches `{ key, pods, from, to }`, where the stretches before
an effect's current regime come from cutting its readings as pass 1 does and `to` is null for an
applied effect. `model_state` is internal to the predictor; another algorithm may store anything
there under its own `kind`.

A day without data is not part of the history: the series is the days that have a
sample, in order. Each day's scopes come from its own date, so a gap shifts nothing; the
seven-day reference median and the line segments simply run over the days that exist.

Suggestions consume the applied effects and carry the model's confidence for the
applied value: every day's the baseline's confidence for tomorrow, a deviation's its effect's,
stored as a level (`high`, `medium`, `low`). Values and confidence can change because the model
changed; colors still reflect the resulting values.

## Replacement verification

`test:patterns:unit` includes numerical, model, behavioral, suggestion-contract,
and timezone tests. The 156 cases in
`test/pattern-predictor/fixtures/forecast-regressions.json` lock the current
model's forecasts over 60 future days (138 original cases plus 18 fresh
seeded histories); regenerate them when the model changes deliberately. Dates match both history and forecast calendar fields.
Tolerances are one pod, scaled for explicit scaled-workload fixtures. Explicit
behavior tests separately cover jumps, changed effects, missing observations,
short history, the projection cap, and a full year of production-length history.

The updater contract test exercises the real predictor with mocked persistence and
checks that suggestion and decomposition writes precede category refresh. It is not a
substitute for database-backed integration tests. Those still require the existing
Postgres and Valkey test services. Legacy benchmark CSVs remain available, but
benchmark runners exclude cases requiring the retired seasonal families.

Validation for the regime model: the unit suite passes. The database-backed planner tests need the Postgres and Valkey test services and a
database whose migration checksums match the current migrations.


### Behavioral test audit

The test layers have different purposes:

- `lib/basic-behaviors.test.js` contains 84 independently specified scenarios. It
  checks every forecast day, not only the endpoint or an average error. Constants
  must stay exact; short histories including `1, 2` must stay within their observed
  range for these cases, with application limits deliberately too high to hide a
  runaway forecast. Weekly effects cover every weekday and both signs. Monthly
  effects cover days 1, 15, 28–31 across leap February. Overlaps add signed effects.
  Clear jumps, isolated spikes, missing weekdays, changed/disappearing effects,
  and baseline changes with recurring effects have explicit expected forecasts.
  Clean trends must remain directional, stop projecting after fourteen days, and
  settle after a month of flat observations.
- `lib/baseline.test.js` checks the forecast: a clean line followed at its slope, a jump
  followed at once and flat, a spike not a regime, a rise then a fall keeping its cut,
  alternating and flat noisy series without slope, missing days.
- Saved forecasts lock the current model, not independent correctness. They detect
  changes across the wider reviewed scenario set, but passing them alone is not
  evidence that the model meets the product contract.
- Existing discovery, changed-effect, missing-history and baseline tests still
  exercise supported behavior. Finite/integer/nonnegative checks are useful safety
  properties, but cannot establish accuracy; the new explicit-result scenarios
  supplement them. The mixed full-year case retains a bounded-error expectation.
- Numerical tests cover the regime model (`regime.test.js`), the two-pass
  decomposition and gate (`decomposition.test.js`), and the Student-t and
  robust-statistics helpers. Parser, timezone and suggestion tests protect integration
  contracts.
- MAE benchmarks describe aggregate accuracy; they are not release gates for the
  behavioral guarantees above. Retired seasonal-family benchmarks are excluded.

These expectations are exact for the specified unambiguous synthetic histories.
They do not assert that unknown real-world futures are perfectly predictable.


### Module boundaries

`index.js` retains the planner's public interface. The internal flow is:

1. `calendar-patterns.js` parses the samples into one time window per day with data,
   and lists each scope's days (the seven weekdays and 31 days of the month).
2. It runs the two decomposition passes, the gate against `previousEffects`, and
   subtracts the applied effects where they fit. `regime.js` estimates each scope's
   effect and confidence and segments the pass-2 baseline.
3. `segments.js` cuts a daily series into flat or leaning line segments; `baseline.js`
   turns the last segment into the forecast state and projects it.
4. `predictions.js` gives a day's forecast (`predictPodsOnDay`): the projected baseline plus the
   current effects. The forecast tests and benchmarks read it; the planner stores only the
   decomposition.

`cluster-calendar.js` holds the day representation: a cluster-local date as its UTC midnight. `math/` holds the model-independent numerics
(statistics, log space, Student-t, conjugate estimates, changepoints, robust
lines), re-exported by `math/index.js`. `time-weighted-percentiles.js`
belongs to historical ingestion and remains independent of model fitting.

The noise regression suite covers 42 combinations of weekday alignment, upward
or downward baseline jump, and flat/growing/falling baseline. Each checks the
noise scale, retained weekly effect, and every forecast day. These cases failed
with second differences and pass with centered first differences.
