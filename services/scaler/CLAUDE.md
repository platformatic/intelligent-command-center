# CLAUDE.md — scaler service

Makes autoscaling decisions for ICC-managed apps and actuates them via the **machinist** service
(`app.machinist.updateController`). Platformatic **DB** service: each table → auto REST/GraphQL
entity; `migrations/` auto-apply on boot; `entity.save({ input })` returns the row object.
`plugins/` (wiring) + `routes/` (HTTP) are auto-loaded; `lib/` holds pure logic.

## Two algorithms — switch via `PLT_SCALER_ALGORITHM_VERSION` (`v1` default | `v2`)
- **v1 reactive** (ELU/HEAP thresholds): `lib/reactive-scaling-algorithm.js`,
  `plugins/scaler-executor.js`. Pods push health via `POST /alerts`; driven by a leader-gated periodic
  metric check + alert `NOTIFY`s.
- **v2 signal / load-predictor** (Holt double-exponential forecast over per-pod ELU/heap signals):
  `lib/load-predictor/`, `plugins/signal-scaler-executor.js`. Pods stream `POST /signals` and the
  lifecycle `POST /connect|/ready|/disconnect`. ~50 `PLT_SIGNALS_SCALER_*` tuning knobs; read-only
  dashboard API under `/api/v2/...`. (Not in OSS — throws if `lib/load-predictor` can't be required.)
- Most plugins/routes **early-return on the wrong version** — check the version guard before editing.

## Leader election gates all periodic work
`plugins/leader.js` (Postgres advisory lock) → on leadership runs `startPeriodicServices`: v1
trigger, v2 trigger, k8s-sync, plan enforcer, and the pattern model's daily run
(`app.startPredictionUpdates`, `plugins/planner/predictions.js`, at the cluster's midnight;
auto-apply after it; stopped between apps once leadership is lost). Non-leaders ingest and
forward via Postgres `NOTIFY` (`trigger_scaler`,
`trigger_signal_scaler`, `update_app_plan`, `auto_apply_suggestions`). Anything time-driven hangs off
this.

## Pod limits: hard ∩ soft → effective
- **Hard** = `application_scale_configs` (set by K8s labels via k8s-sync, or `POST /scale-configs`).
- **Soft** = the **planner** (v2 only): **schedules** are the only thing that runs. A schedule = pods for some hours
  (`start` local in its `time_zone`, RRULE/EXDATE `recurrence`), with `tags` (the app's own set);
  its `position` in the app's priorities (1 the top) decides who wins where schedules meet, then
  pods. Schedules change only through `app.saveScheduleOperations`
  (`plugins/planner/schedules.js`: create/patch/delete/order batch, one
  transaction under the app's planner lock; `app.saveBuiltScheduleOperations` builds the batch
  from the schedules in force inside it); read with `app.getSchedulesInForce`. Tags:
  `plugins/planner/tags.js`. The UI uses `/applications/:id/schedules|tags`, deploy tokens
  `/schedules` (`routes/public-schedules.js`).
- **Priorities** (`lib/planner/schedule-priorities.js`): a create's `placement` puts it (`top`:
  drawn, a deploy's, a suggestion made the user's own; `suggestion`: applied, under all the user's
  own, a some-days one over the applied every-day one unless a user schedule it meets is between
  them, whichever is applied first; `pods`, the default; `{ under: id }`; the schedules need their
  hours: the some-days rule checks meeting); a patch's `placement: 'top'` moves it up. An `order`
  (a dragged priority list + its day `from`–`to`, ≤ 2 days) re-sorts all the priorities: pairs
  meeting that day take the list's order, every other meeting pair keeps its own; a loop → 409
  `SCHEDULES_ORDER_CONFLICT`. While
  auto-apply is on, an internal `prioritize-suggestions` op ends every batch (the user's and each
  auto-apply's), and runs before each `order` too: applied suggestions moved under all the user's
  own, some-days ones over every-day ones (`buildSuggestionsUnderUserPriorities`; an auto-apply
  with nothing to create, delete or move saves nothing and leaves the plan). The frontend's
  `planner/schedulePriorities.js` is a port (the UI previews with it), kept equal by the parity
  tests in its `priorities.test.js`: change both.
- **Plan enforcer** (`plugins/planner/plan-enforcer.js`, leader only): per app, the next **24 hours of winners**,
  resolved by `lib/planner/schedule-resolver.js` and kept in memory (rebuilt when schedules change or <1 h is left; a
  hard-limit change only re-clamps and re-enforces the current window). Non-leaders forward both via
  `update_app_plan`. Each minute-aligned tick enforces the current time window's winner, clamped to hard, into Valkey
  `scaler:soft-limits:<app>` (TTL self-heals) and, at a window's start or when it changed, records it in **`applied_limits`** (the past;
  one row a window, the last minimum set in it; `schedule_id` null = only the app's own minimum).
- **Suggestions** = the pattern model's output only (`suggestions` rows per time window and rule, written by
  `app.saveTimeWindowSuggestions`); read grouped into stretches (`GET /applications/:id/suggestions`). Nothing marks
  one as taken: applying one creates a schedule (`source: 'suggestion'`).
- **Per-app settings** (`application_settings`, `plugins/application-settings.js`, read and patched
  through `/applications/:id/settings`): `live` for the v2 algorithm; `planner`:
  `suggestionMinConfidence` (deviations below it dropped) and `autoApplySuggestions` (after each model
  run, `app.autoApplySuggestions` applies those at the minimum confidence: an applied suggestion
  exactly matching one (hours, rule, pods) is kept, every other applied suggestion deleted (a partly
  applied one too), the rest created; never the user's own: `lib/planner/suggestion-applier.js`).
  While it is on, `app.saveScheduleOperations` (the UI) refuses
  (409) a patch/delete of an applied suggestion, or an `order` listing one;
  `saveBuiltScheduleOperations` (auto-apply, seed: its model run is not auto-applied) is not
  locked. The deploy-token API
  (`isDeploy`) never sees nor changes applied suggestions (404, as unknown).
- **Names**: a patch keeps a schedule's name unless it sends one. Cuts are made by the UI, which
  sends the names; the scaler generates one only when none is sent (a deploy, auto-apply:
  `plugins/planner/schedule-name.js`, as the frontend's `scheduleName.js`).
- Algorithms read **`app.getScalingLimits(appId)`** (merges hard ∩ soft) — never raw `getScaleConfig`.

## State
- **Postgres**: `controllers` (the scalable unit; provider-agnostic via `provider_metadata`),
  `scale_events`, `alerts`, `flamegraphs`, `signals`, `application_scale_configs`, `metric_snapshots`,
  `count_snapshots`, `application_settings`; planner: `schedules`, `tags`, `schedule_tags`,
  `applied_limits`, `suggestions`, `time_slot_stats`, `time_slot_metric_stats`, `time_window_stats`,
  `time_window_metric_stats`, `time_window_decompositions`, `application_pattern_configs` (category
  thresholds).
- **Valkey** (`scaler:` prefix; SCAN + `{hash-tags}` for ElastiCache cluster mode): v1
  alerts/clusters/cooldowns, v2 algorithm state, soft limits, and mqemitter pub/sub for dashboard updates.

## Conventions
- `lib/` = pure, isolation-testable logic (no `app`/entities/DB). `plugins/` = wiring (entities, store,
  log) exposed via `app.decorate(...)`, bodies inlined. **One plugin owns a subsystem's instance;**
  other code uses its decorators, never the class. No thin passthrough methods. Parallelize independent
  awaits (`Promise.all`). Throw via `lib/errors.js` (`@fastify/error createError`), not bare `Error`.

## Testing
- Needs real Postgres `:5433` + Valkey `:6343`: `docker-compose -f ../../docker-compose.yml --env-file /dev/null up -d`.
- **Always `borp --concurrency 1`** (the `test` script does this) — the mock machinist (`:3052`) and
  Prometheus bind **fixed ports**, so parallel runs fail with `EADDRINUSE`.
- Single file: `DOTENV_CONFIG_QUIET=true npx borp --timeout=60000 <file>`.
- A `buildServer` that **rejects mid-init leaks DB/Valkey handles → the borp worker never exits and the
  whole run hangs**. Don't assert "boot throws" through `buildServer`; unit-test the validator instead.
- `test/helper.js`: `buildServer` loads all plugins+routes; `buildServerWithPlugins(t, opts, plugins)`
  loads only the listed plugins (respect each plugin's `dependencies`). `setUpEnvironment` does
  `Object.assign(process.env, …)` — a var set in one test leaks to later tests in the same file; reset
  with `t.after`.
- `machinist.test.js` is slow by design (~39s per network-error retry test). `SKIP_POST_SCALING_EVALUATION=true`
  skips v1's 300s post-scaling timer. Lint = `standard` (`npx standard --fix`; multiline object literals
  need one property per line).

## In-repo docs (mind the staleness)
- `ALGORITHMS.MD` — v1 reactive only (the trends-learning predictor was removed; ignore stray references).
- `SIGNAL_SCALER_ALGORITHM.md` — **stale/inaccurate**: describes a non-existent rate-counting algorithm
  and `lib/multi-signal-reactive-algorithm.js`. The real v2 is the Holt forecaster in `lib/load-predictor/`.
- `docs/planner-api.md` (icc-3 root) — the planner's HTTP API; `plugins/planner/DESIGN.md` — the
  pattern model.
