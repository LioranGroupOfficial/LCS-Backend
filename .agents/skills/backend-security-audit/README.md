# Backend Security Audit Skill (AI Skill)

A reusable AI coding skill that helps any agent **audit, fix, and verify** the security of an app's backend before (and after) launch — the mistakes behind most real-world breaches in AI-built ("vibe-coded") apps: leaked secrets, PII in logs, broken auth, IDOR/authorization gaps, injection, payment-logic flaws, and weak production hardening.

It finds the **real, exploitable** weakness (not blindly bolt on controls), applies **safe, behavior-preserving** fixes, and **verifies** them — reporting *confirmed* issues separately from *potential* ones, never printing secret values, and never claiming an app is "secure."

> **Repo:** https://github.com/ahtishamshahzad/backend-security-audit-skill
> **Compatible agents:** Claude Code, Cursor, Windsurf, Antigravity, Cline, Codex, Gemini CLI, GitHub Copilot, OpenCode, and any agent that reads `SKILL.md` / `AGENTS.md`.

> ⚠️ **Not a substitute for professional security testing.** These checks catch the common, high-impact mistakes — but if your app handles real money or sensitive personal data at scale, run them **and** get a human security review before launch.

---

## Quick install (recommended) — `skills` CLI

The fastest way. Works for 70+ agents (Claude Code, Cursor, Windsurf, Antigravity, Codex, Gemini CLI, Copilot, …). Run this in your project root:

```bash
npx skills add ahtishamshahzad/backend-security-audit-skill
```

This clones the skill and installs it into the right place for every agent it detects (e.g. `./.agents/skills/…`, symlinked into Claude Code / Windsurf / Devin). No manual copying needed.

### Local vs global scope

| Scope | Command | Where it installs | Use when |
|-------|---------|-------------------|----------|
| **Local** (one project) | `npx skills add ahtishamshahzad/backend-security-audit-skill` (run inside the project — default) | `./.agents/skills/…` in that repo | You want the skill pinned to a specific app. |
| **Global** (all projects) | `npx skills add ahtishamshahzad/backend-security-audit-skill -g` | `~/.agents/skills/…` (symlinked into Claude Code, Cursor, Windsurf, Antigravity, Codex, Gemini CLI, Copilot, Devin, OpenCode) | You want it available everywhere. |
| **Both** | run the global command once, then the local command in each project | both locations | Available everywhere, plus pinned per-project. |

Handy flags: `--all` (all skills + all agents, no prompts), `-a '*'` (all agents), `-y` (skip prompts), `--copy` (copy instead of symlink). List installs with `npx skills list -g` (global) or `npx skills list` (project).

Other useful CLI commands:

```bash
npx skills list      # see installed skills
npx skills find       # search the skills.sh directory interactively
npx skills update     # update installed skills
npx skills remove backend-security-audit   # uninstall
```

> ⚠️ Skills run with full agent permissions — review `SKILL.md` before use.

---

## What This Skill Helps With

