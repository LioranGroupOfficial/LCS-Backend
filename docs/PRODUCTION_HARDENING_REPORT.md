# LCS Backend Production Hardening Report

Date: 2026-12-01  
Repository: `LioranGroupOfficial/LCS-Backend`  
Scope: local `main` checkout, source and configuration review plus source remediation

## 1. Executive summary

The repository was reviewed as a NestJS 11 service using the LioranDB driver, iron-session, Razorpay, SMTP, scheduled billing, and LioranDB control-plane integrations. High-risk findings were found in invoice payment settlement, payment/order concurrency, database update semantics, cron authentication, password-reset/OTP replay, administrative hosting responses, SMTP transport hardening, error disclosure, and unbounded request/result state.

High-impact verified source defects in scope were remediated or bounded, with the remaining limitations classified below. The final `npm run build` passed. Runtime tests, integration tests, dependency advisories, Docker execution, Razorpay, SMTP, control-plane, and production-database behavior were deliberately not executed because this checkout may be connected to real services and the task prohibited those actions.

The service is not yet production-validated. The most important remaining deployment requirement is a shared rate-limit store for horizontally scaled instances. The current implementation is bounded and fail-closed locally, but remains per-process by design because Redis was not silently added as a mandatory dependency.

## 2. Installed skills used

The following installed skills were read and applied:

- `backend-security-audit`
- `nestjs-code-audit`
- `nestjs-architecture-principles`
- `nestjs-features-performance`
- `nestjs-oop-design-patterns`
- `nestjs-professional-software-engineering`

The installed catalog did not contain separate skills named “Security Best Practices”, “TypeScript Best Practices”, “Code Review”, “Testing and Reliability”, or “Production Deployment”. Their relevant requirements were covered by the skills above. `nestjs-git-commit-pr-message` was not used because no commit, push, or pull request was requested. No skill was created or installed.

## 3. Reviewed scope

The review covered all tracked and present files under `src/`, `test/`, configuration, manifests, lockfile, ignore rules, README, and existing deployment surface. Specifically reviewed:

- Every controller and module under `src/modules/`, including auth, customers, instances, invoices, payments, billing/wallet, support, coupons, account verification, admin, shared hosting, provisioning, studio, control-plane, webhooks, and notifications.
- Common guards, decorators, validation, CSRF interceptor, correlation/security middleware, rate limiting, error/filter handling, audit logging, crypto, and structured logging.
- LioranDB adapter, connection singleton, database service/module, indexes, all inspected database models, and the actual `@liorandb/driver` API available in `node_modules`.
- Razorpay integration, payment settlement, invoice checkout, webhook settlement, scheduled billing, renewal lease, provisioning/reconciliation, control-plane URL validation, credential encryption, and email transport/templates.
- Existing unit, security, integration, concurrency, resilience, and e2e test configuration. Tests were not run.
- `package.json`, `pnpm-lock.yaml`, `tsconfig*`, Nest CLI configuration, `.gitignore`, environment loading/validation, and the previously absent Docker/CI surface.

## 4. Route and trust-boundary inventory

Routes were enumerated from controller decorators and checked against guard usage. The inventory is grouped by trust boundary:

| Boundary | Route families and methods | Main control |
|---|---|---|
| Public/process health | `GET /`, `GET /health/live`, `GET /health/ready` | Readiness checks LioranDB without diagnostics |
| Public auth | `/api/auth`: `GET me`; `POST signup`, `login`, `logout`, `forgot-password`, `reset-password`; guarded `POST verify-email`, `resend-otp` | CSRF, Zod schemas, session guard where required, action limits |
| Verified customer | Account verification create/confirm/status; customer account, dashboard, legal, notifications, instances, invoices, free-tier, support, studio handoff | Session, verified email/account guards, ownership checks, rate limits |
| Customer/public billing | `POST /api/coupons/validate`; customer invoice estimate/list/get/checkout/verify | Server-side pricing and customer ownership |
| Administrative | `/api/admin/billing`, `/databases`, `/hosting`, `/instances`, `/shared-hosting`, `/coupons`, `/support`, `/wallet` | Session guard plus explicit `admin` role metadata; admin responses are allowlisted where sensitive |
| System | `/api/system/database/reconnect` | Explicit system/admin role boundary; no fallback role authorization |
| Webhook | `POST /api/webhooks/razorpay` | Raw body and Razorpay signature verification; authoritative order/payment records |
| Scheduled job | `POST /api/cron/renewals` | Dedicated `CRON_SECRET`, constant-time comparison, distributed renewal lease |

