# LioranDB Cloud Dashboard → NestJS migration manifest

Audit date: 2026-11-30 (Asia/Calcutta)  
Source audited: `C:\pro_projects\app-liorandb-com` (the requested `C:\Users\Omen\Downloads\projects\LioranDB-Dashboard` path does not exist; this workspace contains the matching Next.js dashboard)  
Target: `C:\Users\Omen\Downloads\projects\lcs-backend`

## Executive result

The dashboard is a Next.js 16.3.3 full-stack control plane. It is not a thin UI: route handlers, React Server Components, layouts, shared library code and scripts all reach the application LioranDB database, the Rust/LioranDB management plane, Razorpay, SMTP and encrypted credential storage.

Inventory:

- 78 `src/app/api/**/route.ts` files exporting 96 HTTP methods: 57 POST, 26 GET, 7 DELETE, 4 PATCH, 1 PUT and 1 OPTIONS.
- 20 application models, backed by a custom Mongoose-shaped adapter over `@liorandb/driver` rather than the Mongoose package claimed by older docs.
- 63 backend library files, 45 relevant UI/component files, 4 operational scripts and 3 docs inspected.
- 28 server-rendered pages/layouts/components directly import the database or backend services. The customer dashboard widget subtree adds more server-side query work through imported async widgets.
- The Nest target began as a starter, but now contains the database/configuration foundation, authentication foundation, control-plane integration, provisioning services and the scoped provisioning/admin controllers described below. The Next dashboard remains the live rollback boundary.

This is a behavior-preserving extraction. The Next dashboard must remain the system of record for UI delivery until the replacement controllers pass contract and cutover checks.

## Phase implementation status (target repository)

This phase established the NestJS foundation and migrated persistence/foundational code without changing the read-only source dashboard or touching production data.

Completed in `C:\Users\Omen\Downloads\projects\lcs-backend`:

- `src/database/`: the LioranDB connection lifecycle, bounded driver options, adapter, ObjectId/Types compatibility exports, index initialization and all 20 source models. Collection names, declared indexes, enum values, timestamps, defaults and serialization methods were carried over from the dashboard files.
- `src/config/`: ConfigModule loading from `.env.local` then `.env`, fail-closed validation for production authentication/encryption/database/payment/SMTP configuration, and no generated replacement secrets.
- `src/common/`: AES-256-GCM/SHA-256/token utilities, audit wrapper, request correlation IDs, redacted structured logging and dashboard security headers. The copied development encryption-key fallback was removed; `CREDENTIAL_ENCRYPTION_KEY` is now required when encryption is used and in production startup validation.
- `src/modules/auth/`: Argon2 password provider, iron-session-compatible `liorandb_session` options, and Nest-safe authorization checks without Next redirects/imports.
- `src/modules/billing/`: billing arithmetic, plans, coupons, wallet operations and injectable service facades; `src/modules/notifications/` and `src/modules/policies/` received equivalent providers.
- `src/integrations/`: the copied email and LioranDB control-plane integrations, with Next aliases removed. `src/jobs/` contains the injectable monthly billing job wrapper but does not schedule or execute it during bootstrap.
- `src/health/`: public `/health/live` and dependency-aware `/health/ready`; readiness returns a generic unavailable response and does not disclose URI, host or driver details.
- `src/app.module.ts` and `src/main.ts`: module graph, graceful shutdown hooks, CORS, one-hop trusted-proxy setting (to be confirmed against deployment topology), global request ID/security middleware and structured logger registration.
- `package.json`/`pnpm-lock.yaml`/`tsconfig.json`: required runtime dependencies, lockfile resolution and CommonJS/Node module resolution compatible with the copied adapter's dynamic imports.

Pending before behavior cutover:

- Port the remaining exported HTTP methods into Nest controllers and preserve every request/response/status/header/cookie contract in the route parity matrix below; auth/account-verification/customer and the scoped provisioning/admin subset are implemented, while other route families remain pending.
- Add global exception/validation mapping, shared/distributed rate limiting, payment/webhook idempotency, and route-level no-store behavior where credentials are returned.
- Add production control-plane reconciliation/observability and confirm the actual number of ingress proxy hops before deployment.
- Wire jobs to an external scheduler or durable job runner; do not run monthly billing from Nest startup.
- Run compatibility/contract tests in a non-production environment in a later phase. Tests remain intentionally unrun in this phase.

Authentication phase completed in this change:

- `AuthController` covers `GET /api/auth/me` and the seven existing auth POST contracts: signup, login, logout, email verification, OTP resend, forgot password and reset password.
- `AccountVerificationController` covers create-order, confirm and status under the existing `/api/account-verification` paths, including the existing INR 3,000 Razorpay amount, payment reconciliation, session refresh, audit and notification side effects. The backend returns only `RAZORPAY_KEY_ID`; it does not read `NEXT_PUBLIC_RAZORPAY_KEY_ID`.
- `CustomerAccountController` and `CustomerLegalController` cover profile, password, delete and legal acceptance paths with the existing guards and response shapes.
- `SessionAuthGuard` validates the iron-session cookie and rehydrates the user from the database on every protected request. Roles, active state, email verification and account verification are therefore not trusted from client-provided or stale session fields. `VerifiedEmailGuard`, `AccountVerifiedGuard`, `RolesGuard`, `@Roles()` and `@CurrentUser()` provide reusable server-side authorization primitives.
- `AuthExceptionFilter` preserves the application error envelope, including `ACCOUNT_VERIFICATION_REQUIRED` with `redirectTo`, while mapping authentication/authorization failures to safe status responses.
- Session compatibility remains `liorandb_session`, iron-session encrypted payload, `AUTH_SECRET`, seven-day max age, `HttpOnly`, production `Secure`, `SameSite=Lax` and `/` path. `SESSION_COOKIE_DOMAIN` is optional and accepted only as `.liorandb.com`; it is applied only in production when explicitly configured. Until the real cross-subdomain deployment topology is confirmed, the safe default is a host-only cookie.
- `CsrfInterceptor` protects cookie-authenticated state-changing requests with an explicit Origin/Referer allowlist (`APP_URL`, `app.liorandb.com`, `studio.liorandb.com`) and supports a `liorandb_csrf`/`x-csrf-token` double-submit token. `GET /api/auth/me` issues the non-HttpOnly CSRF cookie without changing the session cookie format.
- Existing auth rate-limit windows and messages are retained, but storage remains process-local. A shared limiter is still required before running multiple production replicas.

Provisioning and control-plane phase completed in this change:

- `src/modules/hosting/`: allocation reservations, capacity normalization, fencing tokens, CAS allocation revisions, release/finalization and reconciliation wrappers. The existing `cx01`/`cx02`-compatible node records and allocation fields are used as-is; no collection reset or data migration was run.
- `src/modules/provisioning/`: real provisioning orchestration, cleanup/reset, suspension/resume, credential rotation and termination. The authoritative Rust client remains the only source for readiness and infrastructure state. The explicit mock provider remains unavailable in production validation and is not registered as a production default.
- `src/modules/shared-hosting/`: shared/free tenant ownership checks, one-free-tenant-per-owner enforcement, quota/usage, credential rotation, consistency and admin actions. Customer free-tier routes omit connection secrets from read responses and mark usage responses no-store.
- `src/modules/control-plane/`: injectable Rust client factory plus `/api/system/database/reconnect`; outbound headers, endpoint normalization, token precedence, bounded timeouts and safe retry rules remain in `src/integrations/liorandb-admin/*`.
- `src/modules/instances/`: customer instance creation/list/detail/termination, retry, credentials, Studio handoff and database-user operations. `src/modules/admin/` covers database, instance, hosting-node and shared-tenant admin route families with server-side role guards and audit calls.
- The target control-plane client no longer turns a failed backup request into a fabricated `COMPLETED` response. Destructive/non-idempotent operations remain non-retried unless an idempotency key is explicitly supplied by the existing client policy.

Provisioning compatibility limitations still requiring pre-cutover hardening:

- The scoped controllers compile and preserve the primary route paths, but their response/error fixtures, admin hosting CAS update behavior, per-route rate limits, no-store headers and exact exception mapping still require contract verification against the Next handlers.
- Admin hosting create/update and cleanup/purge need the remaining source-level validation and state-lock details (endpoint parsing, live handshake persistence, occupied-node checks, quarantine transitions and cleanup record reconciliation) fully aligned before destructive routes are exposed through the cutover proxy.
- Free-tier creation intentionally delegates to the existing source-compatible `provisionFreeSharedTenant` signature. Optional admin `database_name`/quota request fields are schema-validated but are not yet passed into that function; do not advertise those options as effective until a dedicated parity change is reviewed.
- Reconciliation is injectable and callable from the admin list path for compatibility, but production scheduling must move to a durable single-execution job before removing the Next implementation.

Billing, payments, support and scheduled-work phase completed in this change:

