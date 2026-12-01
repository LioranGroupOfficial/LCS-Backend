# Antigravity — Starter Prompt

**Setup:** place `AGENTS.md` (ideally the whole skill folder) at your project root — Antigravity reads `AGENTS.md` as its behavior contract. Then use a prompt below.

## Full audit
```
Follow the Backend Security Audit Skill in this repo (SKILL.md + AGENTS.md).

Read package.json, .env*, .gitignore, and the API/route/controller/middleware/auth/DB/
webhook code before editing. Detect framework, DB, auth, and payment provider; state
whether the app handles money or PII.

Run the checks in order: secrets (code + git history) → PII flow → passwords/sessions →
auth → authorization/IDOR → input/injection → payments/logic → API/transport/errors →
production hardening → attacker's-perspective pass. Present a fix plan first, apply only
safe, behavior-preserving fixes, and verify each. Finish with a client-ready report
(Summary, Issues with severity + Confirmed/Potential, Fixes, Files Changed, Verification,
Secrets To Rotate, Remaining Risks, Next Steps).

Constraints: never print a secret's value (location + type only); flag exposed/historical
secrets for rotation; never claim "secure"; do not exfiltrate data or hit production/
third-party systems; recommend a human review for money/PII-at-scale apps.
```

## Targeted: auth & IDOR
```
Follow the Backend Security Audit Skill. Audit authentication and authorization
(checklists/auth-idor-checklist.md). For every endpoint taking an ID, verify server-side
ownership (IDOR). Check JWT (secret, algorithm pin, expiry), password reset, login rate
limiting, and server-side role checks. Apply safe fixes and re-test each with a second
user's IDs. Report each finding with severity.
```

## Targeted: attacker pass
```
Follow the Backend Security Audit Skill. Do an attacker's-perspective review only: ID
manipulation, login bypass, privilege escalation, feature abuse, content injection,
internal exposure (.env/.git/Swagger/health checks), and business-logic manipulation.
For each finding, explain the exploit, the potential damage, and the exact fix.
```

> If the agent can't run a shell command, have it output the exact scan/verify commands (gitleaks, npm audit, semgrep) and mark results "unverified until run." Review all edits against the hard rules in AGENTS.md.