Financial endpoints were treated as higher trust boundaries than ordinary customer reads. Control-plane endpoints were treated as SSRF and credential-bearing boundaries. No frontend visibility was used as an authorization boundary.

## 5. Findings and remediation status

Status labels follow the requested vocabulary. “Runtime verified” is not inferred from compilation.

### P0/P1 financial integrity

1. **Invoice checkout accepted insufficient provider evidence — FIXED BUT NOT RUNTIME VERIFIED.** Invoice verification now requires the authoritative local payment record, authenticated owner, exact server-side integer paise amount, INR currency, matching Razorpay order/payment IDs, captured status, and a signature. Payment and invoice writes use guarded atomic updates.

2. **Invoice checkout could create multiple payable orders concurrently — FIXED BUT NOT RUNTIME VERIFIED.** Invoice checkout now claims a short database-backed checkout lease before calling Razorpay. Only the lease owner can link the resulting order and payment record; failures clear the lease.

3. **Account-verification payment reuse/ownership risk — FIXED BUT NOT RUNTIME VERIFIED.** The fixed policy is exactly 3000 paise/INR/captured, requires the local authoritative record and owner, rejects payment IDs already assigned to another local record, and uses guarded settlement updates. Duplicate confirmation/webhook side effects are suppressed.

4. **Webhook invoice capture and replay handling — FIXED BUT NOT RUNTIME VERIFIED.** Webhooks require raw-body signature verification, captured status, exact amount/currency/order/owner, and cannot replace a settled invoice with another payment ID. State updates are idempotent at the payment/invoice boundaries.

5. **Non-atomic LioranDB adapter `findOneAndUpdate` — FIXED BUT NOT RUNTIME VERIFIED.** Production-mode adapter updates now use the driver’s atomic `updateOne` with a guarded filter. The prior read/mutate/save path that allowed concurrent lease, wallet, OTP, and provisioning writers to overwrite each other was removed. The adapter no longer wraps non-idempotent remote `$inc`/`$push` writes in an additional retry layer; driver-level bounded retry/idempotency remains authoritative.

6. **Payment identifier uniqueness — FIXED BUT NOT RUNTIME VERIFIED.** Sparse unique indexes were added for Razorpay order and payment identifiers. Existing production data must be checked for duplicates before index initialization is considered ready.

7. **Cross-record payment/invoice transaction limitation — PARTIALLY FIXED.** LioranDB transaction semantics were not invented. Payment and invoice transitions are individually atomic, and webhook/retry paths can reconcile an interrupted settlement. A process crash after one record commits and before the second record commits can still require reconciliation; staging must exercise that recovery path.

### P1 authentication and authorization

8. **Password-reset replay and excessive token lifetime — FIXED BUT NOT RUNTIME VERIFIED.** Reset lifetime is 15 minutes. Tokens are atomically claimed, session versions are incremented, stale claims can be recovered, and a user marker prevents a crash after password write from applying a second password change.

9. **OTP reuse race — FIXED BUT NOT RUNTIME VERIFIED.** Email verification records now carry `usedAt`; the code is atomically claimed before account activation and is cleared when a new code is issued.

10. **Administrative route missing role metadata could fail open — FIXED BUT NOT RUNTIME VERIFIED.** `RolesGuard` now fails closed for `/api/admin/` and `/api/system/` routes with missing role metadata. Existing explicit role checks remain.

11. **Session/disabled-account/role-version enforcement — FIXED AND VERIFIED BY SOURCE REVIEW, NOT RUNTIME VERIFIED.** Session guard reloads the user, rejects inactive users, requires session role and sessionVersion to match the database, and fails closed on session/database errors. Password changes increment sessionVersion.

12. **Cron endpoint accepted missing secret and fell back to AUTH_SECRET — FIXED BUT NOT RUNTIME VERIFIED.** The endpoint requires a dedicated `CRON_SECRET`; missing configuration returns 503, wrong credentials return 401, and comparisons are constant-time. Job overlap uses the existing database renewal lease.

