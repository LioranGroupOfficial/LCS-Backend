# Worked Example: Secret Leak Audit

A realistic before/after for hardcoded secrets. Note: reported values are **redacted** — the report shows location + type, never the actual key.

## Symptom
A Next.js app built with an AI builder. Keys are pasted directly into source "to make it work."

## Before

```ts
// lib/stripe.ts  (BEFORE)
import Stripe from 'stripe';

// ❌ secret key hardcoded in source (and committed to git)
// (example uses a fake placeholder; a real leak would be an actual live key)
export const stripe = new Stripe('<STRIPE_LIVE_SECRET_KEY_HARDCODED_HERE>');
```

```ts
// lib/supabaseClient.ts  (BEFORE)
import { createClient } from '@supabase/supabase-js';

// ❌ service-role key shipped to the browser via a NEXT_PUBLIC_ prefix
export const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY!, // ❌ service-role must be server-only
);
```

```gitignore
# .gitignore  (BEFORE)
node_modules
# ❌ .env not ignored
```

## Scan
```bash
gitleaks detect --source . --redact -v
gitleaks detect --source . --log-opts="--all" --redact   # history
```

## Issues Found (redacted)
| # | Issue | Location | Severity | Status |
|---|-------|----------|----------|--------|
| 1 | Stripe **secret** key hardcoded in source | `lib/stripe.ts:5` | **Critical** | Confirmed |
| 2 | Supabase **service-role** key exposed to the browser via `NEXT_PUBLIC_` | `lib/supabaseClient.ts:6` | **Critical** | Confirmed |
| 3 | `.env` not in `.gitignore` (secrets committed) | `.gitignore` | High | Confirmed |
| 4 | Secrets present in **git history** | git log | **Critical** | Confirmed |

## After

```ts
// lib/stripe.ts  (AFTER)
import Stripe from 'stripe';

// ✅ read from server-side env; fail fast if missing
const key = process.env.STRIPE_SECRET_KEY;
if (!key) throw new Error('STRIPE_SECRET_KEY is not set');

export const stripe = new Stripe(key);
```

```ts
// lib/supabase/server.ts  (AFTER — server only)
import { createClient } from '@supabase/supabase-js';

// ✅ service-role stays server-side; NO NEXT_PUBLIC_ prefix
export const supabaseAdmin = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
);
```

```ts
// lib/supabase/client.ts  (AFTER — browser)
import { createClient } from '@supabase/supabase-js';

// ✅ only the anon key client-side — and RLS must be enabled on every table
export const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
);
```

```gitignore
# .gitignore  (AFTER)
node_modules
.env
.env.local
.env*.local
```

```bash
# .env.example  (AFTER — placeholders only, committed)
STRIPE_SECRET_KEY=sk_live_your_key_here
SUPABASE_URL=https://your-project.supabase.co
SUPABASE_SERVICE_ROLE_KEY=your_service_role_key_here
NEXT_PUBLIC_SUPABASE_URL=https://your-project.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=your_anon_key_here
```

## ⚠️ Secrets To Rotate (must-do, cannot be fixed by code)
Moving a secret to an env var does **not** un-leak it — it's still in git history and may have been copied. **Rotate these now:**
- Stripe secret key → roll in the Stripe dashboard
- Supabase service-role key → reset in Supabase project settings

Also confirm **RLS is enabled on every table** since the anon key is client-side.

## Verify
- `gitleaks detect --source . --redact` → clean
- `npm run typecheck` / `lint` → pass
- App boots and reads all config from env (fails fast if a var is missing)
- Confirmed no `NEXT_PUBLIC_`/`EXPO_PUBLIC_`/`VITE_` var holds a secret

## Notes
Optionally scrub history (e.g. `git filter-repo` / BFG) — but **rotation is mandatory regardless**, because the old values may already be compromised.