* Catch hardcoded secrets, API keys, and DB credentials — in code **and git history**
* Audit how personal data (PII) flows into logs, third-party services, and the client
* Check password hashing and token storage (bcrypt/argon2; httpOnly cookies, not localStorage)
* Verify authentication (JWT, password reset, login rate limiting, no default admin)
* Catch broken authorization / IDOR (users reaching other users' data)
* Find injection risk (SQL, NoSQL, command, XSS) and harden file uploads
* Audit payment logic (server-side totals, webhook signatures, abuse vectors)
* Run a pre-deploy hardening pass (CORS, security headers, error handling, debug/test endpoints, env validation)
* Do an attacker's-perspective review — probing the app the way a hacker would
* Produce a client-ready security report with severities and next steps

## Best For

* Apps built fast with AI builders (Lovable, Bolt, Replit, Cursor, v0, Claude Code) and never security-reviewed
* Backends about to launch
* Apps that handle logins, user data, or payments
* Node/Express, NestJS, Fastify, Next.js API routes/server actions, tRPC, Supabase/Firebase backends
* Client projects that need a professional security report

---

## The 10 checks (what the skill runs, in order)

1. **Secrets & credentials** — hardcoded keys, git history, client-exposed env prefixes, Supabase/Stripe key placement
2. **PII data flow** — logs, third-party payloads, data deletion
3. **Passwords & sessions** — hashing, secure cookies, no localStorage tokens
4. **Authentication** — JWT, reset tokens, rate limits, default admin
5. **Authorization & IDOR** — ownership checks, server-side roles, tenant scoping
6. **Input & injection** — parameterized queries, XSS, command, uploads, validation
7. **Payments & business logic** — server-side totals, webhook signatures, abuse
8. **API / transport / errors** — CORS, security headers, generic errors, TLS
9. **Production hardening** — debug/test endpoints, env fail-fast, DB security, `npm audit`
10. **Attacker's-perspective pass** — ID tampering, login bypass, priv-esc, abuse, internal exposure

Backed by widely used open-source tooling — **Gitleaks** (secrets), **Bearer** (PII/data-flow), **Trail of Bits** practices, and OWASP guidance.

---

## Manual install — clone the repo

```bash
# 1. Clone
git clone https://github.com/ahtishamshahzad/backend-security-audit-skill.git
cd backend-security-audit-skill

# 2a. Install globally for Claude Code (auto-discovered on next start)
bash install.sh
#     → copies to ~/.claude/skills/backend-security-audit/

# 2b. OR install for one project only (Claude Code)
mkdir -p /path/to/your-app/.claude/skills
cp -R . /path/to/your-app/.claude/skills/backend-security-audit
```

**Claude Code scopes (manual):** global = `~/.claude/skills/<name>/` (via `install.sh`); local = `<project>/.claude/skills/<name>/`. Claude Code auto-discovers either. You can have both at once — the project copy takes precedence in that project.

---

## Per-tool setup (manual, if not using the CLI)

### Claude Code
```bash
bash install.sh
```
Copies the skill to `~/.claude/skills/backend-security-audit/`; Claude Code auto-discovers it by `name`/`description`. For project scope, copy the folder into `<project>/.claude/skills/` instead.

### Cursor
Copy `.cursor/rules/backend-security.mdc` into your project's `.cursor/rules/` directory. Cursor applies it automatically when you touch API routes, server code, auth, or config files.

### Windsurf
Copy `.windsurfrules` to your project root, or paste its contents into Windsurf's workspace/global rules.

### Cline / Antigravity / other agents
Place `AGENTS.md` (ideally the whole folder) at the project root — these tools read `AGENTS.md` as their behavior contract. Any agent can also simply be told: *"follow SKILL.md in this folder."* Ready-to-paste starters live in `prompts/`.

---

## Contents

```
backend-security-audit-skill/
├── SKILL.md                              # The skill (10 audit areas, workflow, rules, checklist, examples)
├── AGENTS.md                             # How agents should behave when this skill is active
├── README.md                             # This file
├── LICENSE                               # MIT
├── install.sh                            # Installs the skill globally for Claude Code
├── .cursor/rules/backend-security.mdc    # Cursor rule adapter
├── .windsurfrules                        # Windsurf rules adapter
├── checklists/
│   ├── security-checklist.md             # Master audit checklist (all 10 areas)
│   ├── secrets-checklist.md              # Secrets & credentials deep pass
│   ├── auth-idor-checklist.md            # Authentication & authorization/IDOR
│   ├── payments-checklist.md             # Payment & business-logic integrity
│   └── pre-deploy-checklist.md           # Production hardening & attacker pass
├── examples/
│   ├── audit-request.md                  # How a user kicks off an audit
│   ├── secret-leak-audit.md              # Worked secret-leak before/after
│   ├── idor-auth-audit.md                # Worked IDOR/auth before/after
│   └── final-report-example.md           # Filled-in client-ready report
└── prompts/
    ├── claude-code-prompt.md
    ├── cursor-prompt.md
    ├── windsurf-prompt.md
    └── antigravity-prompt.md
```

---

## Credits & prior art

The audit areas align with established, open-source security tooling and practices — **[Gitleaks](https://github.com/gitleaks/gitleaks)** (secret scanning), **[Bearer](https://github.com/bearer/bearer)** (PII/data-flow), **[Trail of Bits](https://github.com/trailofbits)** security-review practices, and **[OWASP](https://owasp.org/)** guidance. This skill's content is original; it points you to those tools to confirm findings.

---

## License

MIT — see [`LICENSE`](./LICENSE).