### P1 infrastructure and credential boundaries

13. **Admin hosting responses exposed encrypted control-plane credentials — FIXED BUT NOT RUNTIME VERIFIED.** Hosting responses now pass through an explicit safe-field projection that excludes encrypted tokens and root passwords.

14. **Admin control-plane test endpoint accepted arbitrary endpoints — FIXED BUT NOT RUNTIME VERIFIED.** Test/create/update endpoints now normalize and allow only the approved LioranDB management domain (or localhost outside production), preventing arbitrary SSRF/control-plane targeting. Error responses no longer return raw handshake messages.

15. **Hosting update mass assignment — FIXED BUT NOT RUNTIME VERIFIED.** Update fields are allowlisted and control-plane token input is encrypted rather than assigned directly.

16. **Infrastructure operation safety — PARTIALLY FIXED.** Existing provisioning/reconciliation logic was reviewed and its bounded control-plane client paths were preserved. No live operations were executed. Cross-instance provisioning/reconciliation behavior still requires staging tests against disposable nodes, particularly partial failure and credential-rotation recovery.

### P1/P2 HTTP, email, and resource safety

17. **In-memory rate limiter leakage and missing global protection — PARTIALLY FIXED.** The local store is capped at 10,000 entries, periodically sweeps expired entries, clears on shutdown, fails closed at capacity, and now applies a global 120 requests/minute limit while retaining endpoint-specific limits. It remains per-process and does not survive restarts. A shared Redis-compatible store or equivalent must be selected before relying on rate limits across multiple replicas; no mandatory dependency was silently introduced.

18. **SMTP downgrade and weak transport defaults — FIXED BUT NOT RUNTIME VERIFIED.** The transporter is reused, bounded, timeout-configured, and restricted to port 587 with `secure: false`, `requireTLS: true`, certificate verification, and TLS 1.2+. The retry recreates the same STARTTLS transport and never falls back to port 465.

19. **HTML injection in email templates — FIXED BUT NOT RUNTIME VERIFIED.** User-controlled names, subjects, reasons, reply content, invoice values, reset URLs, and shared layout URLs are escaped at HTML boundaries. Authored trusted HTML remains supported for templates.

20. **Sensitive error/log disclosure — FIXED BUT NOT RUNTIME VERIFIED.** Raw driver/API/action error messages were removed from generic responses/logging paths; correlation IDs are returned for HTTP failures; structured logger redaction remains enabled. Some control-plane diagnostic logs still include target identifiers and sanitized endpoint context and should be reviewed in the staging log sink.

21. **Unbounded result sets and arrays — FIXED BUT NOT RUNTIME VERIFIED.** Limits were added to customer/admin invoices, instances, databases, coupons, tickets, billing customer scans, and other list paths. Legal policy input is capped at 20 unique IDs. Full pagination remains a follow-up API improvement for large tenants.

22. **Request/configuration hardening — FIXED BUT NOT RUNTIME VERIFIED.** Port defaults to 5000, proxy hops are explicit, `x-powered-by` is disabled, JSON/urlencoded bodies are bounded, request timeouts are applied, CORS remains allowlisted, HSTS is enabled in production, and production environment validation requires database, session, encryption, Razorpay, cron, SMTP, and APP_URL configuration.

## 6. Implemented changes

Key changes include:

- Atomic, guarded LioranDB update path and removal of unsafe adapter-level retries for non-idempotent remote writes.
- Authoritative captured-payment policy and safer account-verification/invoice settlement paths.
- Invoice checkout lease and unique payment identifiers.
- OTP claim marker and password reset claim/recovery marker.
- Fail-closed admin/system role behavior.
- Bounded global/local rate limiting with cleanup and shutdown handling.
- Dedicated cron secret validation and generic failure responses.
- Control-plane endpoint allowlisting and safe hosting-node serialization.
- Secret validation is quote-aware. Studio handoff and credential-encryption keys accept 32-64 random bytes encoded as base64url or an existing 32-byte hexadecimal key; longer base64url values are reduced to the required 32-byte AES key with SHA-256. SMTP port parsing also normalizes wrapper quotes before enforcing numeric port 587.
- SMTP STARTTLS-only transporter and escaped HTML email rendering.
- Safer error responses, redacted logs, correlation IDs, HSTS, request limits/timeouts, and stricter environment validation.
- Bounded list queries and legal-input limits.
- Non-root multi-stage Dockerfile, `.dockerignore`, `.env.example`, pinned-action CI, CodeQL workflow, secret-pattern check, build/security-test/audit workflow.

