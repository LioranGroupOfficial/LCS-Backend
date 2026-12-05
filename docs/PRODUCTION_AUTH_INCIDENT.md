# Production Authentication Incident

Date: 2026-12-05

Scope: NestJS backend `C:\Users\Omen\Downloads\projects\lcs-backend` and Next.js frontend `C:\pro_projects\app-liorandb-com`.

## Verdict

The confirmed production-only failure is an authentication boundary mismatch:
the browser authenticates directly with `api.liorandb.com`, while protected Next
App Router Server Components authenticate through server-side requests made by
`app.liorandb.com`. The session cookie is host-only unless
`SESSION_COOKIE_DOMAIN=.liorandb.com` is configured. A host-only API cookie is
not sent to the frontend origin, so the post-login App Router request can see
an unauthenticated session and redirect back to `/login`.

This explains the empty-browser failure without requiring Docker or Vercel as
the cause. It is a cross-origin/same-site cookie ownership issue.

## Evidence

- `src/modules/auth/session.service.ts:30-36` only adds a cookie domain when
  production `SESSION_COOKIE_DOMAIN` is exactly `.liorandb.com`; otherwise the
  session cookie is host-only.
- `src/lib/api/server.ts:16-29` forwards cookies received by the Next request
  to Nest and explicitly documents that an API-host-only cookie is unavailable
  to `app.liorandb.com` Server Components.
- The protected layouts call `requireApiSession`, which calls
  `apiServerFetch('/api/auth/me')`; examples include
  `src/app/(customer)/layout.tsx` and `src/app/(admin)/layout.tsx`.
- The production backend env file has no `SESSION_COOKIE_DOMAIN` entry.
  Values from that file are not reproduced here.
- `src/config/env.validation.ts` previously allowed production to start with
  this incompatible omission. It now fails closed with an explicit error.
- The production frontend image was built and inspected. Its static browser
  bundle contains `https://api.liorandb.com`, contains no `localhost:5000`, and
  the runtime reports `NODE_ENV=production`.
- A fresh browser context against the production frontend container requested
  `GET https://api.liorandb.com/api/auth/me` and produced no page errors. The
  request URL proves the browser client is using the external Nest API.

The older dual-authority Next auth implementation was removed in prior commits
and is not present in the current route graph. Current login code validates the
submitted credentials in Nest, creates a fresh session, then reads the
authoritative `/api/auth/me` response before navigating. No evidence of a
singleton authenticated user or shared mutable login identity was found in the
current backend path.

## Request lifecycle

The intended sequence is:

1. Browser `GET /api/auth/me` with `credentials: include`.
2. Nest returns `authenticated: false`, a JSON CSRF token, and a
   `liorandb_csrf` cookie.
3. Browser `POST /api/auth/login` with the CSRF header and credentials.
4. Nest validates the submitted email/password, clears the previous session,
   saves the new session, and returns the submitted account identity.
5. Browser `GET /api/auth/me` confirms the new authoritative identity.
6. Navigation loads a protected Next route, whose Server Component calls Nest.

Step 6 fails when the session cookie is host-only on `api.liorandb.com` and the
Next request originates at `app.liorandb.com`.

Cookie attributes in the current code:

- `liorandb_session`: HttpOnly, Secure in production, SameSite=Lax, Path `/`,
  seven-day max age; Domain is `.liorandb.com` only when explicitly configured.
- `liorandb_csrf`: JavaScript-readable, Secure in production, SameSite=Lax,
  Path `/`, with the same explicit domain rule.

No secret, raw cookie, password, CSRF value, or authorization header is included
in this report.

## Changes implemented

- Added a production environment validation failure when
  `SESSION_COOKIE_DOMAIN` is missing while the SSR-authenticated architecture
  is enabled. The accepted value remains narrowly restricted to
  `.liorandb.com`.
- Added a regression test covering this fail-closed condition.
- Fixed a brittle historical security test assertion so the existing bounded
  JSON parser check matches the formatted implementation.

No Next.js API routes, authentication controls, cookie security flags, or
database records were changed.

## Verification

Passed:

- Backend production build: `npm run build`.
- Frontend typecheck: `npm run typecheck`.
- Frontend focused auth tests: 10 passed.
- Frontend production build: `npm run build`.
- Backend and frontend Docker image builds.
- Built frontend image inspection: external API URL present, loopback URL
  absent, production runtime confirmed.
- Fresh Playwright browser smoke test: login page rendered, no page errors,
  external `/api/auth/me` request observed.

Before the final patch, backend security tests had 281/282 tests passing; one
historical source-string assertion failed because the parser call was formatted
across lines. That assertion was corrected. The full backend security suite and
the post-change browser run still need to be rerun after this edit.

Not completed:

- A successful synthetic login/account-switching browser matrix could not be
  run because no disposable isolated LioranDB administrative database was
  available. Production credentials and production data were not used.
- Caddy HTTPS and browser cookie acceptance/rejection through a local trusted
  certificate were not run because the disposable backend/database stack is
  unavailable.

## Required production environment change

Set this non-secret variable in the backend container before deployment:

```env
SESSION_COOKIE_DOMAIN=.liorandb.com
```

Keep `HttpOnly`, `Secure`, `SameSite=Lax`, and `Path=/`. Do not use a wildcard
domain or change SameSite to `None`. Deploy the backend first, then run the
disposable browser matrix, then deploy the frontend.

## Regression gate

The release is not considered fully verified until a disposable HTTPS stack
with synthetic accounts A-E demonstrates fresh login, account switching,
logout invalidation, CSRF bootstrap, simultaneous contexts, stale-response
handling, duplicate-cookie handling, expired sessions, reloads, and container
restarts. Every login must match the submitted account in the login response,
`/api/auth/me`, and the dashboard.

