# Example: Kicking Off a Security Audit

This shows what a good audit request looks like and how the agent should respond before touching code.

## A minimal request (works fine)

> Use the Backend Security Audit Skill. Review my app's backend for security issues before I launch.

The agent proceeds with best-practice assumptions after detecting the stack, asking only blocking questions (e.g. "does this app take payments?" if it can't tell).

## A good, detailed request (preferred)

> Use the Backend Security Audit Skill.
>
> - **Stack:** Next.js (App Router) API routes + Server Actions, TypeScript
> - **DB:** Postgres via Prisma
> - **Auth:** custom JWT (jsonwebtoken)
> - **Payments:** Stripe
> - **Handles:** user accounts, uploaded documents, paid subscriptions
> - **Stage:** about to launch
>
> Run the full audit in order, fix what's safe without changing product behavior, and give me a client-ready report with severities.

## How the agent should respond (before editing)

1. **Establish risk** — handles money (Stripe) **and** user documents (PII) → payments + IDOR + secrets are top priority; recommend a human review at the end.
2. **Inspect** — `.env*`, `.gitignore`, API routes, server actions, `middleware.ts`, JWT helpers, Prisma schema + query sites, Stripe webhook handler, logging.
3. **Run tools where available** — `gitleaks detect --redact` (+ history), `npm audit`, `npx semgrep --config auto .`.
4. **Present a fix plan first** (no edits yet):

   > **Plan**
   > - **Confirmed:** Stripe secret key hardcoded in `lib/stripe.ts:3` (Critical); document download route reads `id` from URL with no ownership check → IDOR (Critical); Stripe webhook doesn't verify signature (High).
   > - **Potential:** login has no rate limit (High, needs confirm); errors return Prisma messages to client (Medium).
   > - **Files affected:** `lib/stripe.ts`, `.env.example`, `app/api/documents/[id]/route.ts`, `app/api/webhooks/stripe/route.ts`, auth middleware.
   > - **Fix strategy:** move key to env + flag for rotation; add ownership check; add webhook signature verification; add login rate limit; sanitize error responses.
   > - **Verification:** re-run gitleaks; re-test document route with a second user's id; send an unsigned webhook (should 400); typecheck/lint/test.
   > - **Risk:** Low — no product behavior change; the hardcoded key must be **rotated** by you (moving it doesn't un-leak it).

5. **Apply fixes** surgically → **verify** → **report** using the Output Format in `SKILL.md`.

See `secret-leak-audit.md` and `idor-auth-audit.md` for worked before/after code, and `final-report-example.md` for the report shape.
