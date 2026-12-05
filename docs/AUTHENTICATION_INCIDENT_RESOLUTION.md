# Authentication Incident Resolution

Date: 2026-12-05

Scope: NestJS backend `C:\Users\Omen\Downloads\projects\lcs-backend` and Next.js frontend `C:\pro_projects\app-liorandb-com`.

## 1. Verified root causes

### Account switching

The active application had two authentication authorities. The login page called NestJS, while legacy Next.js guards and session utilities still read and wrote a second `liorandb_session` iron-session and performed direct user lookups. Protected pages and API routes could therefore observe a different identity from the browser-to-Nest login flow. The legacy path was confirmed active through imports from `src/app` and `src/components` into `src/lib/auth/guards.ts`.

The frontend login page also trusted a `user` object from the login response when present. The Nest login response did not previously contain the complete frontend identity contract, so a partial identity could be committed instead of requiring an authoritative `/api/auth/me` read.

The Nest login implementation itself already queried the submitted normalized email and verified that user's hash; no singleton user lookup or existing-session early return was found. It now explicitly creates a fresh session, clears known cookie variants, replaces every session field, awaits `session.save()`, and returns a complete identity contract.

### Clean-browser failure

The state-changing CSRF interceptor runs before the controller. A clean browser has no CSRF cookie, so a direct cross-origin login/signup mutation is rejected unless the client first calls unauthenticated `GET /api/auth/me` and sends the returned token in `X-CSRF-Token`. The frontend client already had the bootstrap mechanism, but login did not make the authoritative hydration contract explicit and the security tests did not model the bootstrap sequence. The repaired login path always performs the bootstrap through the API client and always hydrates identity from `/api/auth/me` after login.

The additional HAR evidence was traced to the frontend artifact path. Next loads `.env.local` during builds, and this repository's `.env.local` contained a loopback `NEXT_PUBLIC_API_URL`. Before the repair, the production client bundle resolved API calls to the loopback origin and the generated CSP `connect-src` also allowed that loopback origin rather than `https://api.liorandb.com`. A production browser can therefore show no API request at all when that artifact is served outside the developer machine. The frontend now rejects loopback API configuration when `NODE_ENV=production`, and `next.config.ts` derives the production CSP API origin from the same guarded resolver.

The live production login page was inspected in a fresh Playwright context with deliberately invalid synthetic input. It hydrated without page/runtime errors, performed `GET /api/auth/me`, then performed `POST /api/auth/login`, and received the expected 401 response and CSRF cookie. This proves the currently served page can execute the request path; the original zero-request HAR was from a pre-submit/stale execution path or artifact. No production credential was submitted.

The repaired login page explicitly waits for unauthenticated CSRF bootstrap before enabling submit, captures the current controlled input values, and hydrates identity from a subsequent authoritative `/api/auth/me`. Authentication-generation cancellation preserves the CSRF token across the transition, avoiding a login/bootstrap race.

## 2. Defects identified and fixed

Backend:

- Fresh login now derives identity only from the submitted email/password lookup and verified database user.
- Fresh session creation clears previous payload fields and known host-only/domain and `/`/`/api` cookie variants.
- Session persistence is awaited before success is returned.
- Login now returns `userId`, email, role, email verification, and account verification state.
- CSRF/CORS test origins are explicit and test-only loopback origins were added without weakening production allowlists.
- Authentication responses retain `Cache-Control: no-store` behavior.

Frontend:

- Login captures the current submitted email/password, blocks duplicate submits, calls Nest login, then always calls authoritative `/api/auth/me` before committing identity.
- Legacy Next.js guards now use the Nest-backed API session contract for page/API authorization and account-verification decisions.
- Legacy Next.js session writes were removed from account-verification and account-deletion routes.
- Unused legacy Next.js authentication service/session modules were removed after import tracing confirmed they were not required by the active route graph.
- Generation guards, request cancellation, in-memory CSRF state, and stale-response rejection remain in place.
- Google-hosted build-time fonts were removed in favor of the existing CSS fallback stack so deployment builds do not depend on network access.

Unrelated UI preferences remain in localStorage only for theme and sidebar collapse state. No password, session token, authenticated user, role, permission, or account identity is stored there.

## 3. Final architecture

NestJS is the sole authentication, session, identity, role, permission, and account-status authority. The browser calls `https://api.liorandb.com` (or `http://localhost:5000`) with `credentials: include`. Next server rendering forwards only the authentication cookies to Nest for `/api/auth/me` and protected data calls.

The session cookie is `liorandb_session`, HttpOnly, `SameSite=Lax`, path `/`, seven-day max age, and Secure in production. `SESSION_COOKIE_DOMAIN=.liorandb.com` is an explicit production opt-in used by the existing SSR forwarding architecture; when unset, the cookie is host-only. Development remains host-only and non-Secure on localhost. The CSRF cookie is `liorandb_csrf`, readable by browser JavaScript, and is paired with the JSON `csrfToken` returned by `/api/auth/me`.

Login sequence:

1. Clean browser requests `GET /api/auth/me`.
2. Nest returns `authenticated:false` and a fresh CSRF token/cookie.
3. Frontend submits current credentials with `X-CSRF-Token` and credentials included.
4. Nest normalizes the submitted email, finds the exact user, verifies the submitted password, checks active status, clears/replaces the session, awaits persistence, and returns success.
5. Frontend calls `/api/auth/me` and commits only that response identity.
6. Full navigation reloads the protected App Router tree.

Logout enters `logging-out`, cancels personalized requests, calls Nest logout, awaits it, clears in-memory identity/query lifecycle state, and uses `window.location.replace('/login')`. On failure it restores the in-memory identity and shows an error; it does not claim logout success.

## 4. Legacy conflicts and compatibility

The active legacy guard path was replaced. The removed unused Next authentication service/session implementation had its own iron-session/database credential flow and was incompatible with the backend-authoritative contract. Existing users with compatible Nest iron-session cookies remain supported. Known old cookie variants are narrowly expired during login/logout. Stateless iron-session cookies cannot be revoked if copied before logout; server-side session-version checks remain the existing revocation mechanism for account/password security events.

## 5. Modified files

Backend:

- `src/modules/auth/auth.controller.ts`
- `src/modules/auth/auth.service.ts`
- `src/modules/auth/session.service.ts`
- `src/common/interceptors/csrf.interceptor.ts`
- `src/main.ts`
- `test/security/http-boundaries.spec.ts`
- `docs/AUTHENTICATION_INCIDENT_RESOLUTION.md`

Frontend:

- `src/app/(auth)/login/page.tsx`
- `src/lib/api/client.ts`
- `next.config.ts`
- `src/lib/auth/guards.ts`
- `src/app/api/account-verification/confirm/route.ts`
- `src/app/api/account-verification/status/route.ts`
- `src/app/api/customer/account/delete/route.ts`
- `src/app/layout.tsx`
- deleted unused `src/lib/services/auth.service.ts`
- deleted unused `src/lib/auth/session.ts`

## 6. Environment requirements

Production must provide `AUTH_SECRET` (at least 32 characters), `APP_URL=https://app.liorandb.com`, and the existing database/dependency secrets. `SESSION_COOKIE_DOMAIN=.liorandb.com` is required only while SSR requests depend on the shared-site cookie architecture; omit it for an API-host-only cookie only after replacing SSR with an authenticated same-origin proxy or browser-only data architecture. Frontend production must use `NEXT_PUBLIC_API_URL=https://api.liorandb.com`; development uses `http://localhost:5000` and `http://localhost:3000`.

## 7. Regression and build results

Executed successfully:

- Backend `npm run test:security -- --runInBand test/security/auth-session-isolation.regression.spec.ts test/security/http-boundaries.spec.ts`: 6 suites, 280 tests passed.
- Backend `npm run build`: passed.
- Frontend `npm run typecheck`: passed.
- Frontend focused Jest auth tests: 2 suites, 12 tests passed.
- Frontend `npm run build`: passed.

The fresh-browser Playwright smoke run against the local frontend verified clean-context CSRF bootstrap, absence of page/runtime exceptions, and that the login form emitted a real request to the configured NestJS endpoint. It could not complete a synthetic successful login because the disposable Nest process still requires a real LioranDB connection in `connectToDatabase()`; enabling the model adapter's in-memory store does not replace that connection initializer. No production database or credentials were used. The full ten-scenario browser matrix remains blocked on a disposable backend that provides a supported isolated database or a test-only HTTP stub beneath the API boundary.

The browser-level ten-scenario matrix was not run against a disposable live backend because no isolated synthetic database environment was available in this turn. Production and staging were not contacted. The next release gate must run clean-profile Playwright tests for A/B switching, invalid credentials, cookie replacement/expiry, delayed hydration, role isolation, backend failure, fresh CSRF, and back navigation against a disposable environment.

## 8. Deployment order

1. Deploy the backend build and verify live/readiness health in staging.
2. Run disposable synthetic-user login, `/me`, logout, account-switching, role, CSRF, and cookie tests.
3. Deploy the frontend build.
4. Verify production CORS allows only the intended app origin with credentials.
5. Monitor request IDs, auth operation failures, CSRF failures, session lifecycle logs, and 401/403/5xx rates.

Do not deploy with production credentials in local test files, run seed scripts, change password hashes, reset `AUTH_SECRET`, or delete unrelated browser storage.

## 9. Remaining risks and blockers

- Live cookie behavior through the production ingress must confirm whether the explicit shared domain is required and that no duplicate legacy cookie remains.
- A copied stateless iron-session cookie cannot be individually revoked without a server-side session registry/version check.
- Existing Next API routes still contain business/data operations; their authentication boundary now derives identity from Nest, but full business-route migration to Nest remains outside this incident scope.
- The required clean-profile/browser matrix remains to be executed in an isolated environment; no result is claimed for those live scenarios.
## Token-session cutover

The production dashboard incident was caused by Next.js Server Components
calling the Nest API without the browser's host-only API cookie. The backend
now owns signed access and opaque refresh cookies; see the frontend
`docs/AUTH_SESSION_RENEWAL.md` for the full architecture and deployment
sequence. Legacy `liorandb_session` cookies are cleared and never used to
override the new identity.
