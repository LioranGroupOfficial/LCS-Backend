# Secrets & Credentials Checklist

Use this for a focused secret-leak pass. **Golden rule: never write a discovered secret's value into any report, commit, or log — location + type only, redacted.**

## Scan
- [ ] Ran `gitleaks detect --source . --redact -v` on current files
- [ ] Ran history scan: `gitleaks detect --source . --log-opts="--all" --redact`
- [ ] Grepped for common patterns as a backstop: `sk_live`, `sk_test`, `AKIA`, `-----BEGIN`, `postgres://`, `mongodb+srv://`, `Bearer `, `api_key`, `secret`, `password`

## Where secrets hide
- [ ] Source files (`.ts/.js/.py`) — string literals
- [ ] Config files (`*.config.*`, `next.config.*`, `vercel.json`, `netlify.toml`)
- [ ] Comments and commented-out code
- [ ] Test files, fixtures, and seed/migration data
- [ ] `Dockerfile`, `docker-compose.yml`, CI config (`.github/workflows/**`)
- [ ] Client bundles / anything shipped to the browser
- [ ] Committed `.env` files

## Client exposure (critical)
- [ ] No sensitive value uses a client-exposed prefix: `NEXT_PUBLIC_`, `REACT_APP_`, `EXPO_PUBLIC_`, `VITE_`, `PUBLIC_`
- [ ] Only genuinely public values (e.g. Supabase anon key **with RLS**, Stripe publishable key) are client-side
- [ ] Supabase **service-role** key never appears in client code
- [ ] Stripe **secret** key never appears in client code
- [ ] JWT signing secret, DB URL, and third-party secret keys are server-side only

## Supabase / Firebase specific
- [ ] Supabase: Row Level Security enabled on **every** table if the anon key is used client-side
- [ ] Firebase: security rules restrict reads/writes (not `allow read, write: if true`)

## Hygiene files
- [ ] `.env` (and `.env.local`, `.env.*.local`) are in `.gitignore`
- [ ] `.env.example` exists, lists every required variable, uses **placeholder** values only
- [ ] No real secret ever committed to `.env.example`

## Logs & responses
- [ ] `console.log` / loggers don't print secrets or connection strings
- [ ] Error handlers don't leak secrets
- [ ] API responses never return secrets or tokens they shouldn't

## Remediation
- [ ] Moved each found secret to a server-side env var
- [ ] Fixed `.gitignore` and created/repaired `.env.example`
- [ ] Added a README warning to **rotate** any secret that was hardcoded or is in git history
- [ ] Listed all secrets-to-rotate in the report (redacted)

## Verify
- [ ] Re-ran `gitleaks` → clean (or remaining items are false positives, noted)
- [ ] App still starts and reads config from env
- [ ] `typecheck` / `lint` pass
