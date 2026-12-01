# Pre-Deploy Hardening & Attacker-Pass Checklist

Run this right before an app goes live, and re-run after any major feature (new code = new attack surface).

## Environment variables
- [ ] Every env var the app needs is referenced correctly and documented in `.env.example`
- [ ] App **fails fast** (refuses to start) if a critical var is missing (DB URL, API keys, auth secret)
- [ ] No secrets committed; `.env` in `.gitignore`
- [ ] Production and dev configs are separate; no dev shortcuts in prod

## Debug / test artifacts (remove before launch)
- [ ] Debugging `console.log` on hot/sensitive paths removed
- [ ] Commented-out code referencing incomplete security removed
- [ ] `TODO` / `FIXME` on security features resolved or tracked
- [ ] Test-only endpoints removed: `/test`, `/debug`, `/admin-backdoor`, `/seed-data`, `/reset-db`
- [ ] Hardcoded test credentials removed
- [ ] Debug mode / verbose mode defaults **OFF** in production

## Error handling
- [ ] Client errors never include stack traces, DB error text, file paths, or internal server info
- [ ] Errors return a generic message + a correlation/request ID
- [ ] Detailed errors go to server-side logs only
- [ ] Unhandled promise rejections / exceptions don't crash-leak details

## Security headers (every response)
- [ ] `X-Content-Type-Options: nosniff`
- [ ] `X-Frame-Options: DENY` (or `SAMEORIGIN`)
- [ ] `Strict-Transport-Security` (e.g. `max-age=31536000; includeSubDomains`)
- [ ] `Content-Security-Policy` restricting scripts to your domain
- [ ] Express: `helmet` middleware in use

## CORS
- [ ] CORS is **not** `*` unless the API is genuinely public
- [ ] Restricted to your specific frontend origin(s)
- [ ] Credentials mode configured correctly (no `*` origin with credentials)

## Rate limiting
- [ ] Auth endpoints rate-limited (login, signup, reset, OTP)
- [ ] Expensive / abusable endpoints rate-limited (uploads, search, AI calls, messaging)
- [ ] A global sane default limit exists

## Transport & database
- [ ] HTTPS/TLS enforced (redirect HTTP → HTTPS)
- [ ] DB connection uses TLS/SSL in production
- [ ] No default DB credentials
- [ ] DB port not exposed to the internet without auth
- [ ] Backups configured (and restore tested, ideally)

## Dependencies
- [ ] `npm audit` (or pnpm/yarn) run; critical/high advisories addressed
- [ ] No abandoned/unmaintained packages on the security path

## Attacker's-perspective pass (do this last)
- [ ] **ID manipulation:** changing IDs in URL/body doesn't expose others' data
- [ ] **Login bypass:** no endpoint works without auth; expired/malformed tokens rejected; no default admin
- [ ] **Privilege escalation:** normal user can't reach admin routes or elevate role via token/session
- [ ] **Feature abuse:** signup/messaging/upload/API/promo all rate-or-quota limited
- [ ] **Content injection:** JS/SQL in every text field, search, filter, username, bio, comment, filename → handled
- [ ] **Internal exposure:** DB admin panel, `.env` via URL, `.git/` dir, Swagger/OpenAPI, health checks, error messages don't leak internals
- [ ] **Business-logic:** negative payments, infinite discount stacking, trial restart, self-referral → closed

## Report
- [ ] Every check listed as pass/fail with what was fixed
- [ ] Confirmed vs Potential separated; severities assigned
- [ ] Secrets-to-rotate listed (redacted)
- [ ] Human-review recommendation included for money/PII-at-scale apps