## 7. Changed files

Application and configuration changes:

`src/app.module.ts`, `src/main.ts`, `src/config/configuration.ts`, `src/config/env.validation.ts`, `src/common/common.module.ts`, `src/common/http/global-rate-limit.middleware.ts`, `src/common/http/security-headers.middleware.ts`, `src/common/guards/auth.guards.ts`, `src/common/guards/rate-limit.service.ts`, `src/common/errors/index.ts`, `src/common/filters/auth-exception.filter.ts`, `src/common/audit/index.ts`, `src/database/adapter.ts`, `src/database/models/EmailVerification.ts`, `src/database/models/PasswordReset.ts`, `src/database/models/Payment.ts`, `src/database/models/Invoice.ts`, `src/database/models/User.ts`, `src/integrations/email/templates.ts`, `src/integrations/email/transporter.ts`, `src/jobs/monthly-billing.job.ts`, `src/jobs/renewals.controller.ts`, `src/modules/auth/auth.module.ts`, `src/modules/auth/auth.service.ts`, `src/modules/account-verification/account-verification.controller.ts`, `src/modules/payments/account-verification-payment.service.ts`, `src/modules/payments/payment-policy.ts`, `src/modules/invoices/invoices.controller.ts`, `src/modules/invoices/invoices.service.ts`, `src/modules/webhooks/razorpay-webhook.controller.ts`, `src/modules/admin/admin-hosting.controller.ts`, `src/modules/admin/admin-billing.controller.ts`, `src/modules/admin/admin-databases.controller.ts`, `src/modules/admin/admin-instances.controller.ts`, `src/modules/instances/instances.controller.ts`, `src/modules/coupons/coupons.controller.ts`, `src/modules/customers/customer-legal.controller.ts`, `src/modules/billing/billing.service.ts`, `src/modules/support/support.controller.ts`, `src/modules/notifications/notifications.service.ts`, and `src/modules/customers/customer-account.controller.ts`.

New repository files:

- `.env.example`
- `.dockerignore`
- `Dockerfile`
- `.github/workflows/ci.yml`
- `.github/workflows/codeql.yml`
- `test/security/production-hardening.spec.ts`
- `docs/PRODUCTION_HARDENING_REPORT.md`

## 8. Regression tests

Added `test/security/production-hardening.spec.ts` covering captured payment identity/amount/status, fail-closed administrative role metadata, and rate-limit expiry cleanup/bounded-store behavior. Existing security, authorization-boundary, payment-settlement, concurrency, integration, and e2e tests were preserved.

All tests were written but unexecuted, as required. No real database, Razorpay, SMTP recipient, cloud instance, hosting node, or production account was used.

## 9. Dependency changes and audits

The runtime dependency `express` was made explicit because the application imports it directly and pnpm’s production prune does not guarantee a top-level peer dependency remains available. The existing pnpm lockfile was updated to `express@5.2.1`; no other runtime or development package was added, removed, or upgraded. The package manager is pinned to pnpm 10.33.0, and only the reviewed native build dependencies (`@parcel/watcher`, `argon2`, `protobufjs`) are permitted to run install-time build scripts.

- `npm audit --omit=dev --json`: not usable because the repository has no `package-lock.json` (`ENOLOCK`).
- `pnpm audit --prod --audit-level high`: attempted as a read-only audit but could not reach the npm audit endpoint from the environment (`EACCES`/registry request failure).
- No `npm audit fix --force` was run.

The CI workflow performs a production dependency audit in GitHub’s network environment. Its result remains unverified until CI runs.

## 10. Required environment and infrastructure

Production must supply the variables documented in `.env.example`, including `LIORANDB_URI` or `MONGODB_URI`, `AUTH_SECRET` (at least 32 characters), a `CREDENTIAL_ENCRYPTION_KEY` encoding 32-64 random bytes as base64url or a 64-character hexadecimal key, `APP_URL`, Razorpay keys/webhook secret, dedicated `CRON_SECRET`, SMTP host/user/password, and `SMTP_PORT=587`. Studio handoff encryption derives its dedicated subkey from `CREDENTIAL_ENCRYPTION_KEY`; no separate handoff secret is configured. Production must not enable the mock driver or HTTP fallback for remote LioranDB unless the deployment security review explicitly permits it.