- `src/modules/invoices/` covers customer invoice listing/detail, billing estimate, Razorpay checkout order creation and payment verification. Amounts remain integer paise in all gateway/database writes; existing invoice status transitions and the ₹5 minimum remain in the copied billing service.
- `src/modules/admin/admin-billing.controller.ts` covers invoice generation, invoice listing, live usage, manual mark-paid and void operations. `InvoicesService` uses conditional invoice updates and payment lookup checks to prevent duplicate payment side effects.
- `src/modules/payments/` centralizes Razorpay order, payment lookup and constant-time checkout/webhook signature helpers. `main.ts` enables `rawBody:true`; the webhook rejects requests when the exact raw body is unavailable.
- `src/modules/webhooks/` covers `POST /api/webhooks/razorpay`, preserving account-verification and invoice payment event handling with already-paid checks, payment status transitions and audit records.
- `src/modules/coupons/` covers customer validation plus admin list/create/update/delete. Scope, expiry, redemption and integer discount behavior remain in the copied coupon service.
- `src/modules/wallet/` covers admin wallet adjustment and reuses the existing atomic paise ledger service.
- `src/modules/support/` covers customer ticket list/create/reply/close plus admin/support reply/status changes, including internal-message visibility, notifications, email delivery and role guards. `ticket_create` uses the existing process-local limiter window.
- `src/modules/notifications/` now exposes customer list/mark-read/unread-count routes while retaining the existing notification persistence helper.
- `src/modules/studio/` ports the 60-second JWE handoff claims, legacy token hash path, conditional single-use redemption, shared-tenant ownership/state checks and Studio CORS/no-store headers.
- `src/jobs/` now has a durable `RenewalLease` collection model and a `monthly-renewals` lease around the Nest cron route. The route fails closed when `CRON_SECRET`/`AUTH_SECRET` is configured and no matching Bearer header is supplied. No scheduler or cron execution was started during this change.

This wave adds 29 Nest HTTP methods for the remaining listed business-operation scope: billing/estimate (1), invoices (4), admin billing (5), coupons/admin coupons (5), Razorpay webhook (1), renewal cron (1), Studio handoff (2), wallet (1), customer tickets (4), admin support (2), and notifications (3). The original Next handlers remain present for rollback and must not run simultaneously with the Nest renewal processor after cutover.

Staging-only verification remains mandatory for gateway order creation, raw-body signature verification, webhook duplicate delivery, invoice/payment races, account-verification reconciliation, email rendering/delivery, Studio redemption replay, distributed renewal lease contention and the newly created lease collection/index.

## Scope and source-of-truth rules

The running implementation is the source of truth. `docs/API.md`, `docs/ARCHITECTURE.md`, `docs/OPERATIONS_RUNBOOK.md` and portions of `README.md` describe an older application shape and must not be used as an endpoint inventory without checking the route files.

No environment values were copied into this document. Only environment variable key names are recorded. The dashboard source remained read-only and no production data, migrations, seeds or resets were run. The target repository now contains the foundation implementation described above.

## Existing target state

| Target file | State | Migration implication |
|---|---|---|
| `src/app.module.ts` | Configured graph now includes database/common/auth/billing/notifications/policies/jobs/account-verification/customers/health plus control-plane, instances and admin modules | Remaining route families and exact contract mapping remain pending. |
| `src/app.controller.ts`, `src/app.service.ts` | Default `GET /` Hello World | Preserve or replace with health/readiness behavior during bootstrap; do not use it as a business endpoint. |
| `src/main.ts` | Structured logger, shutdown hooks, CORS, one-hop trust-proxy setting and configured listen address | Confirm ingress topology before production cookie-domain configuration. |
| `src/app.controller.spec.ts`, `test/app.e2e-spec.ts` | Starter tests | Not run. Replace/add contract tests only after migration implementation. |
| `package.json` | Nest 11 plus LioranDB driver, Argon2, iron-session, jose, Nodemailer, Razorpay and Zod-compatible runtime dependencies | Dependencies were installed with pnpm; no source UI dependencies were copied wholesale. |
| `.env.local` | Present, not read for values | Reconcile key names through deployment configuration; never copy values into source control. |
| `docs/` | Did not exist before this audit | This manifest is the first target documentation file. |

## Proposed Nest module graph and target paths

The target paths below are the migration destinations. Paths marked as completed are present in this phase; controller paths remain planned.

| Nest module | Target path(s) | Source responsibilities |
|---|---|---|
| `config` | `src/config/*` | **Completed foundation:** env parsing and fail-closed production validation. |
| `database` | `src/database/*` | **Completed foundation:** LioranDB client singleton, adapter, ObjectId compatibility, model schemas and declared indexes. Transactions remain driver-capability dependent. |
| `auth` | `src/modules/auth/*`, `src/common/guards/*`, `src/common/decorators/*`, `src/common/filters/*`, `src/common/interceptors/*` | **Completed for this phase:** session, password, signup/login/logout, OTP, reset, `/me`, guards, roles, error filter and CSRF interceptor. Distributed rate limiting remains pending. |
| `users` | `src/modules/users/*`, `src/modules/customers/*` | **Completed in scoped customer paths:** profile, password, account deletion and legal acceptance. Broader user/admin controllers remain pending. |
| `billing` | `src/modules/billing/*` | **Completed foundation:** usage calculation, estimates, invoice generation, coupon logic and wallet; controller/payment parity remains pending. |
| `payments` | `src/modules/payments/*`, `src/integrations/razorpay.ts` | Account-verification order/signature/reconciliation foundation is **completed**; invoice payment/webhook controllers remain pending. |
| `instances` | `src/modules/instances/*` | **Scoped controllers/services present:** customer instance CRUD, credentials, database users, Studio handoff, termination and retry. Contract hardening remains. |
| `admin-databases` | `src/modules/admin/*` | **Scoped controller present:** admin database inspection and Rust-backed lifecycle/user actions. Exact response/error parity remains. |
| `hosting` | `src/modules/hosting/*`, `src/modules/admin/admin-hosting.controller.ts` | **Services and scoped admin controller present:** node inventory, allocation reservations, reconciliation, cleanup and purge. Destructive parity hardening remains. |
| `shared-hosting` | `src/modules/shared-hosting/*`, `src/modules/admin/admin-shared-hosting.controller.ts` | **Services and scoped controllers present:** free/shared tenant orchestration, usage, credentials, quota and consistency checks. |
| `provisioning` | `src/modules/provisioning/*` | **Completed service migration:** real provider orchestration, readiness gating, encrypted credentials and cleanup semantics. |
| `control-plane` | `src/modules/control-plane/*`, `src/integrations/liorandb-admin/*` | **Completed integration foundation:** injectable client factory, endpoint/token resolution, bounded HTTP and Rust response/error types. |
| `support` | `src/modules/support/*` | Tickets, messages, staff status changes and notifications/email. |
| `policies` | `src/modules/policies/*` | **Completed foundation:** policy service/provider; controller and controlled seed execution remain pending. |
| `notifications` | `src/modules/notifications/*` | **Completed foundation:** notification service/provider; controller remains pending. |
| `studio` | `src/modules/studio/*` | One-time handoff redemption and connection URI construction. |
| `control-plane` | `src/integrations/liorandb-admin/*` | Rust admin HTTP client, typed payloads, URL/SSRF checks and error translation. |
| `razorpay` | `src/integrations/razorpay/*` | SDK client and HMAC helpers. |
| `email` | `src/integrations/email/*` | **Completed foundation:** Nodemailer transport and templates. |
| `crypto` | `src/common/crypto/*` | **Completed foundation:** AES-256-GCM, SHA-256 and secure token/password generation. |
| `audit` | `src/common/audit/*` | **Completed foundation:** audit event persistence wrapper. |
| `rate-limit` | `src/common/rate-limit/*` | Distributed limiter adapter; in-memory behavior is not safe as the production replacement. |
| `jobs` | `src/jobs/*` | **Completed foundation:** monthly billing provider wrapper; external scheduling and reconciliation triggers remain pending. |

Recommended Nest controller prefixes exactly preserve the current paths (`api/auth`, `api/instances`, etc.) during transition. Do not add a global `/api` prefix unless the Next clients and deployment proxy are changed together.

## Route parity matrix

Contract notation: `U` = `requireUserAPI`; `V` = verified email; `C` = account-verified customer guard; `A` = admin; `S` = admin or support; `H` = body/header/query contract; `R` = principal success response. All JSON responses use the default JSON content type unless a route-specific header is listed below. All guarded routes can additionally return the guard/error-mapper responses in the error section. Statuses listed in the tables are explicit statuses found in each route.

### Authentication and account verification

| Method | Path | Guard | Request contract | Success response | Explicit statuses | Target controller |
|---|---|---|---|---|---|---|
| GET | `/api/auth/me` | session optional | no body; issues CSRF cookie | `{authenticated:false}` or minimal `{authenticated:true,user:{userId,email,role,emailVerified,accountVerified}}`; no password/secrets | 200 | `AuthController.me` |
| POST | `/api/auth/signup` | public; rate limit by forwarded IP | JSON `{email,password,confirmPassword}`; `SignupSchema` | `{success:true,userId}`; saves `liorandb_session` with unverified customer session | 200, 400, 429 | `AuthController.signup` |
| POST | `/api/auth/login` | public; rate limit by forwarded IP | JSON `{email,password}`; `LoginSchema`; reads `user-agent` | `{success:true,user:{email,role,emailVerified}}`; saves session | 200, 400, 429; service errors include 401/403 | `AuthController.login` |
| POST | `/api/auth/logout` | session optional | no body | `{success:true}`; destroys session | 200 | `AuthController.logout` |
| POST | `/api/auth/verify-email` | U; rate limit by user id | JSON `{otp}`; exactly six digits | `{success:true,message}`; marks user/session verified | 200, 400, 429 | `AuthController.verifyEmail` |
| POST | `/api/auth/resend-otp` | U; rate limit by user id | no body; reads forwarded IP | `{success:true,message}` or `{error,cooldownSeconds}` | 200, 400, 404, 429 | `AuthController.resendOtp` |
| POST | `/api/auth/forgot-password` | public; rate limit by forwarded IP | JSON `{email}`; `ForgotPasswordSchema` | `{success:true}` even when limited or email is absent, to prevent enumeration | 200, 400 | `AuthController.forgotPassword` |
| POST | `/api/auth/reset-password` | public; rate limit by forwarded IP | JSON `{token,password,confirmPassword}`; `ResetPasswordSchema`; reads `user-agent` | `{success:true,message}` | 200, 400, 429 | `AuthController.resetPassword` |
| POST | `/api/account-verification/create-order` | V; rate limit by user id | no body | `{orderId,amountPaise:3000,currency:'INR',keyId,user:{name,email,phone}}`; reuses a pending order | 200, 404, 429 | `AccountVerificationController.createOrder` |
| POST | `/api/account-verification/confirm` | V | JSON `{razorpayOrderId,razorpayPaymentId,razorpaySignature}` | `{success:true,verified:true,message}`; updates user/payment/session/audit/notification | 200, 400, 404, 502 | `AccountVerificationController.confirm` |
| GET | `/api/account-verification/status` | V | no body | `{verified,status,message}`; may reconcile Razorpay order payments and refresh session | 200, 404 | `AccountVerificationController.status` |

