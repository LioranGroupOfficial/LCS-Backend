# LioranDB Backend

This repository contains the NestJS backend extracted from the LioranDB dashboard. It owns database connectivity, session authentication, authorization, billing, Razorpay processing, wallet accounting, notifications, support operations, provisioning, shared hosting and LioranDB Rust control-plane integration.

## Setup

```bash
pnpm install
pnpm run build
```

The service loads `.env.local` and then `.env` through `ConfigModule`. Environment variable names and validation are defined in `src/config/`; values must be supplied by the deployment secret manager and must never be committed or copied into frontend configuration.

Required production configuration includes the existing database/driver URI, `AUTH_SECRET`, encryption configuration, `APP_URL`, explicit CORS/frontend origins, and the payment/SMTP/control-plane keys required by the enabled modules. Preserve the existing names and stored data formats exactly.

## Runtime responsibilities

- `/health/live` is process liveness; `/health/ready` checks backend dependencies without exposing infrastructure details.
- Nest owns `liorandb_access` and `liorandb_refresh`: the access cookie is a
  signed JWT and the refresh cookie is an opaque token whose hash is persisted
  in `auth_sessions`. Both are host-only on `api.liorandb.com`; the frontend
  never reads them. `POST /api/auth/refresh` rotates refresh tokens with a
  filter-guarded atomic update.
- Nest is the only service allowed to hold database, SMTP, Razorpay secret, encryption and Rust control-plane credentials.
- Provisioning and destructive control-plane actions must remain server-authorized, audited, bounded by timeouts and protected by idempotency/reconciliation controls.
- Renewal processing must have one effective distributed lease holder and must not run concurrently with the legacy Next cron consumer.

## Frontend integration

The Next dashboard uses `NEXT_PUBLIC_API_URL` for browser calls and forwards authenticated cookies for Server Component requests. Keep the existing `/api` paths during staged rollout. The frontend repository remains a rollback boundary until all route contracts are verified.

## Staged cutover and rollback

1. Deploy this service with the existing compatible secrets and copied `.env.local` configuration.
2. Verify liveness/readiness, session compatibility, CORS, CSRF, billing reads and non-destructive customer flows in staging.
3. Shadow or compare normalized responses before switching each route family.
4. Switch webhooks, cron and provisioning to exactly one consumer only after duplicate-delivery and race verification.
5. Roll back by routing traffic to the Next deployment and disabling the Nest consumer/scheduler according to the runbook. Do not reset collections, rotate credentials or reseed data during rollback.

## Known blockers

The target still needs explicit read contracts for admin customer detail/list, audit, policy/legal reads, support queue/detail views, customer ticket detail/message reads, shared-hosting tenant metrics and profile hydration before the corresponding Next implementation can be deleted. See `docs/MIGRATION_MANIFEST.md` for the complete parity and risk inventory.

## Validation

The permitted compilation check is:

```bash
pnpm run build
```

Do not run seeds, migrations, tests, lint, development servers, live payments or production control-plane operations as part of a source cleanup change.
