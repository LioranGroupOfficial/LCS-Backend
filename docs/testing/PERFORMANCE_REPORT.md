# Performance report

## Executed

No k6 workload was executed. `localhost:5000` was not listening, and no separate disposable backend process was available. Running load against the existing environment would violate the isolation requirement because `.env.local` contains external integration credentials.

## Prepared workloads

`test/load/smoke.js`, `baseline.js`, `load.js`, `spike.js`, `stress.js`, and `soak.js` are reusable k6 scenarios with a hard local-target allowlist, 100-VU ceiling, expected-429 separation, timeout/error counters, and p95/p99 thresholds of 250 ms/1000 ms for ordinary reads. CPU, RSS, heap, event-loop, and connection-pool metrics still require a disposable process-side collector and are intentionally not fabricated here.

## Results

| Workload | Result |
|---|---|
| Smoke, 1 VU / 30 s | Not executed |
| Baseline, 10 VU / 2 min | Not executed |
| Load, up to 100 VU / 10 min | Not executed |
| Spike | Not executed |
| Bounded stress | Not executed |
| Soak, 50 VU / 60 min | Not executed |