### Billing, coupons, invoices and webhooks

| Method | Path | Guard | Request contract | Success response | Explicit statuses | Target controller |
|---|---|---|---|---|---|---|
| GET | `/api/billing/estimate` | C | no body | `{estimate}` from current IST usage and unbilled invoice boundary | 200 | `InvoicesController.estimate` |
| POST | `/api/coupons/validate` | U | JSON `{code,planId?,instanceId?}`; route passes customer id | `{valid,...coupon result}` or error object | 200, 400 | `CouponsController.validate` |
| GET | `/api/invoices` | C | no body | `{invoices}` for current customer | 200 | `InvoicesController.list` |
| GET | `/api/invoices/:id` | C | path `id` | `{invoice}` after customer ownership check | 200, 404 | `InvoicesController.get` |
| POST | `/api/invoices/:id/checkout` | C | path `id`; no body | Paid-zero path returns `{success:true,message}`; otherwise Razorpay order payload with invoice identifiers | 200, 400, 403, 404 | `InvoicesController.checkout` |
| POST | `/api/invoices/:id/verify` | C | JSON `{razorpay_order_id,razorpay_payment_id,razorpay_signature}` | `{success:true,message}`; marks invoice/payment and sends receipt | 200, 400, 403, 404 | `InvoicesController.verify` |
| POST | `/api/webhooks/razorpay` | signed webhook; no session | raw JSON text; required `x-razorpay-signature`; handles `payment.captured`, `order.paid`, `payment.failed` | `{status:'ok',received:true}` | 200, 400, 500 | `RazorpayWebhookController` |
| POST | `/api/cron/renewals` | bearer check; distributed renewal lease | no body; reads `authorization` | `{success:true,timestamp,result}` | 200, 401, 409, 500 | `RenewalsController.run` |
| POST | `/api/admin/billing/generate` | A | optional JSON `BillingCycleOptions`: `periodType`, `customerId`, `startDate`, `endDate`, `forceGenerate` | monthly billing result or customer no-invoice message | 200, 400, 500 | `AdminBillingController.generate` |
| GET | `/api/admin/billing/invoices` | A | query `status?`, `customerId?`, `search?` | `{success:true,invoices}` | 200 | `AdminBillingController.list` |
| GET | `/api/admin/billing/usage` | A | no body | `{success:true,usage}` from all-customer live usage | 200 | `AdminBillingController.usage` |
| POST | `/api/admin/billing/invoices/:id/mark-paid` | A | optional JSON `{reference?}` | `{success:true,message}`; creates payment/audit/notification | 200, 400, 404 | `AdminBillingController.markPaid` |
| POST | `/api/admin/billing/invoices/:id/void` | A | optional JSON `{reason?}` | `{success:true,message}` | 200, 400, 404 | `AdminBillingController.void` |
| GET | `/api/admin/coupons` | A | no body | `{success:true,coupons}` | 200 | `AdminCouponsController.list` |
| POST | `/api/admin/coupons` | A | JSON destructured coupon fields: `code`, `discountPercentage`, `description?`, `scope?`, `planIds?`, `customerId?`, `instanceId?`, `expiresAt?`, `maxRedemptions?` | `{success:true,coupon}` | 200, 400 | `AdminCouponsController.create` |
| PATCH | `/api/admin/coupons/:id` | A | partial JSON `{enabled?,maxRedemptions?,expiresAt?}` | `{success:true,coupon}` | 200, 404 | `AdminCouponsController.update` |
| DELETE | `/api/admin/coupons/:id` | A | path `id` | `{success:true,message}` | 200, 404 | `AdminCouponsController.remove` |
| POST | `/api/admin/wallet/adjust` | A | JSON `{targetUserId,amountRupees?,amountPaise?,isCredit,reason}`; reason min 3 chars | `{success:true,wallet,transaction}` | 200, 400, 500 | `WalletController.adjust` |

### Customer account, legal, notifications and support

| Method | Path | Guard | Request contract | Success response | Explicit statuses | Target controller |
|---|---|---|---|---|---|---|
| PATCH | `/api/customer/account/profile` | U | JSON partial `{fullName?,company?,phone?,country?}` | `{success:true}` | 200, 400 | `CustomerAccountController.profile` |
| POST | `/api/customer/account/password` | U | `{currentPassword,newPassword,confirmNewPassword}`; `ChangePasswordSchema` | `{success:true,message}`; email/audit side effects | 200, 400, 404 | `CustomerAccountController.password` |
| DELETE | `/api/customer/account/delete` | verified email; no account-fee guard | no body | `{success:true,message}`; cascades records then destroys cookie | 200, 400 | `CustomerAccountController.delete` |
| POST | `/api/customer/legal` | U | JSON `{policyIds:string[]}`; all must be active | `{success:true}`; immutable acceptances, audits, notification, email | 200, 400, 404 | `CustomerLegalController.accept` |
| GET | `/api/customer/notifications` | U | no body | `{notifications}` max 30 newest | 200 | `NotificationsController.list` |
| POST | `/api/customer/notifications` | U | no body | `{success:true}`; marks all read | 200 | `NotificationsController.markAllRead` |
| GET | `/api/customer/notifications/unread-count` | U | no body | `{count}` | 200 | `NotificationsController.unread` |
| GET | `/api/customer/free-tier` | C | no body | shared-hosting status, quota, safe owned databases and usage; connection URI removed | 200, 409 | `FreeTierController.get` |
| POST | `/api/customer/free-tier` | C | tenant input; route forces `external_owner_id` to session user and `plan:'free'`; optional `database_name`, `storage_quota_bytes` | `{success:true,database,credentials}` | 200, 400, 409 | `FreeTierController.create` |
| GET | `/api/customer/free-tier/:tenantId/usage` | C | path `tenantId` is dashboard allocation id | `{usage,fetchedAt}`; `Cache-Control`/`Pragma` no-store | 200, 404, 409, 503 | `FreeTierController.usage` |
| POST | `/api/customer/free-tier/:tenantId/credentials` | C | path `tenantId`; no body | `{success:true,credentials}` with rotated secret | 200, 404, 409 | `FreeTierController.rotateCredentials` |
| GET | `/api/customer/tickets` | C | no body | `{tickets}` current user newest first | 200 | `CustomerTicketsController.list` |
| POST | `/api/customer/tickets` | C; rate limit by user | `SupportTicketSchema`: category, subject, description, priority?, url?, environment? | `{success:true,ticketId,ticketNumber}`; creates initial message and notification | 200, 400, 429 | `CustomerTicketsController.create` |
| POST | `/api/customer/tickets/:id/messages` | C | JSON `{body}` 1–5000 chars | `{success:true,message}` | 200, 400, 403, 404 | `CustomerTicketsController.message` |
| POST | `/api/customer/tickets/:id/close` | C | path `id`; no body | `{success:true}` | 200, 403, 404 | `CustomerTicketsController.close` |

### Customer instances and database users

| Method | Path | Guard | Request contract | Success response | Explicit statuses | Target controller |
|---|---|---|---|---|---|---|
| GET | `/api/instances` | C | no body | `{instances}` enriched with plan, usage, billing and safe fields; excludes TERMINATED | 200 | `InstancesController.list` |
| POST | `/api/instances` | C | `CreateInstanceSchema`: `{name?,planId:'free'|'shared'|'dedicated',backupEnabled?,couponCode?}`; optional `idempotency-key` | `{success:true,instance}`; returns one-time password on successful provision | 200, 202, 400, 409, 502 | `InstancesController.create` |
| GET | `/api/instances/:id` | C | path `id` | `{instance}`; database user passwords excluded | 200, 404 | `InstancesController.get` |
| DELETE | `/api/instances/:id` | C | JSON `{confirmName,reason?}` | `{success:true,message}`; provider termination, billing close, audit/notification | 200, 400, 404, 500 | `InstancesController.terminateCustomer` |
| POST | `/api/instances/:id/credentials` | C | path `id`; no body | `{success:true,connectionUri,host,port,grpcUrl,grpcPort,databaseName,username,serverVersion}`; plaintext secret; no-store headers | 200, 403, 404 | `InstancesController.credentials` |
| POST | `/api/instances/:id/retry-provisioning` | C | path `id`; no body | `{success:true,instanceId,status,host,port}` | 200, 403, 404 | `InstancesController.retry` |
| POST | `/api/instances/:id/studio-handoff` | C | path `id`; no body | `{url}` to Studio with one-time/connection handoff; security headers and no-store | 200, 404, 409 | `InstancesController.studioHandoff` |
| GET | `/api/instances/:id/users` | C | path `id` | `{success:true,users,maxUsers,currentCount}`; free tier exposes at most primary user | 200, 403, 404 | `InstanceUsersController.list` |
| POST | `/api/instances/:id/users` | C | JSON `{username,role?}`; username 3–32 `[A-Za-z0-9_-]`; max 5 users | `{success:true,username,generatedPassword,password,message}` | 200, 400, 403, 404, 409 | `InstanceUsersController.create` |
| DELETE | `/api/instances/:id/users/:username` | C | path `id`, `username` | `{success:true,message}` | 200, 400, 403, 404 | `InstanceUsersController.remove` |
| POST | `/api/instances/:id/users/:username` | C | path `id`, `username`; no body | `{success:true,username,generatedPassword,password,message}`; shared/master paths rotate tenant/root credentials | 200, 400, 403, 404, 409, 502 | `InstanceUsersController.resetPassword` |

