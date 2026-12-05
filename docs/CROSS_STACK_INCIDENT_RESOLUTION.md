# Cross-Stack Incident Resolution

## 1. Executive summary

The December 3–4 initialization failure was caused by an invalid backend-only readiness probe. The backend selected the reserved collection `__liorandb_auth_probe__`; the SDK correctly rejected it before any database request was sent. The backend now performs a non-destructive authenticated read against the real `users` application collection, after checking existing-schema state, and initializes a new `lcs` database before that read. Permanent configuration/auth/schema failures are cached until the explicit reconnect path is used, preventing a request-driven retry storm.

No runtime SDK or Rust server defect was confirmed. The SDK and server agree that `__*` collections are protected. The Rust server authorizes `FindOne` before collection resolution, and the SDK attaches bearer metadata to gRPC requests. No frontend source change was justified by this incident; the frontend already treats backend 500/503/session-hydration failures as service-unavailable conditions. Its production build remains blocked in this environment because `next/font/google` cannot fetch Google Fonts without network access.

## 2. Exact immediate root cause

Before the repair, `src/database/connection.ts` executed:

```ts
db.collection('__liorandb_auth_probe__').findOne({ _id: '__liorandb_auth_probe__' });
```

`@liorandb/driver@2.0.11` intentionally rejects collection names beginning with `__` in `validateCollectionName`. The Rust DBMS has the same rule in `validate_collection_name`, and internal metadata uses reserved names. Therefore the failure was a backend configuration error, not a transport or database outage. The exception occurred before `FindOne`, which matches the production measurements of zero database operations and zero database duration.

The repair preserves the reserved namespace rule. Existing `lcs` databases are probed with a read-only lookup in `users`; new `lcs` databases first run the existing idempotent collection/index initialization and then perform the same read. No probe documents, health collections, deletes, renames, or destructive migrations are introduced.

## 3. Earlier authentication failure investigation

Confirmed facts:

- The SDK gRPC transport creates `authorization: Bearer <access token>` metadata for every data RPC, including `FindOne`.
- `LioranDBClient.connect()` authenticates username/password through the HTTP control-plane login when an HTTP-capable URI is supplied, stores the returned access token in its token manager, and then creates the data transport.
- The Rust `FindOne` handler calls `require_data_permission` before database/collection lookup. The authorization path extracts the principal, resolves tenant scope, checks permissions, and maps unauthorized failures to unauthenticated/permission-denied status.
- The backend does not treat `isConnected()` alone as readiness. It now requires collection listing, application initialization where applicable, and an authenticated document read before publishing the singleton.
- Runtime authenticated operation failures are invalidated by the existing backend performance boundary without replaying the failed operation.

The earlier `LDB_AUTH_REQUIRED` incident is therefore not reproduced by local source inspection as a confirmed SDK or Rust defect. The most likely production cause was a stale/failed authenticated client or a transport/proxy path that lost authentication state; the backend lifecycle already contains invalidation and synchronized reconnect handling, and the new probe makes that failure visible during initialization rather than after readiness is published. A live staging server test with the deployed proxy and credentials is still required to prove the production transport path.

## 4. Confirmed defects and ownership

| Component | Confirmed defect | Evidence | Ownership | Status |
|---|---|---|---|---|
| NestJS backend | Reserved internal collection used as authenticated probe | `src/database/connection.ts` called `collection('__liorandb_auth_probe__')`; SDK validation rejected it | Backend | Fixed |
| NestJS backend | Permanent initialization failures could be retried on every later request | `connectToDatabase()` recreated initialization after a failed attempt with no permanent-failure sentinel | Backend | Fixed |
| TypeScript SDK | No runtime defect confirmed | Reserved-name rejection, credential parsing, token metadata, and lifecycle tests pass | SDK | No runtime change required |
| Rust server | No runtime defect confirmed in this incident path | Reserved-name validation and authenticated `FindOne` authorization are present; cargo check passes | Rust server | No change required |
| Frontend | No incident-path defect confirmed | API client uses `/api/auth/me` for CSRF bootstrap, no-store requests, generation guards, and 500/503 service-unavailable mapping | Frontend | No source change required |

