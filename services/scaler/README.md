# Scaler Service

The Scaler service is responsible for scaling applications based on metrics and alerts.

## Testing the Scaling Algorithm

The scaling algorithm tests might exceed the default timeout when run as a group. To run them correctly, you can use one of the following approaches:

### Run specific tests

```bash
# Run a specific test pattern using Node's test runner
node --test --test-only "constructor" ./test/lib/scaling-algorithm.test.js

# Or run individual tests with a longer timeout
npx borp -c 1 --timeout=10000 ./test/lib/scaling-algorithm.test.js
```

### Run individual test files

If you encounter timeout issues, run specific portions of the tests:

```bash
# For basic tests
node --test --test-only "calculateTrend|calculateVariability" ./test/lib/scaling-algorithm.test.js

# For metrics processing tests
node --test --test-only "processPodMetrics|getPerformanceSuccessScore" ./test/lib/scaling-algorithm.test.js

# For scaling decision tests
node --test --test-only "calculateScalingDecision" ./test/lib/scaling-algorithm.test.js

# For history and clustering tests
node --test --test-only "addPerfHistoryEvent|updateClusters" ./test/lib/scaling-algorithm.test.js
```

## Seeding demo data

`scripts/seed-time-windows.js` fills one application's time-window history with a realistic load
shape (quiet nights, busy weekday business hours, weekends lower, slow growth, occasional spikes),
then triggers categorization and prediction — all through a single endpoint that resolves the app
by name.

```bash
# one-time: enable the seed endpoint in the ICC runtime — PLT_SCALER_SEED_API_ENABLED=true
pnpm run seed:planner --app leads-demo
```

The package command runs the equivalent direct invocation:

```bash
ICC_API_URL=https://icc.plt node scripts/seed-time-windows.js --app leads-demo
```

To target a different ICC installation, set `ICC_API_URL` on the package command:

```bash
ICC_API_URL=https://icc.example.com pnpm run seed:planner --app leads-demo
```

Overrides (env): `ICC_API_URL` (default `https://icc.plt`), `SEED_MAX_PODS` (30), `SEED_MONTHS` (3),
`SEED_WINDOW_MINUTES` (60 — must match the scaler's `PLT_SCALER_TIME_WINDOW_MINUTES`),
`ICC_INSECURE_TLS` (default on, skips the local k3d self-signed cert).

Before inserting the mock history, the seed sets the application's hard maximum to `SEED_MAX_PODS`
while preserving its existing hard minimum. It then rebuilds categories, predictions and suggestions. A window's
`setMinPods` is recorded as what was applied then (`applied_limits`, no schedule); each `applied[]` entry becomes a
recurring schedule with the `suggestion` source (replacing the ones an earlier seed made).

The endpoint replaces the app's existing windows and is gated by `PLT_SCALER_SEED_API_ENABLED`
(default `false`). When enabled, the scaler registers `POST /applications/seed` (v2 algorithm only)
and the `main` gateway lets `POST /scaler/applications/seed` through without authentication. When
disabled, the route does not exist and the gateway requires authentication for it. Keep it off
outside demo environments.

All individual tests should pass correctly when run with appropriate timeouts.