### Admin customer, database, hosting and shared-hosting operations

| Method | Path | Guard | Request/query contract | Success response | Explicit statuses | Target controller |
|---|---|---|---|---|---|---|
| GET | `/api/admin/customers` | A | query `search?` | `{success:true,customers}` | 200 | `AdminCustomersController.list` |
| GET | `/api/admin/customers/:id` | A | path `id` | customer, instances, invoices/tickets and estimate payload | 200, 404 | `AdminCustomersController.get` |
| GET | `/api/admin/databases` | A; rate limit by admin | query `q?`, `status?`, `plan?`, `customerId?` | database list/enrichment | 200, 429, 500 | `AdminDatabasesController.list` |
| GET | `/api/admin/databases/:id` | A; rate limit | path `id` | instance, customer, server status, usage and audit details | 200, 404, 429, 500 | `AdminDatabasesController.get` |
| GET | `/api/admin/databases/:id/users` | A; rate limit | path `id` | `{success:true,users}` from control plane | 200, 404, 429, 500 | `AdminDatabasesController.users` |
| POST | `/api/admin/databases/:id/users` | A; rate limit | JSON `{username,role?}` | created user/credential payload | 200, 400, 404, 429, 500 | `AdminDatabasesController.createUser` |
| PATCH | `/api/admin/databases/:id/users/:username` | A; rate limit | JSON `{status:'ACTIVE'|'DISABLED'}` | updated user | 200, 400, 404, 429, 500 | `AdminDatabasesController.patchUser` |
| DELETE | `/api/admin/databases/:id/users/:username` | A; rate limit | path params | deletion result | 200, 404, 429, 500 | `AdminDatabasesController.deleteUser` |
| POST | `/api/admin/databases/:id/users/:username/reset-password` | A; rate limit | path params | new generated credential or shared tenant credential | 200, 404, 409, 429, 500, 502 | `AdminDatabasesController.resetPassword` |
| POST | `/api/admin/databases/:id/backup` | A; rate limit | path `id`; no body | backup result | 200, 404, 429, 500 | `AdminDatabasesController.backup` |
| POST | `/api/admin/databases/:id/reset` | A; rate limit | JSON `{confirmation?,idempotencyKey?}` or `x-idempotency-key` | reset result; shared path explicitly resets only tenant | 200, 400, 404, 409, 429, 500 | `AdminDatabasesController.reset` |
| POST | `/api/admin/databases/:id/restart` | A | path `id`; no body | restart result | 200, 404, 409, 500, 501 | `AdminDatabasesController.restart` |
| POST | `/api/admin/databases/:id/resume` | A | path `id`; no body | resume result/status | 200, 404, 500 | `AdminDatabasesController.resume` |
| POST | `/api/admin/databases/:id/suspend` | A | optional JSON `{reason?}` | suspend result/status | 200, 404, 500 | `AdminDatabasesController.suspend` |
| POST | `/api/admin/databases/:id/rotate-root` | A; rate limit | path `id`; no body | rotated root credential or shared tenant result | 200, 404, 409, 429, 500 | `AdminDatabasesController.rotateRoot` |
| POST | `/api/admin/databases/:id/terminate` | A | optional JSON `{reason?,confirmation?}` | termination/cleanup result | 200, 400, 404, 500 | `AdminDatabasesController.terminate` |
| GET | `/api/admin/instances` | A | query `status?`, `planId?`, `search?` | `{success:true,instances}` | 200 | `AdminInstancesController.list` |
| POST | `/api/admin/instances/:id/suspend` | A | optional JSON `{reason?}` | `{success:true,message}` | 200, 400, 404, 409 | `AdminInstancesController.suspend` |
| POST | `/api/admin/instances/:id/resume` | A | path `id`; no body | `{success:true,message}` | 200, 400, 404, 409 | `AdminInstancesController.resume` |
| POST | `/api/admin/instances/:id/reset` | A | path `id`; no body | reset/credential result; shared tenant-safe path | 200, 400, 404, 409 | `AdminInstancesController.reset` |
| POST | `/api/admin/instances/:id/terminate` | A | optional JSON `{reason?}` | `{success:true,message}` | 200, 404, 500 | `AdminInstancesController.terminate` |
| GET | `/api/admin/hosting` | A | no body | `{success:true,nodes}` enriched with allocation state | 200 | `AdminHostingController.list` |
| POST | `/api/admin/hosting` | A | JSON node fields: name, region, dbUrl, port, protocol, httpPort, grpcUrl, grpcPort, controlPlaneEndpoint/token, allocationMode, maxCapacity, defaultRootUsername, status, notes, isDefault | created node payload | 200, 400, 409 | `AdminHostingController.create` |
| GET | `/api/admin/hosting/:id` | A | path `id` | `{success:true,node}` | 200, 404 | `AdminHostingController.get` |
| PUT | `/api/admin/hosting/:id` | A | partial node configuration; token encrypted if supplied | `{success:true,node}` | 200, 400, 404, 409 | `AdminHostingController.update` |
| DELETE | `/api/admin/hosting/:id` | A | path `id` | `{success:true,message}` | 200, 400, 404, 409 | `AdminHostingController.remove` |
| POST | `/api/admin/hosting/test` | A | JSON `{endpoint?,host?,port?,protocol?,token?}` | control-plane test/status result | 200, 400 | `AdminHostingController.testEndpoint` |
| POST | `/api/admin/hosting/:id/test` | A | path `id`; no body | node test result/status | 200, 404 | `AdminHostingController.testNode` |
| POST | `/api/admin/hosting/:id/cleanup` | A | path `id`; no body | cleanup state result | 200, 400, 404, 409, 422 | `AdminHostingController.cleanup` |
| POST | `/api/admin/hosting/:id/purge` | A | path `id`; no body | destructive purge/reset result | 200, 400, 404, 409, 422, 500 | `AdminHostingController.purge` |
| GET | `/api/admin/shared-hosting` | A | no body | snapshot plus tenant list | 200 | `AdminSharedHostingController.list` |
| POST | `/api/admin/shared-hosting` | A | `CreateTenantInputSchema`; optional `Idempotency-Key` | 201 `{success:true,tenant,credentials}` | 201, 400, 404, 409 | `AdminSharedHostingController.create` |
| GET | `/api/admin/shared-hosting/consistency` | A | no body | consistency report; `Cache-Control: no-store, no-cache, must-revalidate` | 200 | `AdminSharedHostingController.consistency` |
| GET | `/api/admin/shared-hosting/:tenantId` | A | path `tenantId` | `{tenant}` | 200 | `AdminSharedHostingController.get` |
| PATCH | `/api/admin/shared-hosting/:tenantId` | A | JSON `{storage_quota_bytes}` positive integer | `{tenant}` | 200, 400 | `AdminSharedHostingController.quota` |
| DELETE | `/api/admin/shared-hosting/:tenantId` | A | path `tenantId` | `{result}` | 200, 400 | `AdminSharedHostingController.delete` |
| POST | `/api/admin/shared-hosting/:tenantId/:action` | A | action one of control-plane tenant actions; no body | `{result}` | 200, 400 | `AdminSharedHostingController.action` |
| POST | `/api/admin/support/:id/messages` | S | JSON `{body,isInternal}`; body 1–5000 chars | `{success:true,message}`; public replies notify/email, internal replies do not expose to customers | 200, 400, 404 | `SupportController.staffMessage` |
| POST | `/api/admin/support/:id/status` | S | JSON `{status}` ticket status enum | `{success:true,status}` | 200, 400 | `SupportController.status` |

### Studio handoff and database recovery

| Method | Path | Guard | Request/header contract | Success response | Explicit statuses/headers | Target controller |
|---|---|---|---|---|---|---|
| OPTIONS | `/api/studio/handoff` | origin check | `Origin` must be absent or `https://studio.liorandb.com` | empty 204 | 403 or 204; CORS allow-origin/methods/headers, `Vary: Origin`, `Cache-Control: no-store`, `Referrer-Policy: no-referrer` | `StudioController.options` |
| POST | `/api/studio/handoff` | token redemption, no session | JSON `{handoff?:string,token?:string}`; accepts encrypted JWE-style handoff or 64-hex legacy token; optional Studio `Origin` | `{connectionUri,databaseName,instanceId}` | 200, 401, 403, 409; same CORS/security headers, no-store | `StudioController.handoff` |
| POST | `/api/system/database/reconnect` | origin must match request origin | no body; `x-forwarded-for` rate limited at 10/min | `{success:true}` or generic unavailable response | 200, 403, 429, 503; `dynamic='force-dynamic'` | `SystemController.reconnect` |

