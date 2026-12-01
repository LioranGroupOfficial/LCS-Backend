import { EncryptJWT, jwtDecrypt, type JWTPayload } from 'jose';
import { createHash } from 'node:crypto';
import { generateSecureToken } from '../../common/crypto';

const HANDOFF_ISSUER = 'https://app.liorandb.com';
const HANDOFF_AUDIENCE = 'https://studio.liorandb.com';
const HANDOFF_TYP = 'liorandb-studio-handoff+jwe';
const HANDOFF_TTL_SECONDS = 60;

export interface StudioHandoffPayload extends JWTPayload { version: 1; purpose: 'studio-handoff'; iss: typeof HANDOFF_ISSUER; aud: typeof HANDOFF_AUDIENCE; customerId: string; instanceId: string; databaseName: string; connectionUri: string; jti: string; iat: number; nbf: number; exp: number; }
function secret(): Uint8Array {
  const raw = process.env.LIORANDB_STUDIO_HANDOFF_SECRET?.trim();
  const encoded = raw && raw.length >= 2 && ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'")))
    ? raw.slice(1, -1)
    : raw;
  if (!encoded) throw new Error('Studio handoff encryption is not configured.');
  if (/^[0-9a-fA-F]{64}$/.test(encoded)) return Buffer.from(encoded, 'hex');
  if (/^[A-Za-z0-9_-]+$/.test(encoded)) {
    const value = Buffer.from(encoded, 'base64url');
    if (value.length >= 32 && value.length <= 64 && value.toString('base64url') === encoded) {
      // A256GCM requires exactly 32 bytes. Longer high-entropy deployment
      // values are deterministically reduced to a 32-byte key.
      return value.length === 32 ? value : createHash('sha256').update(value).digest();
    }
  }
  throw new Error('Studio handoff encryption is not configured.');
}
function validString(value: unknown): value is string { return typeof value === 'string' && value.length > 0 && value.length <= 16384; }
function validate(payload: Record<string, unknown>): StudioHandoffPayload { const p = payload as any; if (p.version !== 1 || p.purpose !== 'studio-handoff' || p.iss !== HANDOFF_ISSUER || p.aud !== HANDOFF_AUDIENCE || !validString(p.customerId) || !validString(p.instanceId) || !validString(p.databaseName) || !validString(p.connectionUri) || !validString(p.jti) || !/^[A-Za-z0-9_-]{22,}$/.test(p.jti) || ![p.iat, p.nbf, p.exp].every((n) => typeof n === 'number' && Number.isSafeInteger(n)) || p.exp <= p.iat || p.nbf > p.iat) throw new Error('Invalid Studio handoff.'); return p as StudioHandoffPayload; }
export async function encryptStudioHandoff(input: { customerId: string; instanceId: string; databaseName: string; connectionUri: string }) { const now = Math.floor(Date.now() / 1000); const payload: StudioHandoffPayload = { version: 1, purpose: 'studio-handoff', iss: HANDOFF_ISSUER, aud: HANDOFF_AUDIENCE, customerId: input.customerId, instanceId: input.instanceId, databaseName: input.databaseName, connectionUri: input.connectionUri, jti: generateSecureToken(16), iat: now, nbf: now, exp: now + HANDOFF_TTL_SECONDS }; const token = await new EncryptJWT(payload).setProtectedHeader({ alg: 'dir', enc: 'A256GCM', typ: HANDOFF_TYP }).encrypt(secret()); return { token, payload, expiresAt: new Date(payload.exp * 1000) }; }
export async function decryptStudioHandoff(token: string): Promise<StudioHandoffPayload> { if (!token || token.length > 32768 || token.split('.').length !== 5) throw new Error('Invalid Studio handoff.'); const { payload, protectedHeader } = await jwtDecrypt<Record<string, unknown>>(token, secret(), { keyManagementAlgorithms: ['dir'], contentEncryptionAlgorithms: ['A256GCM'], issuer: HANDOFF_ISSUER, audience: HANDOFF_AUDIENCE, typ: HANDOFF_TYP, requiredClaims: ['iss', 'aud', 'exp', 'iat', 'nbf', 'jti'], maxTokenAge: `${HANDOFF_TTL_SECONDS}s` }); if (protectedHeader.alg !== 'dir' || protectedHeader.enc !== 'A256GCM' || protectedHeader.typ !== HANDOFF_TYP) throw new Error('Invalid Studio handoff.'); return validate(payload); }
