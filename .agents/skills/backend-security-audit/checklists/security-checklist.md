# Master Backend Security Checklist

Work top to bottom, in order. Tick only what you actually verified. Label each finding **Confirmed** or **Potential**, and assign a severity (Critical / High / Medium / Low). **Never write a discovered secret's value here.**

## 0. Context
- [ ] What the app does is understood
- [ ] Does it handle **money**? (raises payment-logic priority)
- [ ] Does it handle **sensitive PII** at scale? (raises PII + human-review priority)
- [ ] Framework / language identified
- [ ] Database + query layer identified (raw SQL? ORM?)
- [ ] Auth approach identified (custom JWT / sessions / Supabase / Firebase / Clerk / Auth0 / NextAuth)
- [ ] Payment provider identified (if any)
- [ ] Stage identified (pre-launch / live / post-incident)

## 1. Secrets & Credentials
- [ ] No API keys / passwords / tokens / DB URLs as string literals in source (incl. config, comments, tests, seed data)
- [ ] Secrets scanned in **git history**, not just current files (`gitleaks --log-opts="--all"`)
- [ ] Client-exposed prefixes checked (`NEXT_PUBLIC_`, `REACT_APP_`, `EXPO_PUBLIC_`, `VITE_`) hold only public-safe values
- [ ] Supabase anon key client-side **only with RLS on every table**; service-role key never client-side
- [ ] Stripe: only publishable key client-side; secret key server-side only
- [ ] `.env` is in `.gitignore`; `.env.example` exists with placeholders (no real values)
- [ ] Every exposed / historical secret flagged **for rotation** (values redacted in report)

## 2. PII Data Flow
- [ ] All collection points mapped (email, phone, name, address, DOB, payment, IP, device)
- [ ] Logs / loggers / error handlers do not output PII, tokens, or connection strings
- [ ] Third-party SDKs receive only the minimum fields they need
- [ ] A data deletion / anonymization path exists (or one was added)

## 3. Passwords & Sessions
- [ ] Passwords hashed with bcrypt / argon2 / scrypt (never MD5 / SHA-1 / SHA-256-alone / plaintext)
- [ ] Passwords never logged, returned in responses, or stored outside the hash
- [ ] Session tokens in `httpOnly` + `Secure` + `SameSite` cookies (not `localStorage`)
- [ ] No sensitive data in `localStorage`

## 4. Authentication
- [ ] Every protected route/endpoint enforces auth (no silent no-token access)
- [ ] JWT: strong env secret, verified signature, sane expiry, algorithm pinned (no `alg:none`)
- [ ] Expired / malformed tokens rejected; logout invalidation where needed
- [ ] Password reset tokens random, single-use, ≤15 min, tied to one user
- [ ] No default / hardcoded admin credentials
- [ ] Rate limiting on login / signup / reset / OTP (e.g. ≥5/min/IP login, ≤3/hr reset)

## 5. Authorization & IDOR
- [ ] Every endpoint taking an ID verifies **ownership** server-side before read/write
- [ ] Role checks (user/admin/moderator) enforced server-side, not by hiding UI
- [ ] Regular user can't reach admin endpoints via URL guessing or JWT/session role tampering
- [ ] Multi-tenant queries scoped by tenant

## 6. Input Handling & Injection
- [ ] SQL/NoSQL uses parameterized queries / ORM bindings (no string-concat of user input)
- [ ] User input rendered to HTML/email is escaped/sanitized; no unsanitized `dangerouslySetInnerHTML`
- [ ] No user input passed to shell / `exec`
- [ ] File uploads: type validated server-side, size-limited, non-executable, not served executable
- [ ] Request bodies validated (zod / joi / class-validator)

## 7. Payments & Business Logic (if money)
- [ ] Server independently computes totals / taxes / discounts (never trusts client price/qty/discount)
- [ ] Payment webhooks verify provider signature
- [ ] Paid-feature access gated on server-verified payment status
- [ ] Logic abuse closed: negative amounts, infinite discount stacking, trial restart, self-referral, coupon reuse
- [ ] Idempotency on payment/order creation

## 8. API, Transport & Errors
- [ ] CORS restricted to known frontend origin(s) (not `*` unless genuinely public)
- [ ] Security headers present (`X-Content-Type-Options`, `X-Frame-Options`, `Strict-Transport-Security`, `Content-Security-Policy`; helmet on Express)
- [ ] Client error responses are generic + correlation ID (no stack traces / DB errors / paths)
- [ ] TLS/HTTPS enforced; DB connections use TLS in production

## 9. Production Hardening
- [ ] Debug logs / commented-out security code / TODO-FIXME on security removed
- [ ] Test-only endpoints removed (`/test`, `/debug`, `/admin-backdoor`, `/seed-data`); no hardcoded test creds
- [ ] Debug mode defaults OFF
- [ ] App fails fast if a critical env var (DB URL, API key, auth secret) is missing
- [ ] No default DB creds; DB port not internet-exposed without auth
- [ ] Dependency advisories reviewed (`npm audit` / `pnpm audit` / `yarn audit`)

## 10. Attacker's-Perspective Pass (run last)
- [ ] ID manipulation tried (URL/body) — no cross-user data access
- [ ] Login bypass tried — no unauthenticated endpoints, no accepted expired/malformed tokens, no default admin
- [ ] Privilege escalation tried — no admin access via URL guess or role tampering
- [ ] Feature abuse checked — signup/messaging/upload/API/promo limits
- [ ] Content injection tried in every text field / search / filter / username / filename
- [ ] Internal exposure checked — DB admin panel, `.env` URL, `.git/`, Swagger, health-check leaks, error leaks
- [ ] Business-logic manipulation checked — negative payments, discount stacking, trial restart, self-referral

## Tools (run where available)
- [ ] `gitleaks detect --source . --redact -v` (+ `--log-opts="--all"` for history)
- [ ] `npm audit` (or pnpm/yarn)
- [ ] `npx semgrep --config auto .`
- [ ] `bearer scan .`
- [ ] `npm run typecheck` / `lint` / `test`

## Final
- [ ] Fix plan presented before editing
- [ ] Fixes surgical and behavior-preserving
- [ ] Confirmed vs Potential separated; severities assigned
- [ ] No secret values printed anywhere
- [ ] Secrets-to-rotate list produced
- [ ] Human-review recommendation included for money/PII-at-scale apps
- [ ] Report client-ready (Summary, Issues, Fixes, Files Changed, Verification, Rotate, Risks, Next Steps)
