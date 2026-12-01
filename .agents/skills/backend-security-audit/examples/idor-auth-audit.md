# Worked Example: IDOR & Auth Audit

A realistic before/after for the most common serious flaw in vibe-coded apps: an endpoint that returns a resource by ID **without checking who owns it**.

## Symptom
A document app. Any logged-in user can download any document by changing the ID in the URL.

## Before

```ts
// app/api/documents/[id]/route.ts  (BEFORE — Next.js Route Handler)
import { prisma } from '@/lib/prisma';

export async function GET(
  _req: Request,
  { params }: { params: { id: string } },
) {
  // ❌ no auth check, no ownership check — classic IDOR
  const doc = await prisma.document.findUnique({ where: { id: params.id } });
  return Response.json(doc);
}
```

```ts
// app/api/admin/users/route.ts  (BEFORE)
export async function GET() {
  // ❌ "admin" route with no server-side role check — anyone who finds the URL gets all users
  const users = await prisma.user.findMany();
  return Response.json(users);
}
```

```ts
// lib/jwt.ts  (BEFORE)
import jwt from 'jsonwebtoken';

export function verify(token: string) {
  // ❌ weak default secret; ❌ no algorithm pin; ❌ no expiry enforcement shown
  return jwt.verify(token, process.env.JWT_SECRET || 'secret');
}
```

## Issues Found
| # | Issue | Location | Severity | Status |
|---|-------|----------|----------|--------|
| 1 | IDOR — any user reads any document by ID | `app/api/documents/[id]/route.ts:8` | **Critical** | Confirmed |
| 2 | Admin route has no server-side role check | `app/api/admin/users/route.ts:3` | **Critical** | Confirmed |
| 3 | JWT: weak fallback secret, no algorithm pin | `lib/jwt.ts:5` | High | Confirmed |
| 4 | No login rate limiting | auth route | High | Potential (needs confirm) |

## After

```ts
// lib/jwt.ts  (AFTER)
import jwt from 'jsonwebtoken';

const secret = process.env.JWT_SECRET;
if (!secret) throw new Error('JWT_SECRET is not set'); // ✅ fail fast, no weak default

export function verify(token: string) {
  // ✅ pin the algorithm; jwt.verify enforces exp automatically
  return jwt.verify(token, secret, { algorithms: ['HS256'] }) as {
    sub: string;
    role: 'user' | 'admin';
  };
}
```

```ts
// lib/auth.ts  (AFTER — shared helper)
import { cookies } from 'next/headers';
import { verify } from './jwt';

export function getSession() {
  const token = cookies().get('session')?.value;
  if (!token) return null;
  try {
    return verify(token); // { sub, role }
  } catch {
    return null; // ✅ expired/malformed tokens rejected
  }
}
```

```ts
// app/api/documents/[id]/route.ts  (AFTER)
import { prisma } from '@/lib/prisma';
import { getSession } from '@/lib/auth';

export async function GET(
  _req: Request,
  { params }: { params: { id: string } },
) {
  const session = getSession();
  if (!session) return new Response('Unauthorized', { status: 401 }); // ✅ auth

  const doc = await prisma.document.findUnique({ where: { id: params.id } });

  // ✅ ownership check — deny access to other users' documents
  if (!doc || doc.ownerId !== session.sub) {
    return new Response('Not found', { status: 404 }); // 404, not 403, to avoid leaking existence
  }

  return Response.json(doc);
}
```

```ts
// app/api/admin/users/route.ts  (AFTER)
import { prisma } from '@/lib/prisma';
import { getSession } from '@/lib/auth';

export async function GET() {
  const session = getSession();
  // ✅ server-side role check — role comes from the verified token, re-checked here
  if (session?.role !== 'admin') {
    return new Response('Not found', { status: 404 });
  }
  const users = await prisma.user.findMany({
    select: { id: true, email: true, createdAt: true }, // ✅ no password hashes / internal fields
  });
  return Response.json(users);
}
```

## Why each change is safe
- Legitimate users see exactly the same data (their own documents) and admins still list users — behavior for authorized callers is unchanged.
- Returning `404` (not `403`) on someone else's resource avoids confirming that the resource exists.
- The admin `select` also fixes over-fetching (no password hashes leaked).

## Verify
- Re-tested `GET /api/documents/{id}` as **User B** with **User A's** document id → `404` (was `200` before).
- Hit `/api/admin/users` as a normal user → `404`; as admin → list (no password hashes).
- Tampered JWT (`alg: none`, edited `role`) → rejected.
- `npm run typecheck` / `lint` / `test` → pass.
- Confirmed login rate limiting: still needed → added a limiter (e.g. 5/min/IP) on the login route.

## Notes
IDOR is often present on **read but not write** (or vice versa). Audit `GET`, `PUT/PATCH`, and `DELETE` for the same resource. See `checklists/auth-idor-checklist.md`.