### Route-level common error mapping

`createApiError` is part of the public contract and must become a Nest exception filter. It maps account-verification-required to `{error:'ACCOUNT_VERIFICATION_REQUIRED',message,redirectTo:'/verify-account'}`/403; LioranDB admin errors to `{error,code,requestId}`; application errors to `{error,code}`; duplicate/conflict to 409; database auth to 401; permission to 403; network/unavailable to 503; timeout to 504; validation to 400; and unknown failures to 500. Production hides unknown error messages, while development returns the error message. Preserve these shapes before introducing a new error envelope.

## Authentication, cookies, headers and Next-specific behavior

- Session implementation: `iron-session` over `next/headers` cookies, cookie name `liorandb_session`, `httpOnly: true`, `secure: NODE_ENV === 'production'`, `sameSite: 'lax'`, `maxAge: 604800`, `path: '/'`. The encrypted session fields are `userId`, `email`, `role`, `emailVerified`, optional `accountVerified`.
- Session is saved by login and signup, refreshed after OTP/account-payment reconciliation, and destroyed on logout/account deletion. Nest must issue the same cookie name and compatible iron-session format for a no-forced-logout cutover, or support a dual-cookie migration window.
- API guards are cookie-based and do not use bearer tokens for user sessions. There is no CSRF token implementation; same-site cookie behavior is the current protection assumption.
- Client IP comes from the first comma-delimited `x-forwarded-for` value (or `unknown`) in rate-limit/audit flows. Preserve trusted-proxy configuration before relying on this header.
- `user-agent` is persisted in selected audit/email-verification flows. `idempotency-key` is used by customer/shared provisioning; `x-idempotency-key` or body `idempotencyKey` is used by admin reset.
- Razorpay webhook requires `x-razorpay-signature`; cron reads `authorization`; Studio and reconnect validate `origin`.
- `next.config.ts` applies to every path: `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, strict-origin referrer policy, restrictive permissions policy and a Razorpay-aware CSP. Recreate these at the edge/reverse proxy or Nest middleware, not only inside controllers.
- Next-specific constructs found: `NextRequest`/`NextResponse`, `next/headers` cookies, `next/navigation` redirects, route-handler dynamic params typed as `Promise`, `dynamic='force-dynamic'`, `Response.json`, `new NextResponse`, `use server` in `src/lib/services/auth.service.ts`, and App Router layouts/RSCs. No server actions were found beyond the module-level directive; no `revalidatePath`, `revalidateTag`, `unstable_cache` or explicit fetch-cache directives were found.

## Data model and persistence manifest

The models below are registered in `src/lib/db/index.ts` and initialized with declared collections/indexes. Target them as repositories/entities or schema wrappers without changing collection names, field names, enum values or index semantics.

| Source model | Main fields/behavior | Proposed target |
|---|---|---|
| `src/lib/db/models/User.ts` | email/password hash, role (`customer|admin|support`), email verification, profile, account verification/payment state, onboarding stage, active flag | `src/modules/users/user.model.ts` + `users.repository.ts` |
| `EmailVerification.ts` | one per user, hashed OTP, expiry TTL, attempts, last sent | `src/modules/auth/email-verification.model.ts` |
| `PasswordReset.ts` | hashed single-use token, expiry TTL, used timestamp | `src/modules/auth/password-reset.model.ts` |
| `StudioHandoff.ts` | unique token hash, customer/instance, expiry TTL, one-time `usedAt` redemption | `src/modules/studio/studio-handoff.model.ts` |
| `PolicyDocument.ts` | slug/version/content hash/content/active; unique slug+version | `src/modules/policies/policy-document.model.ts` |
| `PolicyAcceptance.ts` | immutable user-policy version acceptance plus IP/user-agent | `src/modules/policies/policy-acceptance.model.ts` |
| `ManagedDatabase.ts` | customer/owner, names, credentials/URI ciphertext, status, billing, users, quotas, shared tenant, hosting allocation | `src/modules/instances/managed-database.model.ts` |
| `Subscription.ts` | legacy/current subscription fields and billing state | `src/modules/billing/subscription.model.ts` |
| `Payment.ts` | Razorpay/manual payment identity, paise amounts, status, invoice/instance links | `src/modules/payments/payment.model.ts` |
| `Invoice.ts` | immutable-ish line-item billing snapshot, period, totals, status, payment references | `src/modules/billing/invoice.model.ts` |
| `Coupon.ts` | code, percentage, scope, applicability, expiry/redemption counters | `src/modules/billing/coupon.model.ts` |
| `BillingInterval.ts` | instance/customer interval, hourly/backup rates and coupon snapshot | `src/modules/billing/billing-interval.model.ts` |
| `SupportTicket.ts` | ticket number, customer, category/priority/status, assignment, timestamps | `src/modules/support/support-ticket.model.ts` |
| `TicketMessage.ts` | ticket author/role/body/internal flag, indexed by ticket/time | `src/modules/support/ticket-message.model.ts` |
| `AuditLog.ts` | actor/action/entity/metadata/IP/user-agent; indexed for actor/entity/time | `src/common/audit/audit-log.model.ts` |
| `Notification.ts` | user/type/title/body/read/link, unread index | `src/modules/notifications/notification.model.ts` |
| `Wallet.ts` | one wallet/user, integer paise balance and lifetime counters | `src/modules/billing/wallet.model.ts` |
| `WalletTransaction.ts` | immutable ledger, positive paise amount, before/after balance, idempotency key | `src/modules/billing/wallet-transaction.model.ts` |
| `HostingNode.ts` | node endpoints, status/health/clean state, capacity/reservations, encrypted tokens, assignment | `src/modules/hosting/hosting-node.model.ts` |
| `FreeInstanceNameReservation.ts` | unique free-tier name/request key reservation | `src/modules/shared-hosting/free-name-reservation.model.ts` |

Persistence details to preserve: TTL indexes on OTP/password reset/studio handoff, unique indexes for user email/coupon code/invoice number/tenant reservation/wallet/idempotency, declared compound indexes, ObjectId semantics, `lean()` output shape, embedded `databaseUsers` and allocation reservation arrays, and `populate()` projections. The custom `src/lib/db/adapter.ts` implements query/update/projection/sort/limit/populate/aggregate-like behavior and memory mode; it is a compatibility layer, not a disposable helper.

## Backend library file-by-file migration map

### Database, auth, billing and cross-cutting files

| Source path(s) | Proposed target path | Disposition/dependencies |
|---|---|---|
| `src/lib/db/connection.ts`, `src/lib/db/adapter.ts`, `src/lib/db/index.ts`, `src/lib/db/object-id.ts` | `src/database/connection.ts`, `src/database/adapter.ts`, `src/database/index.ts`, `src/database/object-id.ts` | Port first. Keep LioranDB driver singleton/retry/URI normalization and collection/index initialization. |
| `src/lib/auth/session.ts`, `guards.ts`, `password.ts` | `src/modules/auth/session.ts`, `guards.ts`, `password.ts` | Preserve cookie/session shape, redirects only at Next UI boundary, and Argon2 parameters. |
| `src/lib/validation/schemas.ts` | `src/common/validation/schemas.ts` | Reuse Zod schemas initially; DTOs must preserve messages and optional/default behavior. |
| `src/lib/errors/index.ts` | `src/common/errors/*` | Implement exception filter preserving exact JSON shapes/statuses. |
| `src/lib/rate-limit/index.ts` | `src/common/rate-limit/*` | Replace process-local map with shared storage before production cutover; keep current limits. |
| `src/lib/crypto/index.ts` | `src/common/crypto/index.ts` | Port AES-256-GCM format `iv:tag:ciphertext`, SHA-256 and token/password generation exactly. |
| `src/lib/audit/index.ts` | `src/common/audit/index.ts` | Repository plus event helper; do not drop audit side effects. |
| `src/lib/notifications/index.ts` | `src/modules/notifications/notifications.service.ts` | Preserve notification type/link/body and unread index. |
| `src/lib/plans.ts` | `src/modules/billing/plans.ts` | Behavior-critical constants: free/shared/dedicated/high-capacity, rates and ₹200/month backup add-on. |
| `src/lib/billing/index.ts` | `src/modules/billing/usage.service.ts`, `invoice.service.ts` | Port IST periods, paise arithmetic, unbilled boundary and ₹5 minimum. |
| `src/lib/billing/coupons.ts` | `src/modules/billing/coupons.service.ts` | Preserve scope/discount/redemption behavior and race handling. |
| `src/lib/billing/renewal.ts` | `src/jobs/monthly-billing.job.ts` | Port sequential customer loop and overdue transition; add an explicit scheduler/lock only after parity. |
| `src/lib/wallet/index.ts` | `src/modules/billing/wallet.service.ts` | Preserve session/idempotency/atomic balance ledger behavior. |
| `src/lib/policies/index.ts` | `src/modules/policies/policies.service.ts` | Keep default policy seeds and acceptance version semantics. |

### Providers, hosting and LioranDB control plane

| Source path(s) | Proposed target path | Disposition/dependencies |
|---|---|---|
| `src/lib/providers/provisioning.ts` | `src/modules/provisioning/provisioning.service.ts` | **Copied and wrapped:** real/mock provider interface, allocation, reset, credential encryption, billing timestamps and cleanup. Mock success is not selected in production. |
| `src/lib/providers/reconciliation.ts` | `src/modules/hosting/reconciliation.service.ts` | **Copied and wrapped:** stale-node/instance reconciliation; scheduler/durable single execution remains pending. |
| `src/lib/providers/telemetry.ts` | Not migrated as a production provider | Source implementation is mock-data oriented. It is intentionally not used to report production infrastructure success; a real Rust telemetry contract must be defined before migration. |
| `src/lib/hosting/allocation.ts` | `src/modules/hosting/allocation.service.ts` | Preserve reservation lease, fencing token, capacity, reconciliation and release semantics. |
| `src/lib/services/shared-hosting.service.ts` | `src/modules/shared-hosting/shared-hosting.service.ts` | Port owner/tenant mapping, provisioning, credentials, usage, quota and consistency logic. |
| `src/lib/liorandb-admin/client.ts` | `src/integrations/liorandb-admin/client.ts` | **Copied and reused:** all HTTP paths, bearer/gateway headers, request IDs/idempotency keys, timeouts/retries, typed response parsing and fail-closed cleanup. Backup fallback fabrication was removed. |
| `src/lib/liorandb-admin/errors.ts` | `src/integrations/liorandb-admin/errors.ts` | Preserve error class codes, safe messages, request IDs and status mapping. |
| `src/lib/liorandb-admin/types.ts`, `tenant-types.ts` | `src/integrations/liorandb-admin/types.ts`, `tenant-types.ts` | Port Rust response contracts and Zod parsing; do not trust unvalidated control-plane payloads. |
| `src/lib/liorandb-admin/shared-hosting.ts` | `src/integrations/liorandb-admin/shared-hosting.ts` | Preserve namespace mapping and safe tenant status/usage parsing. |
| `src/lib/liorandb-admin/tenant-client.ts` | `src/integrations/liorandb-admin/tenant-client.ts` | Preserve per-node client construction and encrypted token resolution. |
| `src/lib/liorandb-admin/uri.ts` | `src/integrations/liorandb-admin/uri.ts` | Preserve liorandb URI parsing/building and Studio URI behavior. |
| `src/lib/liorandb-admin/url.ts` | `src/integrations/liorandb-admin/url.ts` | Preserve SSRF/private-network/HTTPS validation and endpoint/token precedence. |
| `src/lib/database-connection.ts` | `src/integrations/liorandb-admin/database-connection.ts` | Port customer connection display/masking and Studio availability helpers. |

### Payments, mail, services and miscellaneous

| Source path(s) | Proposed target path | Disposition/dependencies |
|---|---|---|
| `src/lib/razorpay.ts`, `src/lib/razorpay-client.ts` | `src/integrations/razorpay/*` | Port SDK singleton, order fetch/create, payment/webhook HMAC timing-safe verification and client SDK loader boundary. |
| `src/lib/email/transporter.ts`, `src/lib/email/templates.ts`, `src/lib/email/index.ts` | `src/integrations/email/*` | Port SMTP pool/fallback behavior and all templates; no secrets in logs. |
| `src/lib/services/auth.service.ts` | `src/modules/auth/auth.service.ts` | Port signup/login/OTP/reset flow; remove Next `use server` directive after moving into Nest injectable service. |
| `src/lib/migration-prompts.ts` | `src/common/migration-prompts.ts` or retain in dashboard | Not runtime backend behavior; migrate only if a current product feature imports it. |
| `src/lib/social-image.tsx` | Keep in dashboard | UI/metadata image generation, not Nest backend. |
| `src/lib/server/studio-handoff.ts` | `src/modules/studio/studio-handoff.crypto.ts` | Port encrypted handoff claims, expiry and JTI hash semantics. |
| `src/lib/db/models/*.ts` | `src/database/models/*.ts` or module-local model files | All 20 models listed above; preserve field/index contracts. |

## Next UI/server dependency manifest

These files should remain in the Next dashboard. Their backend imports must be replaced with HTTP calls to the Nest API only after equivalent endpoints exist. `N/A (retain)` is intentional: moving these files would move UI, which is outside this extraction.

| Source file(s) | Current backend dependency | Cutover action |
|---|---|---|
| `src/app/(admin)/layout.tsx`, `src/app/(support)/layout.tsx`, `src/app/(customer)/layout.tsx`, `src/app/(auth)/verify-account/page.tsx` | auth guards/session; customer layout also reads `User` | Keep route guards in Next during transition; replace direct user lookup with a backend `/me`/account contract only if desired after cookie parity. |
| `src/app/(admin)/admin/page.tsx` | parallel counts from User/ManagedDatabase/Invoice/SupportTicket/Coupon plus AuditLog | Move aggregation to admin dashboard API; avoid six independent reads on every render. |
| `src/app/(admin)/admin/customers/page.tsx`, `[id]/page.tsx` | user/instance/invoice/ticket/payment queries, mostly Promise.all | Replace with admin customer endpoints already present; preserve limits and projections. |
| `src/app/(admin)/admin/databases/page.tsx`, `[id]/page.tsx` | ManagedDatabase populate; direct LioranDB server status; audit logs; usage | Use `/api/admin/databases*`; preserve live status timeout/error behavior. |
| `src/app/(admin)/admin/billing/page.tsx` | invoices, customers and `getAllCustomersLiveUsage` | Use billing endpoints; `getAllCustomersLiveUsage` currently performs a customer loop with per-customer instance and invoice queries. |
| `src/app/(admin)/admin/coupons/page.tsx`, `policies/page.tsx`, `audit/page.tsx` | direct Coupon/PolicyDocument/PolicyAcceptance/AuditLog reads | Replace with controller calls or retain as a temporary Next BFF. |
| `src/app/(admin)/admin/hosting/page.tsx` | calls `reconcileHostingNodes()` during render, then per-node snapshots and instance lookups | Remove render-time mutation; use explicit job/admin action and one batched response. |
| `src/app/(admin)/admin/shared-hosting/page.tsx`, `[tenantId]/page.tsx` | control-plane status/tenant/usage plus owner lookup | Replace with shared-hosting endpoints; retain safe omission of connection credentials. |
| `src/app/(admin)/admin/support/page.tsx`, `[id]/page.tsx` | SupportTicket/TicketMessage populated reads | Use support endpoints; preserve internal-message visibility. |
| `src/app/(customer)/account/page.tsx` | User, Notification, PolicyAcceptance, Payment, Invoice, ManagedDatabase and usage estimate; Promise.all | Use a customer account summary endpoint to avoid duplicated layout/estimate reads. |
| `src/app/(customer)/billing/page.tsx`, `usage/page.tsx` | Invoice/User plus usage estimation | Use `/api/invoices` and `/api/billing/estimate`; avoid repeated estimate computation. |
| `src/app/(customer)/support/page.tsx`, `support/[id]/page.tsx` | SupportTicket/TicketMessage reads | Use customer ticket endpoints; retain ownership redirect behavior in UI. |
| `src/app/(customer)/onboarding/legal/page.tsx` | User, default policy ensure, PolicyDocument/Acceptance reads | Use policy API; default seeding should be a job/bootstrap concern, not page render. |
| `src/app/(customer)/database/create/page.tsx` | active ManagedDatabase count | Use a lightweight account limit endpoint or accept the create endpoint as authoritative. |
| `src/app/(support)/support-console/page.tsx`, `tickets/[id]/page.tsx` | populated SupportTicket/TicketMessage reads | Use support controller endpoints and preserve role scope. |
| `src/components/dashboard/widgets/*.tsx`, `src/components/customer/InstanceDetailsContent.tsx`, `src/components/layout/CustomerShell.tsx`, `CustomerSidebar.tsx` | server-side widget queries, billing estimate and notification count | Audit each imported async widget before cutover; several dashboard cards can independently duplicate instance/billing reads. |

### All relevant UI files and disposition

The following files are UI-only or API clients and remain in the dashboard; their fetch URLs are part of parity testing.

`src/components/account/AccountSettingsForm.tsx`, `DeleteAccountSection.tsx`, `NotificationList.tsx`, `PasswordChangeForm.tsx`; `src/components/admin/AdminInstanceActions.tsx`, `AdminInvoiceActions.tsx`, `AdminInvoiceGenerator.tsx`, `CouponRowActions.tsx`, `CreateCouponModal.tsx`, `DatabaseActions.tsx`, `ProvisionModal.tsx`; `src/components/admin/shared-hosting/SharedHostingOverview.tsx`, `SharedHostingTenantTable.tsx`, `SharedTenantActions.tsx`, `SharedTenantProvisionForm.tsx`, `SharedTenantQuotaEditor.tsx`; `src/components/billing/InvoicesList.tsx`; `src/components/customer/InstanceDetailsContent.tsx`, `SharedCredentialRotationButton.tsx`, `SharedStorageWidget.tsx`, `SubmitPaymentProofModal.tsx`; `src/components/dashboard/skeletons/index.tsx`, `CustomerDashboardWidgets.tsx`, `DatabaseListData.tsx`, `RefreshIndicator.tsx`; `src/components/database/CancelInstanceModal.tsx`, `CopyButton.tsx`, `DatabaseCredentials.tsx`, `DatabaseMigration.tsx`, `DatabaseUsersManager.tsx`, `OpenStudioButton.tsx`, `QuickConnect.tsx`; `src/components/layout/AdminHeader.tsx`, `AdminShell.tsx`, `AdminSidebar.tsx`, `CustomerHeader.tsx`, `CustomerShell.tsx`, `CustomerSidebar.tsx`, `SupportShell.tsx`, `SupportSidebar.tsx`; `src/components/onboarding/LegalAcceptanceForm.tsx`; `src/components/support/NewTicketForm.tsx`, `TicketThread.tsx`; `src/components/theme/ThemeProvider.tsx`, `ThemeToggle.tsx`.

Known client/route drift found during the audit: `DatabaseActions.tsx` and `ProvisionModal.tsx` still call `/api/admin/provision` and `/api/admin/provision/:id/...`, but no such route exists; `AdminInvoiceGenerator.tsx` calls `/api/admin/billing/invoices/generate`, while the implementation is `/api/admin/billing/generate`; `SubmitPaymentProofModal.tsx` calls `/api/customer/billing/submit-payment`, which is absent. Treat these as compatibility findings, not new migration endpoints, until product owners confirm whether the UI or route code is obsolete.

## Operational scripts, config and documentation manifest

| Source path | Proposed target/disposition | Finding |
|---|---|---|
| `scripts/seed-admin.ts` | `scripts/seed-admin.ts` in Nest target, after repositories exist | Reads seed admin keys and creates/updates User. |
| `scripts/seed-dev.ts` | `scripts/seed-dev.ts` in Nest target or one-time operator script | Seeds PolicyDocument defaults; preserve content/version hashes. |
| `scripts/seed-hosting-nodes.ts` | `scripts/seed-hosting-nodes.ts` in Nest target | Reads node configuration, encrypts control-plane token, reconciles nodes; must not run as part of build. |
| `scripts/migrate-to-usage-billing.ts` | `scripts/migrate-to-usage-billing.ts` in a separately reviewed ops package | Mutates ManagedDatabase/BillingInterval/Coupon data; do not run during this audit or migration cutover without a data backup and a separate approval. |
| `next.config.ts` | Keep in dashboard; mirror headers in edge/Nest | `serverExternalPackages: ['@liorandb/driver']` and global security/CSP headers. |
| `package.json`, `package-lock.json` | Retain dashboard; add Nest dependencies independently | Source dependencies include driver, Argon2, iron-session, jose, Nodemailer, Razorpay, Zod. |
| `docs/API.md` | Mark obsolete; replace with generated/verified contract docs | References absent application/review/provision/payment-proof routes and old request shapes. |
| `docs/ARCHITECTURE.md` | Mark stale | Claims Mongoose/MongoDB and an old application state machine; current runtime uses custom adapter/LioranDB and direct instance provisioning. |
| `docs/OPERATIONS_RUNBOOK.md` | Mark stale | Refers to `/admin/applications`, application review, ₹5,000 monthly billing and old provisioning UI not represented by current routes. |
| `README.md` | Update after cutover only | Contains old ₹100 registration fee, legacy plan prices and environment example values; do not use as a secrets source. |
| `AGENTS.md` | Applies to dashboard only | Requires reading Next 16 local docs before writing Next code. No Next code was written in this audit. |

## Environment variable manifest (names only)

### Runtime references found

`MONGODB_URI`, `LIORANDB_URI`, `MONGODB_DATABASE` (migration prompt only), `LIORANDB_TRANSPORT`, `LIORANDB_ALLOW_HTTP_FALLBACK`, `LIORANDB_MOCK_DRIVER`, `LIORANDB_MEMORY_MODE`, `LIORANDB_MEMORY_STORE`, `LIORANDB_ALLOW_LOCALHOST`, `ALLOW_PRIVATE_CONTROL_PLANE`, `ALLOW_INSECURE_HTTP`, `LIORANDB_CONTROL_PLANE_URL`, `LIORANDB_CONTROL_PLANE_TOKEN`, `LIORANDB_CONTROL_PLANE_SECRET`, `LIORANDB_MANAGEMENT_GATEWAY_TOKEN`, dynamic `LIORANDB_<NODE_ID>_CONTROL_PLANE_TOKEN`, `LIORANDB_STUDIO_HANDOFF_SECRET`, `CREDENTIAL_ENCRYPTION_KEY`, `AUTH_SECRET`, `SESSION_COOKIE_DOMAIN` (target-only, explicit `.liorandb.com` opt-in), `NODE_ENV`, `APP_URL`, `NEXT_PUBLIC_APP_URL`, `RAZORPAY_KEY_ID`, `NEXT_PUBLIC_RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM_NAME`, `SMTP_FROM_EMAIL`, `CRON_SECRET`, `HOSTING_NODE_MAX_CAPACITY`, `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD`.

### Declared but not used by current runtime code

`SMTP_SECURE`, `LIORANDB_CONTROL_PLANE_KEY`, `LIORANDB_DOCKER_MANAGEMENT_URL` appear in `.env.example`/older documentation but were not found as runtime `process.env` reads. `MONGODB_DATABASE` is present in migration prompt text rather than the active database connection path. `NEXT_PUBLIC_*` values belong to the Next client boundary; do not expose server secrets from Nest.

Target config validates production requirements at startup, especially `AUTH_SECRET`, `CREDENTIAL_ENCRYPTION_KEY`, LioranDB URI and conditionally configured Razorpay/SMTP credentials. It does not generate development or production replacement secrets. Control-plane-specific credentials remain validated at the integration boundary because node-scoped keys are dynamic.

## Backend architecture risks and performance findings

| ID | Severity | Finding | Required treatment |
|---|---|---|---|
| R-01 | Critical | Provisioning, reset, purge, terminate and credential rotation are destructive control-plane operations with encrypted secrets and allocation fencing. | Port as one tested state machine; use idempotency, request IDs, timeouts, reconciliation and fail-closed clean-state verification before exposing public routes. |
| R-02 | Critical | Session cookie is the identity boundary and currently uses iron-session-compatible encrypted cookie state. | Preserve cookie name/options/format or implement dual-cookie validation; do not cut over with forced logout. |
| R-03 | High | `rate-limit` is process-local memory. Vercel/serverless instances do not share it, and Nest replicas will not share it either. | Use a shared limiter keyed by trusted client/user identity; retain current limits and anti-enumeration semantics. |
| R-04 | High | Cron auth only rejects a mismatching header when a header is present: `if (cronSecret && authHeader && authHeader !== ...)`. Missing authorization can pass when a secret exists. | Preserve only after product/security decision; recommended parity patch is a pre-cutover security fix requiring `authHeader !== expected`. |
| R-05 | High | The Nest webhook and invoice verification paths use conditional invoice state updates and payment lookup checks, but the historical Payment schema has no unique payment-event identity and the Next consumer remains live during transition. | Complete staging duplicate-delivery/race verification, then route webhook traffic to exactly one consumer and add a durable event identity if required by observed gateway delivery behavior. Never double-credit or double-mark invoices. |
| R-06 | High | Account deletion is a long non-transactional cascade across tickets, messages, instances, billing, policies, notifications and user. Partial failure can leave orphaned data. | Implement an explicit deletion saga/transaction capability and retry/reconciliation; keep existing blocking checks. |
| R-07 | High | Hosting admin page performs reconciliation mutation during a render; hosting list/page and API enrichment perform per-node and per-customer lookups. | Move reconciliation to a job/explicit command and batch node/instance/owner queries. |
| R-08 | High | `getAllCustomersLiveUsage`, renewal processing and customer estimates use loops with per-customer/per-instance invoice queries. | Preserve arithmetic first; optimize later with bulk reads/aggregation and measure query counts. |
| R-09 | High | Credentials and generated passwords are intentionally returned in several success responses (`instances`, user creation/reset, free-tier credentials, Studio URI, credentials endpoint). | Keep one-time behavior and no-store headers; audit logs must never contain values; configure proxy/access logs and redaction. |
| R-10 | High | Control-plane endpoint values can originate from admin input/node records and use SSRF/private-network policy flags. | Port `url.ts` validation before any HTTP client call; deny metadata/private destinations in production by default. |
| R-11 | Medium | `SupportTicket.countDocuments()+1` generates ticket numbers and can race, producing duplicates. | Preserve format but replace with unique sequence/duplicate-retry mechanism. |
| R-12 | Medium | Legal acceptances are inserted with `Promise.all` and no transaction; duplicate requests may create duplicate immutable records. | Add unique/idempotent acceptance behavior while retaining audit/event semantics. |
| R-13 | Medium | `PolicyDocument` default seeding occurs from page render paths. | Move to startup/seed job with idempotent locking; keep UI read-only. |
| R-14 | Medium | Multiple UI pages/layouts independently query user/account/usage data; dashboard widgets are separately suspended and may duplicate work. | Introduce backend summary endpoints and request-level caching only after response parity is proven. |
| R-15 | Medium | Current docs, README and some UI fetch paths disagree with actual implementation. | Generate a route contract from the running source and make missing/obsolete endpoints explicit in acceptance tests. |
| R-16 | Medium | Build/runtime behavior depends on `@liorandb/driver` externalization and custom adapter semantics not represented in Nest target. | Add driver/adapter compatibility tests before any controller migration. |

## Exact implementation order

1. **Freeze and baseline contracts.** Keep the Next app serving traffic. Record the 96 exported methods, response fixtures, cookie behavior, common headers, status mappings, control-plane fixtures and payment/webhook fixtures from this manifest. Do not “fix” business rules during extraction.
2. **Create target foundations.** **Completed in this phase:** Config, logging/redaction, security headers, CORS, trusted proxy policy, graceful shutdown and live/readiness health. Global validation and exception mapping remain pending with the controllers.
3. **Port persistence.** **Completed in this phase:** LioranDB driver, custom adapter compatibility, all 20 models, collection/index initialization, ObjectId behavior and environment validation. No database connection was opened by this audit/build.
4. **Port crypto/session/auth.** Implement AES-256-GCM ciphertext compatibility, Argon2 verification, iron-session cookie compatibility, auth guards, OTP/password reset/email and audit side effects. Run dual-read/session compatibility before changing traffic.
5. **Port cross-cutting services.** Audit, notifications, policies, rate limiting, plans, validation, error mapping and wallet. Replace rate limiting with shared storage before production.
6. **Port billing/payments.** **Completed scoped wave:** usage arithmetic, invoices, coupons, Razorpay order/verify/webhook, account verification reuse, wallet adjustment, support/notifications, Studio handoff and renewal route with durable lease. Staging gateway/event/race verification remains mandatory.
7. **Port control-plane adapters.** LioranDB admin client, URL/SSRF validation, tenant types, shared hosting, hosting allocation, provisioning/reconciliation/telemetry, cleanup and reset. This is the highest operational-risk wave.
8. **Port controllers in low-risk to high-risk order.** **Remaining listed business routes are now adapted:** notifications, support, invoices/coupons, wallet, Studio, webhooks and cron are present in Nest; the original Next handlers remain for rollback until staged parity verification and a one-consumer cutover.
9. **Switch the Next UI boundary.** Keep the same `/api` paths through a reverse proxy or Next rewrites. Replace direct RSC database reads with Nest-backed calls only after controller parity; fix the known stale UI URLs through an explicit compatibility decision.
10. **Dual-run and cut over.** Shadow read-only calls, compare normalized responses/statuses/headers, then switch one route family at a time. Keep the Next handlers operational as rollback until payment, provisioning, deletion, cleanup and Studio flows are proven.
11. **Retire only after evidence.** Remove Next-side backend code only after traffic logs show no calls, scheduled jobs are moved, webhooks have one consumer, and rollback snapshots/operational runbooks are current.

## Provisioning wave implementation order and blockers

1. Keep the Next dashboard serving traffic and preserve the existing MongoDB/LioranDB records.
2. Use `src/integrations/liorandb-admin/client.ts` as the sole Rust boundary; preserve endpoint normalization, bearer/gateway headers, request IDs, idempotency headers, bounded timeouts and the existing error classes.
3. Reuse the copied allocation services before provisioning: reconcile reservations, acquire a fencing token, reserve capacity with allocation revision CAS, provision only after authoritative clean/readiness checks, then finalize or release the reservation.
4. Create/synchronize `ManagedDatabase` records only from authoritative Rust responses. `ACTIVE`/`RUNNING` is not assigned from a local optimistic success path.
5. Keep one-free-tenant-per-owner and the existing customer database limit. Scope tenant reads, usage and credential rotation by the persisted owner mapping.
6. Protect every admin controller with `SessionAuthGuard` and `RolesGuard`, audit destructive actions, and refuse occupied-node deletion or unsafe shared-pool whole-node reset.
7. Complete contract fixtures and exception mapping for all scoped routes, then add durable single-execution scheduling for reconciliation and genuinely asynchronous cloud work.
8. Shadow compare Next and Nest responses, headers and statuses; switch route families through the existing `/api` boundary only after provisioning, cleanup, reset, termination, credential rotation and Studio handoff pass non-production compatibility review.

Remaining high-risk blockers are exact admin hosting state-lock parity, durable job/idempotency storage across replicas, route-level rate-limit parity, safe exception mapping/no-store coverage, and a real telemetry contract. The source `telemetry.ts` mock provider is intentionally not used to create production success responses.

## Validation performed / permitted validation

No tests, lint, standalone typecheck, benchmarks or development servers were run. The permitted builds were run in both repositories with dependencies and build scripts present:

- Dashboard (`C:\pro_projects\app-liorandb-com`): `npm run build` succeeded after an initial sandbox-only failure fetching Google Fonts. Next 16.3.3 compiled, TypeScript completed, page data/static generation completed for 72 pages, and the route listing contained the audited API surface.
- Nest target (`C:\Users\Omen\Downloads\projects\lcs-backend`): `npm run build` succeeded after targeted fixes for Express request augmentation, copied-adapter module resolution, and provider wrappers. No runtime database operation was invoked.

The initial failures were environmental (network access to `fonts.googleapis.com` and sandbox write restrictions), not code failures observed in the permitted elevated retries.

## Completion criteria for the migration

- All 96 method contracts above have a Nest controller or an explicit documented compatibility exception.
- Session cookies, security headers, CORS, no-store behavior and error bodies match at the current paths.
- All 20 models/indexes and encrypted fields are readable by both applications during transition.
- Provisioning, cleanup, reset, termination, shared tenant actions, payments and webhooks have durable idempotency and observable reconciliation.
- Direct Next server-side database access is removed or intentionally retained behind a documented temporary BFF boundary.
- Stale docs and missing UI routes are resolved against actual behavior, not copied into Nest by assumption.
- Rollback keeps the Next dashboard operational until the final cutover window closes.

## Frontend extraction cleanup status (2026-12-01)

The matching frontend workspace is `C:\pro_projects\app-liorandb-com`; the originally requested Downloads source path is not present in the execution workspace.

### Completed frontend boundary work

- Added a typed frontend API boundary under `src/lib/api/` with `NEXT_PUBLIC_API_URL`, credentialed browser requests, CSRF token forwarding, normalized API errors, server-side cookie forwarding and private `no-store` requests.
- Migrated the customer dashboard, billing, usage, database list/detail, account, account verification, support listing, authentication actions, invoice actions, notification actions, shared-hosting views and the implemented admin billing/coupon/database/hosting surfaces to Nest-backed requests.
- Updated CSP `connect-src` to include the configured backend origin while retaining Razorpay origins.
- Kept existing page URLs, layouts, navigation and Next API handlers for rollback.
- Updated both application READMEs with secret-free deployment, staged cutover and rollback instructions.

### Cleanup deliberately not performed

No Next API handler, database model, provisioning service, payment implementation, server-only library or operational script was deleted. This is intentional: the Next API tree remains an active compatibility boundary, and the current Nest controller inventory does not yet cover every UI read contract.

The following frontend surfaces still require confirmed Nest replacements before deletion:

- admin customer list/detail reads;
- audit log reads;
- policy/legal document and acceptance reads;
- support queue/detail and customer ticket detail/message reads;
- shared-hosting tenant metrics/detail reads;
- customer profile hydration;
- stale UI callers for `/api/admin/provision`, `/api/admin/billing/invoices/generate` and `/api/customer/billing/submit-payment`.

### Final inventory for this cleanup phase

| Disposition | Inventory |
|---|---|
| Added | Frontend API client/server/session/data helpers and frontend-safe shared-hosting formatting helpers. |
| Updated | Frontend API consumers, session-driven layouts, CSP configuration, frontend README, backend README and this manifest. |
| Deleted | None. No file had a confirmed replacement and zero remaining callers across all route families. |
| Retained intentionally | `src/app/api/**`, `src/lib/db/**`, authentication/payment/provisioning/control-plane libraries, scripts and all pages/components still needed for rollback or uncovered contracts. |

### Deployment readiness decision

Both applications may compile independently, but the architecture is **not ready for destructive cleanup or final cutover**. It is suitable for staged deployment of the implemented Nest route families only after staging verification of session cookies, CORS/CSRF, payment/webhook idempotency, provisioning races, Studio handoff, no-store credential responses and single-consumer cron behavior. Complete the read endpoints above, then repeat the route/caller audit before deleting Next backend code or removing frontend server dependencies.

## Dashboard responsiveness summary wave (2026-12-01)

### Completed

- Added `GET /api/customer/dashboard/summary` in `src/modules/customers/`.
- Preserved the dashboard's existing instance scope (`customerId` or legacy `userId`, excluding only `TERMINATED`), active statuses (`ACTIVE`/`RUNNING`), backup predicate (`backupEnabled`), and unpaid invoice statuses (`OPEN`/`OVERDUE`).
- Returns `instanceCounts`, `outstandingInvoices` in integer paise, the existing `billingEstimate` calculation, and six recent display-safe instances.
- Uses scoped `countDocuments`, an invoice `$group` aggregation, a six-record positive projection, and parallel independent reads. Recent instances omit encrypted credentials, database users, control-plane fields and other secret-bearing fields.
- Added private `no-store` response handling and a typed frontend API helper. Dashboard widgets now share one request-scoped summary fetch instead of separately requesting instances, invoices and the billing estimate. Existing widget labels, skeletons, error states and styling remain unchanged.

### Validation and limits

- `npm run build` passed in both the matching frontend workspace (`C:\pro_projects\app-liorandb-com`) and `C:\Users\Omen\Downloads\projects\lcs-backend`.
- No runtime database calls, tests, load tests or benchmarks were run. The request reduction and query shaping are expected performance opportunities; no latency or percentage improvement is claimed without measurements.
- Existing list/estimate/invoice API helpers remain for other pages and are not removed in this wave. Staged verification must confirm response parity, cache behavior and the existing billing calculation under representative customer data.