## 5. Files modified

Backend:

- `src/database/connection.ts` — replaced the reserved probe, separated new/existing initialization ordering, and cached permanent failures until explicit recovery.
- `test/resilience/database-auth-availability.spec.ts` — resets the new lifecycle sentinel between tests.
- `test/security/historical-vulnerabilities.spec.ts` — regression assertions for the valid probe and permanent-failure guard.
- `docs/CROSS_STACK_INCIDENT_RESOLUTION.md` — this report.

SDK:

- `sdks/ldb-driver/ts-js/src/tests/database-api.test.ts` — regression assertion that reserved `__*` collection names remain rejected.

Frontend: no files modified.

Rust server/database: no files modified.

## 6. Significant changes

The backend now lists collections on the authenticated data plane. For an existing `lcs` database containing `users`, it performs a `FindOne` on `users` with an impossible synthetic identifier and then runs the normal idempotent schema/index synchronization. For a new `lcs` database, it performs the normal initialization first and then executes the read. A non-`lcs` database uses the first existing collection for a read-only probe when one exists.

The backend also stores the final non-transient initialization error in process state. Subsequent requests receive the same failure without opening new clients or performing three more attempts. `disconnectFromDatabase`, `invalidateDatabaseConnection`, and the explicit reconnect path clear the sentinel.

## 7. SDK/server compatibility matrix

| Contract | SDK 2.0.11 | Rust source | Result |
|---|---|---|---|
| `__*` collection names | Rejects in `validateCollectionName` | Rejects in DBMS validation; internal metadata is protected | Compatible |
| gRPC auth metadata | Bearer token added to each RPC | `FindOne` authenticates/authorizes before access | Compatible |
| Username/password login | HTTP control-plane login, token retained for data transport | HTTP auth/session endpoints issue the authenticated session | Compatible by design |
| `FindOne` missing document | Returns `null` | Returns `found=false` without mutation | Compatible |
| Index options | Supports `unique`, `sparse`, `partialFilter`; no TTL option | Supports unique/sparse/partial-filter index fields | Compatible for declared supported options |
| Transport fallback | HTTP fallback only when explicitly allowed; no mutation replay | HTTP/gRPC handlers share authorization boundaries | Compatible; staging proxy validation pending |

## 8. Database and index compatibility

The backend's adapter already strips MongoDB-only TTL options because SDK 2.0.11 does not expose `expireAfterSeconds`. Payment uniqueness declarations remain explicit and are not silently dropped: `razorpayOrderId_unique_sparse` and `razorpayPaymentId_unique_sparse` use supported unique+sparse options. Existing incompatible indexes are reported and are not dropped or replaced automatically. Existing documents and collection names are preserved.

The server source supports unique, sparse, and partial-filter index fields. The local source contains no evidence that the earlier payments `LDB_CONFIG_INVALID_OPTION` was still present after the existing adapter repair. A disposable-server integration test should still verify the deployed server build and installed SDK together before rollout.

## 9. Existing data and user/session compatibility

The repair is read-only for existing databases and does not change password hashes, `AUTH_SECRET`, session cookies, database users, or documents. Existing session identity checks remain tied to the current session's user ID, role, active flag, and session version. Login creates a fresh session and clears legacy cookie variants; logout destroys the current session. Database-authentication failures are classified as 503 dependency failures, not customer 401 invalid-credential responses.

## 10. Validation results

Completed:

- Code inspection across backend, frontend, SDK source, SDK tests, Rust server, Rust DBMS, protocol docs, and WAL/checkpoint reports.
- Backend `pnpm run build` — passed.
- Backend focused resilience/security tests — passed: 2 suites, 69 tests.
- SDK `npm run typecheck` — passed.
- SDK `npm run test:unit` — passed: 12 files, 97 tests.
- SDK `npm run build` — passed.
- Frontend `npm run typecheck` — passed.
- Rust `cargo check --locked` from `C:\\pro_projects\\Liorandb-Rust\\db` — passed with pre-existing warnings.

Not completed:

- Frontend `npm run build` — blocked because Next.js attempted to download Inter, JetBrains Mono, and Newsreader from Google Fonts and this environment could not reach `fonts.googleapis.com`. This is an environment/build reproducibility blocker, not a TypeScript error.
- No live server, staging database, production proxy, production credentials, or production data was accessed.
- No SDK/server authenticated integration test was run against a disposable Rust server.
- No WAL workload, crash/restart, or checkpoint benchmark was run. The existing `WAL_CHECKPOINT_ROOT_CAUSE.md` and `CHECKPOINT_INGEST_ROOT_CAUSE.md` report prior conservative fixes and explicitly record runtime validation as outstanding.

## 11. Release and packaging implications

No published SDK runtime behavior changed, so no SDK release or package-version change is required. The SDK test-only change should be included in the normal SDK branch validation. The backend must be rebuilt from source with the repaired `src/database/connection.ts`; an existing image containing the old compiled `dist/database/connection.js` will continue to fail.

Required artifacts:

- New backend Docker image containing the repaired NestJS build.
- No new Rust image is required for this incident unless staging interoperability identifies a separate deployed-version mismatch.
- No frontend deployment is required for the backend probe repair; resolve the font-fetch build policy before the next frontend release.

## 12. Manual deployment commands

These commands are templates to run only from the release environment after review, backup, and staging approval; they were not executed here:

```powershell
# Backend image, from the backend repository
pnpm install --frozen-lockfile
pnpm run build
docker build -t ghcr.io/liorangroupofficial/lcs-backend:<release> .
docker push ghcr.io/liorangroupofficial/lcs-backend:<release>

# Verify the image locally with synthetic/staging environment values only
docker run --rm --env-file .env.staging ghcr.io/liorangroupofficial/lcs-backend:<release>

# Deploy using the existing production orchestrator
docker compose -f docker-compose.yml pull lcs-backend
docker compose -f docker-compose.yml up -d --no-deps lcs-backend

# Verify dependency-aware readiness and liveness
curl --fail-with-body https://api.liorandb.com/health/live
curl --fail-with-body https://api.liorandb.com/health/ready
```

Do not copy production secrets into the repository or command line. Use the existing secret manager/orchestrator injection. Do not run the local `docker run` command with `.env.vps`, `.env.local`, or production credentials.

## 13. Recommended deployment order

1. Back up and verify recoverability of the LCS application database and the LioranDB server storage according to the existing runbook.
2. Deploy/verify the Rust server version intended for production in an isolated staging environment; confirm authenticated gRPC `FindOne`, collection listing, unique/sparse/partial indexes, and readiness.
3. Build and deploy the repaired backend image.
4. Confirm `/health/live` is 200 and `/health/ready` is 200 only after the authenticated `users` read and collection/index initialization succeed.
5. Exercise synthetic login, `/api/auth/me`, logout, and account switching in staging.
6. Roll out the backend gradually and monitor structured initialization, authentication, readiness, request ID, and database operation metrics.
7. Address the frontend font build reproducibility issue before the next frontend deployment; no frontend code was needed for this incident repair.

## 14. Backup and rollback requirements

Retain the previous backend image and deployment manifest. Roll back the backend image if readiness, authenticated reads, login, or dashboards regress. Do not roll back by deleting collections or changing data. If an index compatibility error appears, stop rollout and resolve it with an explicit, reviewed migration; the application must not drop or recreate an existing production index automatically. Preserve Rust WAL/checkpoint files and use the existing recovery/restore runbook only.

## 15. Remaining risks and blockers

- The deployed image may not match the local source or published SDK; image SBOM/version inspection is required before release.
- A staging integration run is still needed to validate the complete proxy → SDK → Rust authenticated metadata path.
- The frontend repository still contains server-side legacy direct database modules and routes. They are not browser-to-database connections and were not changed because this incident's production path is the NestJS backend, but they remain an architectural migration risk against the stated backend-authoritative target.
- The frontend production build depends on network-fetched Google Fonts; self-hosting or an approved build-time font cache is needed for deterministic offline/air-gapped builds.
- WAL/checkpoint runtime behavior remains unverified in this task; no storage code was changed because the current exception is independently explained by the reserved collection probe.

