# Authentication & Authorization / IDOR Checklist

Use this for auth-focused audits. IDOR (Insecure Direct Object Reference) is the single most common serious flaw in vibe-coded apps — audit it hard.

## Authentication — every protected route
- [ ] Listed every endpoint and marked which require auth
- [ ] Each protected endpoint actually rejects requests with no token (test, don't assume)
- [ ] Auth is enforced in middleware/guards, not per-handler ad hoc (gaps hide in the ad-hoc ones)

## JWT handling
- [ ] Signing secret comes from env, is long/random (not a default like `"secret"`)
- [ ] Signature is verified on every request
- [ ] Algorithm is pinned (e.g. `HS256`/`RS256`); `alg: none` rejected
- [ ] Token has a sane expiry (`exp`); expired tokens rejected
- [ ] Malformed / tampered tokens rejected cleanly (no crash, no bypass)
- [ ] Logout / revocation strategy exists where needed (blacklist, short expiry + refresh)
- [ ] Sensitive claims (role, tenant) are set server-side and re-verified, never trusted from a client-editable token payload

## Sessions (if cookie-based)
- [ ] Session cookie is `httpOnly`, `Secure`, `SameSite`
- [ ] Session fixation handled (rotate session on login)

## Password reset
- [ ] Reset token is random and unguessable
- [ ] Single-use (invalidated after use)
- [ ] Short-lived (≤ 15 minutes)
- [ ] Tied to exactly one user
- [ ] Reset endpoint doesn't reveal whether an email exists (no user enumeration)

## Rate limiting (brute-force defense)
- [ ] Login rate-limited (e.g. ≥ 5 attempts/min/IP)
- [ ] Signup rate-limited (mass-account defense)
- [ ] Password reset rate-limited (e.g. ≤ 3/hr)
- [ ] OTP / verification endpoints rate-limited

## Default / seeded accounts
- [ ] No hardcoded admin account with known credentials
- [ ] No seeded test users with weak passwords left enabled in production

## Authorization & IDOR (test each)
- [ ] Every endpoint taking a user ID / order ID / document ID / file ID verifies **ownership** before returning or mutating
- [ ] Changing an ID in the URL or body to another user's resource is **denied** (the core IDOR test)
- [ ] List endpoints return only the caller's resources (filtered server-side by owner/tenant)
- [ ] Role/permission checks happen **server-side** (not by hiding UI buttons)
- [ ] A `user`-role JWT cannot reach `admin` endpoints by guessing the URL
- [ ] Editing the role claim in the token/session does **not** grant elevated access
- [ ] Multi-tenant apps scope every query by tenant id from the server session, not the request

## Common bypass patterns to check
- [ ] Mass-assignment: can the client set fields like `role`, `isAdmin`, `userId`, `price` by including them in the body?
- [ ] "Hidden" endpoints assumed safe because the UI doesn't link them
- [ ] Ownership checked on read but **not** on update/delete (or vice versa)

## Fix & verify
- [ ] Added ownership/tenant checks to affected endpoints
- [ ] Pinned JWT algorithm, enforced expiry, hardened reset flow
- [ ] Added rate limiting to auth endpoints
- [ ] Re-tested each fixed endpoint with a second user's IDs → denied
- [ ] `typecheck` / `lint` / `test` pass
