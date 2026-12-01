# Security test report

## Executed evidence

- 323 bounded Jest cases passed.
- CSRF and untrusted-origin state-change rejection passed.
- Security headers and request correlation ID checks passed.
- Synthetic Razorpay checkout/webhook signature checks passed.
- SSRF metadata-host rejection and control-plane URL normalization checks passed.
- Session, admin, customer, and integration route metadata was checked for every discovered route.
- No real payment, email, customer credential, or external control-plane request was made.
- `pnpm audit --prod --json` was attempted but timed out without registry output; no vulnerability result is claimed.

## Findings

| ID | Severity | Status | Evidence and remediation |
|---|---|---|---|
| SEC-001 | High | Open / deployment blocker | `.env.local` contains real-looking SMTP, control-plane, handoff, and other secret material. Keep it out of test/runtime automation, rotate if exposure is suspected, and load deployment secrets only from a managed secret store. |
| SEC-002 | High | Open | The in-memory rate limiter is process-local. It is not sufficient for multiple production replicas. Introduce a bounded shared limiter with trusted-proxy semantics before horizontal scaling. |
| SEC-003 | Medium | Fixed in source | Oversized JSON produced an opaque 500 in the isolated HTTP probe. `src/main.ts` now maps Express `entity.too.large` errors to a stable 413 `PAYLOAD_TOO_LARGE` response. A deployed-process regression check is still required. |
| SEC-004 | Medium | Open / unverified | OWASP ZAP passive assessment was not run because no isolated listening backend was available. Run it against the disposable instance before release. |
| SEC-005 | Medium | Open / unverified | Authenticated cross-tenant, admin destructive, webhook idempotency, credential rotation, and payment callback flows need disposable service doubles before their behavior can be claimed. |
| SEC-006 | Informational | Open / unverified | Dependency audit result is unavailable because the package registry audit command timed out. Retry in a network-enabled CI environment before release. |

No critical finding or confirmed cross-tenant failure was produced by the executed bounded suite. This is not a production approval because the open findings and unexecuted integration paths remain material.
