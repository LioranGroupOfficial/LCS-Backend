# Cursor — Starter Prompt

**Setup:** copy `.cursor/rules/backend-security.mdc` into your project's `.cursor/rules/` so the rule applies automatically when you touch API routes, server code, auth, or config. Then paste a prompt below into Cursor chat (Agent mode).

## Full audit
```
Follow the Backend Security Audit Skill in SKILL.md + AGENTS.md.

Read package.json, .env*, .gitignore, and the API/route/controller/middleware/auth/
DB/webhook code before proposing anything. Detect framework, DB, auth, and payment
provider; tell me if the app handles money or PII.

Run the checks in order: secrets (code + git history) → PII flow → passwords/sessions
→ auth → authorization/IDOR → input/injection → payments/logic → API/transport/errors
→ production hardening → attacker's pass. Present a fix plan first, then propose safe,
behavior-preserving diffs plus the verify commands (gitleaks, npm audit, semgrep,
typecheck, lint, test) in the same response. Finish with a client-ready report.

Rules: never print a secret's value (location + type only); flag exposed/historical
secrets for rotation; label Confirmed vs Potential; never claim "secure."
```

## Targeted: secrets
```
Follow the Backend Security Audit Skill. Do a secret-leak pass (checklists/secrets-checklist.md).
Find hardcoded keys/tokens/DB URLs, propose a diff moving them to server-side env vars,
fix .gitignore, add a placeholder .env.example, and check NEXT_PUBLIC_/VITE_ exposure and
Supabase/Stripe key placement. Report locations REDACTED and list every secret to rotate.
```

## Targeted: IDOR
```
Follow the Backend Security Audit Skill. Focus on IDOR. For the open route/controller,
check whether it verifies resource ownership server-side before returning or mutating
data. Propose a minimal diff adding auth + ownership checks (return 404 on non-owned
resources) and tell me how to re-test with a second user's IDs.
```

> Cursor works best after it has read the files — ask it to open the relevant routes, auth middleware, and DB call sites first. Review every diff before accepting; AGENTS.md defines the guardrails (redact secrets, Confirmed vs Potential, no "secure" claims).
