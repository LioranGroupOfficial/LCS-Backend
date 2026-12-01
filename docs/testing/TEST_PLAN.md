# Production-readiness test plan

## Safety boundary

Automated tests run with `NODE_ENV=test`, `LIORANDB_MEMORY_STORE=true`, synthetic authentication/encryption/payment values, no SMTP host, and a loopback control-plane URL on an unused port. Jest maps the ESM LioranDB driver and `jose` package to offline doubles that cannot make network calls. `.env.local` is never loaded in test mode.

The current `.env.local` is not a safe workload target: it contains SMTP credentials, control-plane/handoff secrets, and payment configuration even though its database URI is loopback. No test workload was sent to `localhost:5000`; no process was listening there during the audit.

## Test commands

| Command | Purpose |
|---|---|
| `pnpm test` | All bounded Jest suites, in band, isolated |
| `pnpm run test:unit` | Pure validation/security primitive tests |
| `pnpm run test:integration` | Disposable in-memory model tests |
| `pnpm run test:e2e` | In-process Nest HTTP route and smoke tests |
| `pnpm run test:security` | HTTP security and authorization manifest tests |
| `pnpm run test:concurrency` | 1/10/25/50/100-user bounded checks |
| `pnpm run test:resilience` | Retry and bounded recovery primitives |
| `pnpm run test:coverage` | Jest coverage output under `test/reports/coverage` |
| `pnpm run test:all` | Bounded suites plus build; no k6/soak/destructive work |
| `pnpm run test:load` | Manual k6 smoke/load script; local target guard required |
| `pnpm run test:stress` | Manual bounded stress script, maximum 100 VUs |
| `pnpm run test:spike` | Manual bounded spike script, maximum 100 VUs |
| `pnpm run test:soak` | Manual 60-minute soak; never part of `test:all` |

The k6 scripts require an independently started, disposable backend on exactly `http://localhost:5000` or `http://127.0.0.1:5000`. They abort for any other target and cap virtual users at 100. Smoke/read scenarios use only liveness and unauthenticated session discovery endpoints.

## Evidence policy

Reports distinguish executed tests from planned or blocked work. No production payment, SMTP delivery, control-plane mutation, database migration, destructive admin operation, crash injection, or long-duration soak was executed.
