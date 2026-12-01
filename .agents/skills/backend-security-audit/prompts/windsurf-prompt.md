# Windsurf — Starter Prompt

**Setup:** copy `.windsurfrules` to your project root (or paste its contents into Windsurf's workspace/global rules). Then use a prompt below in Cascade.

## Full audit
```
Follow the Backend Security Audit Skill (SKILL.md + AGENTS.md / .windsurfrules).

Open and read package.json, .env*, .gitignore, and the API/route/controller/middleware/
auth/DB/webhook code before editing. Detect framework, DB, auth, and payment provider;
state whether the app handles money or PII.

Run the checks in order: secrets (code + git history) → PII flow → passwords/sessions →
auth → authorization/IDOR → input/injection → payments/logic → API/transport/errors →
production hardening → attacker's pass. Present a fix plan FIRST, then propose safe,
behavior-preserving diffs plus verify commands (gitleaks, npm audit, semgrep, typecheck,
lint, test). End with a client-ready report: Summary, Issues (severity + Confirmed/
Potential), Fixes Applied, Files Changed, Verification, Secrets To Rotate, Remaining
Risks, Next Steps.

Rules: never print a secret's value; flag exposed/historical secrets for rotation; never
claim the app is "secure"; recommend a human review for money/PII-at-scale apps.
```

## Targeted: pre-deploy
```
Follow the Backend Security Audit Skill. Do a pre-deploy hardening pass
(checklists/pre-deploy-checklist.md): env-var fail-fast, debug/test endpoint removal,
error-response sanitization, security headers, CORS, rate limiting, TLS/DB security, and
npm audit — then an attacker's-perspective pass. Propose diffs and list every check
pass/fail with what you fixed.
```

## Targeted: payments
```
Follow the Backend Security Audit Skill. This app takes payments via <provider>. Audit
payment logic per checklists/payments-checklist.md: server-side totals, webhook signature
verification, server-verified access gating, and abuse (negative amounts, discount
stacking, trial restart, self-referral). Propose fixes as diffs and tell me how to verify.
```

> Have Cascade read the target files first, then propose edits. Review diffs before applying — AGENTS.md / .windsurfrules define the non-negotiables.