The reverse proxy must preserve the configured `TRUST_PROXY_HOPS` topology, forward HTTPS correctly, and expose only the public application port. Caddy/VPS changes were not made.

For more than one application replica, provide a shared Redis-compatible rate-limit store or an approved equivalent and adapt `RateLimitService` before production. The current bounded local limiter is a safe fallback, not a distributed guarantee.

The unique financial indexes require a staging/preflight duplicate scan before production index initialization. No migration or destructive cleanup was run.

## 11. Deployment considerations

The added Dockerfile builds with pinned pnpm, installs Python/compiler tooling only in the build stage for the `argon2` native fallback, prunes development dependencies, runs as the non-root `node` user, exposes port 5000, and includes a liveness health check. The requested `docker build --pull --platform linux/amd64 -t liorandb/api:backend .` completed successfully. The existing Caddy/VPS architecture remains the deployment boundary; no live infrastructure was changed.

CI has read-only repository permissions, does not deploy, and pins checkout/CodeQL actions to immutable commit SHAs. Pull requests receive no production secrets. CodeQL and CI results are unverified until GitHub executes them.

## 12. Build results

Final permitted validation command:

```text
npm run build
```

Result: **passed** (`nest build`, exit code 0). The build passed after the final source changes.

Container validation: **passed** for `linux/amd64` with image tag `liorandb/api:backend`. The image compiled the application, pruned development dependencies, and exported successfully. A temporary test-mode container with synthetic quoted base64url credential/Studio keys and quoted SMTP port `"587"` returned `200 {"status":"ok"}` from `/health/live`; it was stopped and removed afterward.

## 13. Tests not executed

The existing test suite and the new regression tests were not executed. No lint, formatting sweep, test/e2e/integration/concurrency/resilience/load/stress/spike/soak command, migration, seed, payment, email, provisioning, or live control-plane operation was run. The requested Docker image build and a local test-mode liveness smoke check were executed successfully; the image was not run against production configuration.

## 14. Remaining vulnerabilities and unverified assumptions

- Distributed rate limiting is unresolved until a shared store is selected and integrated.
- LioranDB remote atomic-update and unique-index behavior has not been exercised against a disposable staging server.
- Cross-document financial recovery still depends on idempotent reconciliation/webhook delivery rather than a transaction primitive not exposed by the reviewed driver.
- Existing production data may contain duplicate Razorpay IDs that would prevent a unique-index build.
- Control-plane partial failure, provisioning cleanup, credential rotation, and tenant isolation require disposable-node staging tests.
- SMTP certificate/STARTTLS behavior, Razorpay capture responses, webhook delivery, Caddy proxy behavior, and iron-session cookie behavior require staging validation.
- The CodeQL action pin and CI audit workflow were source-reviewed but not executed.
- No claim is made that a successful TypeScript build proves runtime authorization or payment security.

## 15. Production blockers

Do not promote directly from this source-only pass. Before production validation, complete:

1. Staging deployment with disposable LioranDB data and mocked/sandbox external services.
2. Duplicate payment/order/index preflight.
3. Multi-replica rate-limit decision and shared-store validation.
4. Behavioral HTTP tests for every protected route family and tenant boundary.
5. Payment confirmation/webhook race, replay, wrong-owner, wrong-amount, and interrupted-settlement tests.
6. Password-reset/OTP concurrent-request tests and session revocation checks.
7. Provisioning partial-failure/reconciliation tests without live customer nodes.
8. CI execution, dependency audit, CodeQL result review, and secret-scanning review.
9. Caddy/VPS readiness, liveness, graceful shutdown, log-redaction, resource-limit, and rollback rehearsal.

## 16. Recommended next validation steps

Use a disposable staging environment only. Mock Razorpay and SMTP, use a sandbox LioranDB instance, seed synthetic tenants, run the new security tests plus existing security/concurrency/integration tests, exercise two application replicas, and inject failures between each financial write. Review the resulting logs for correlation IDs and absence of credentials before approving production deployment.
