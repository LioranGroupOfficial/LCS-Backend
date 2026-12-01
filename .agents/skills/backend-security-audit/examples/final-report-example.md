# Example: Client-Ready Security Report

The shape the agent should produce after an audit, following the Output Format in `SKILL.md`. Findings below are illustrative — replace with real ones. **No secret values ever appear here.**

---

# Backend Security Audit — Acme Docs (pre-launch)

**Stack:** Next.js App Router (API routes + Server Actions), TypeScript · **DB:** Postgres/Prisma · **Auth:** custom JWT · **Payments:** Stripe
**Handles:** user accounts, uploaded documents (PII), paid subscriptions (money)
**Audit date:** 2026-07-15 · **Stage:** pre-launch

## Summary
Audited the backend across all ten areas plus an attacker's-perspective pass. Found **4 Critical** and **3 High** issues — most seriously, hardcoded live secrets (in git history) and an IDOR letting any user download any document. All Confirmed issues below are fixed and re-verified; two Potential items need your input. Because this app handles real money and personal documents, **a professional human security review is recommended before launch** — this audit reduces risk but does not replace pen testing.

## Issues Found
| # | Severity | Status | Issue | Location |
|---|----------|--------|-------|----------|
| 1 | **Critical** | Confirmed | Stripe secret key hardcoded (also in git history) | `lib/stripe.ts:5` |
| 2 | **Critical** | Confirmed | Supabase service-role key exposed via `NEXT_PUBLIC_` | `lib/supabaseClient.ts:6` |
| 3 | **Critical** | Confirmed | IDOR — any user downloads any document by ID | `app/api/documents/[id]/route.ts:8` |
| 4 | **Critical** | Confirmed | Admin route has no server-side role check | `app/api/admin/users/route.ts:3` |
| 5 | **High** | Confirmed | Stripe webhook doesn't verify signature | `app/api/webhooks/stripe/route.ts:12` |
| 6 | **High** | Confirmed | JWT weak fallback secret, no algorithm pin | `lib/jwt.ts:5` |
| 7 | **High** | Confirmed | No login rate limiting (brute-force) | `app/api/auth/login/route.ts` |
| 8 | Medium | Confirmed | Prisma error messages returned to client | `lib/handler.ts:20` |
| 9 | Medium | Potential | Client trusts cart total on checkout | `app/api/checkout/route.ts:14` |
| 10 | Low | Potential | No account-deletion / data-export path | — |

## Fixes Applied
- **Secrets:** moved Stripe + Supabase keys to server-side env; split Supabase into server (service-role) and client (anon) modules; added fail-fast checks.
- **IDOR:** added auth + ownership check to the document route (returns `404` on non-owned resources).
- **Admin route:** added server-side role check; trimmed the `select` so password hashes are never returned.
- **Webhook:** added Stripe signature verification using the raw body + webhook secret.
- **JWT:** removed the weak default; pinned `HS256`; expiry enforced; expired/tampered tokens rejected.
- **Rate limiting:** added 5/min/IP limiter to login.
- **Errors:** client now gets a generic message + correlation ID; Prisma details go to server logs only.

## Files Changed
| File | Why |
|------|-----|
| `lib/stripe.ts` | Key → env, fail-fast |
| `lib/supabase/server.ts`, `lib/supabase/client.ts` | Split service-role (server) vs anon (client) |
| `.gitignore`, `.env.example` | Ignore `.env`; add placeholder example |
| `app/api/documents/[id]/route.ts` | Auth + ownership check |
| `app/api/admin/users/route.ts` | Server-side role check + safe `select` |
| `app/api/webhooks/stripe/route.ts` | Signature verification |
| `lib/jwt.ts`, `lib/auth.ts` | Pin algorithm, enforce expiry, session helper |
| `app/api/auth/login/route.ts` | Rate limiting |
| `lib/handler.ts` | Sanitized error responses |

## Verification
| Check | Result |
|-------|--------|
| `gitleaks detect --redact` (+ history) | ✅ clean after fixes |
| `npm audit` | ✅ 0 critical/high (2 low, noted) |
| `npx semgrep --config auto .` | ✅ no new high findings |
| `npm run typecheck` / `lint` / `test` | ✅ pass |
| Re-test IDOR (User B → User A's doc) | ✅ now `404` (was `200`) |
| Admin route as normal user | ✅ `404`; as admin ✅ list, no hashes |
| Unsigned Stripe webhook | ✅ rejected `400` |
| Tampered JWT (`alg:none`, edited role) | ✅ rejected |

## Secrets To Rotate (do this now — code fixes don't un-leak them)
- **Stripe secret key** — roll in the Stripe dashboard (was in git history).
- **Supabase service-role key** — reset in Supabase settings (was client-exposed).
- Confirm **RLS is enabled on every table** (anon key is client-side).

## Remaining Risks
- **#9 (checkout total):** confirm whether the server recomputes the total from DB prices; if it trusts the client cart, that's a High payment flaw — needs a fix.
- **#10:** add an account-deletion/anonymization flow for privacy compliance.
- Load/abuse testing of rate limits under real traffic not performed.
- This is a static + logic audit, not a live penetration test.

## Next Steps
1. **Rotate the two secrets immediately** and verify RLS.
2. Decide on #9 (server-side total) and #10 (data deletion); fix #9 before launch if confirmed.
3. Add security checks to CI (`gitleaks`, `npm audit`) to prevent regressions.
4. **Book a professional security review** before launch — this app handles money + PII.
5. Re-run the attacker's-perspective pass after any major feature.
