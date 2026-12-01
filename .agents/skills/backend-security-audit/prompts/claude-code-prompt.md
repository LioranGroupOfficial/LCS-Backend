# Claude Code — Starter Prompt

Paste one of these into Claude Code. The skill auto-activates by `name`/`description`, but naming it makes intent explicit.

## Full audit
```
Use the Backend Security Audit Skill (follow SKILL.md + AGENTS.md).

Audit this app's backend for security. First read package.json, .env*, .gitignore,
and the API/route/controller/middleware/auth/DB/webhook code. Detect the framework,
DB, auth approach, and payment provider. Tell me if the app handles money or
sensitive PII.

Then run the checks IN ORDER:
secrets (code + git history) → PII flow → passwords/sessions → authentication →
authorization/IDOR → input/injection → payments/logic → API/transport/errors →
production hardening → attacker's-perspective pass.

Use tools where available: gitleaks detect --redact (+ --log-opts="--all"),
npm audit, npx semgrep --config auto. Present a fix plan BEFORE editing. Apply only
safe, behavior-preserving fixes. Verify each fix. Give a client-ready report with
severities and Confirmed vs Potential.

Rules: never print a secret's value (location + type only); flag exposed/historical
secrets for rotation; never claim the app is "secure"; recommend a human review if
it handles money or PII at scale.
```

## Targeted: secrets
```
Use the Backend Security Audit Skill. Do a secret-leak pass. Run
`gitleaks detect --source . --redact -v` and a history scan. Find every hardcoded
key/password/token/DB URL, move them to server-side env vars, fix .gitignore, create
a placeholder .env.example, and check NEXT_PUBLIC_/EXPO_PUBLIC_/VITE_ exposure and
Supabase/Stripe key placement. Report locations REDACTED and list every secret I must
rotate. Follow checklists/secrets-checklist.md.
```

## Targeted: auth & IDOR
```
Use the Backend Security Audit Skill. Audit authentication and authorization. For
every endpoint that takes an ID, check whether it verifies ownership server-side
(IDOR). Check JWT handling (secret, algorithm pin, expiry), password reset, login
rate limiting, and server-side role checks. Fix what's safe and re-test each fixed
endpoint with a second user's IDs. Follow checklists/auth-idor-checklist.md.
```

## Targeted: payments
```
Use the Backend Security Audit Skill. This app takes payments via <provider>. Audit
payment logic: server-side total calculation, webhook signature verification,
server-verified access gating, and abuse vectors (negative amounts, discount stacking,
trial restart, self-referral, double-charge). Fix and verify. Follow
checklists/payments-checklist.md.
```

## Targeted: pre-deploy
```
Use the Backend Security Audit Skill for a pre-deploy hardening pass: env-var
fail-fast, debug/test endpoint removal, error-response sanitization, security headers,
CORS, rate limiting, TLS/DB security, and npm audit — then an attacker's-perspective
pass. List every check pass/fail and what you fixed. Follow
checklists/pre-deploy-checklist.md.
```

> Tip: let Claude Code run `gitleaks`, `npm audit`, `semgrep`, `typecheck`, `lint`, `test` via Bash so the report's Verification section is real, not assumed.
