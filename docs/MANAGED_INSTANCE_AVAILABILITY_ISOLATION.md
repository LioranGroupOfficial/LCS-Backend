# Managed instance availability isolation

## Verified root cause

The admin Hosting SSR request called `GET /api/admin/hosting`, which forced a full hosting reconciliation before reading MongoDB metadata. Reconciliation performed live `GET /v1/admin/status` calls against every hosting node. A stopped or unreachable CX node therefore rejected the metadata request.

The Shared Hosting SSR request called `GET /api/admin/shared-hosting`, which awaited both the live Rust snapshot and the remote tenant registry before returning. A failed data-plane request propagated into the Next.js route and reached the generic app error boundary, producing “Temporarily unavailable”.

## New architecture

MongoDB-backed node and allocation metadata is the control plane. Rust management status, tenant registry reads, and live metrics are data-plane observations. Control-plane list requests no longer perform live remote calls. Shared Hosting returns stored tenant metadata even when the live snapshot is unavailable; the live snapshot is nullable and rendered as an inline widget state.

Hosting health is exposed independently at `GET /api/admin/hosting/:id/health`. It has per-node cache, in-flight request deduplication, a three-failure circuit cooldown, bounded cache pruning, and an abort-backed request deadline. Health does not infer `stopped` from a failed connection; a failed probe is `unreachable`.

## Modified files

Backend:

- `src/modules/admin/admin-hosting.controller.ts` — metadata-only list and isolated health endpoint.
- `src/modules/admin/admin-shared-hosting.controller.ts` — stored metadata first; live snapshot optional.
- `src/modules/shared-hosting/shared-hosting.service.ts` — control-plane tenant metadata projection.
- `src/modules/hosting/managed-instance-health.service.ts` — typed health boundary, cache, circuit breaker, deduplication.
- `src/modules/hosting/hosting.module.ts` — health service wiring.
- `src/integrations/liorandb-admin/client.ts` — caller-selectable timeout/retry options for probes.

Frontend:

- `src/app/(admin)/admin/hosting/AdminHostingClient.tsx` — independent health polling, visibility-aware refresh, inline unreachable state and retry.
- `src/app/(admin)/admin/shared-hosting/page.tsx` — live metrics are optional; stored tenants remain visible.

## API contract changes

`GET /api/admin/hosting` remains compatible and now returns stored nodes without waiting for remote health. `GET /api/admin/shared-hosting` remains compatible; `snapshot` may be `null`, while `tenants` is sourced from stored allocations.

New health response:

```json
{
  "success": true,
  "health": {
    "instanceId": "...",
    "status": "unreachable",
    "reachable": false,
    "checkedAt": "...",
    "lastSuccessfulCheckAt": null,
    "error": { "code": "INSTANCE_UNREACHABLE", "message": "Unable to connect to this instance.", "retryable": true },
    "metrics": null
  }
}
```

## Health states and configuration

States are `unknown`, `checking`, `healthy`, `degraded`, `unreachable`, `stopped`, and `maintenance`. This implementation reports `stopped` only when a trusted provider state is added; a failed connection is `unreachable`.

- Request deadline: 3 seconds, with transport `AbortController` cancellation.
- Connection/deadline starting point: 2 seconds documented target; the current admin status probe uses the 3-second total request deadline supported by the existing HTTP client.
- Polling interval: 30 seconds, paused when the browser tab is hidden.
- Cache TTL: 15 seconds.
- Circuit threshold: 3 consecutive failures.
- Circuit cooldown: 30 seconds.
- Cache bound: stale entries are pruned after four TTL windows; the map is bounded operationally at 1000 active entries.
- Probe retries: zero for health probes. Existing non-health client behavior is unchanged.

## Test results

- Backend `pnpm build`: passed.
- Backend `pnpm test:resilience -- --runInBand`: passed, 2 suites and 22 tests.
- Frontend `npm run typecheck`: passed.
- Frontend `npm run build`: passed.
- Frontend `npm run lint`: not clean due to 424 pre-existing repository lint errors, including unrelated `any` usage and existing React hook rules. No unrelated lint cleanup was performed.

The required full matrix (healthy/unreachable combinations, hangs, TLS/auth failures, recovery, visitors, retries, navigation cancellation, authorization, control-plane failure, and session expiry) still needs dedicated isolated integration coverage; production instances were not stopped or modified.

## Known limitations

The new health endpoint currently probes hosting nodes, which is the existing administrative resource boundary. Live per-database metrics and shared-pool health still need separate typed endpoints if the UI later requires them. Shared tenant rows intentionally use stored allocation values and do not fabricate remote metrics while Rust is offline.

## Docker deployment

Build and run the existing images using the repository’s `Dockerfile` and `docker-compose.yml`; no image was built, pushed, or deployed for this change. Ensure the control-plane database environment remains configured, and keep the existing management gateway token and per-node endpoint configuration. A stopped managed node should now affect only its health/live-data state, not readiness or dashboard metadata.
