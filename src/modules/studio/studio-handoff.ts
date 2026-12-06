import { EncryptJWT, jwtDecrypt, type JWTPayload } from 'jose';
import { hkdfSync } from 'node:crypto';
import { generateSecureToken, getCredentialEncryptionKey } from '../../common/crypto';

const HANDOFF_ISSUER = 'https://api.liorandb.com';
const HANDOFF_AUDIENCE = 'https://studio.liorandb.com';
const HANDOFF_TYP = 'liorandb-studio-handoff+jwe';
export const HANDOFF_TTL_SECONDS = 60;

export interface StudioHandoffPayload extends JWTPayload {
  version: 1; purpose: 'studio-handoff'; iss: typeof HANDOFF_ISSUER; aud: typeof HANDOFF_AUDIENCE;
  customerId: string; instanceId: string; databaseName: string; connectionUri: string; jti: string;
  iat: number; nbf: number; exp: number;
}

function handoffKey(): Uint8Array {
  return new Uint8Array(Buffer.from(hkdfSync('sha256', getCredentialEncryptionKey(), Buffer.from('liorandb-studio-handoff-v1-salt'), Buffer.from('liorandb/studio-handoff/aes-256-gcm/v1'), 32)));
}
function validString(value: unknown): value is string { return typeof value === 'string' && value.length > 0 && value.length <= 16_384; }
function validate(payload: Record<string, unknown>): StudioHandoffPayload {
  const p = payload as Partial<StudioHandoffPayload>;
  const iat = p.iat; const nbf = p.nbf; const exp = p.exp;
  if (p.version !== 1 || p.purpose !== 'studio-handoff' || p.iss !== HANDOFF_ISSUER || p.aud !== HANDOFF_AUDIENCE || !validString(p.customerId) || !validString(p.instanceId) || !validString(p.databaseName) || !validString(p.connectionUri) || !validString(p.jti) || !/^[A-Za-z0-9_-]{22,}$/.test(p.jti) || ![iat, nbf, exp].every((value) => typeof value === 'number' && Number.isSafeInteger(value)) || typeof iat !== 'number' || typeof nbf !== 'number' || typeof exp !== 'number' || exp <= iat || nbf > iat || exp - iat > HANDOFF_TTL_SECONDS) throw new Error('Invalid Studio handoff.');
  return p as StudioHandoffPayload;
}
export async function encryptStudioHandoff(input: Pick<StudioHandoffPayload, 'customerId' | 'instanceId' | 'databaseName' | 'connectionUri'>) {
  const now = Math.floor(Date.now() / 1000);
  const payload: StudioHandoffPayload = { version: 1, purpose: 'studio-handoff', iss: HANDOFF_ISSUER, aud: HANDOFF_AUDIENCE, customerId: input.customerId, instanceId: input.instanceId, databaseName: input.databaseName, connectionUri: input.connectionUri, jti: generateSecureToken(16), iat: now, nbf: now, exp: now + HANDOFF_TTL_SECONDS };
  const token = await new EncryptJWT(payload).setProtectedHeader({ alg: 'dir', enc: 'A256GCM', typ: HANDOFF_TYP }).encrypt(handoffKey());
  return { token, payload, expiresAt: new Date(payload.exp * 1000) };
}
export async function decryptStudioHandoff(token: string): Promise<StudioHandoffPayload> {
  if (!token || token.length > 32_768 || token.split('.').length !== 5) throw new Error('Invalid Studio handoff.');
  const { payload, protectedHeader } = await jwtDecrypt<Record<string, unknown>>(token, handoffKey(), { keyManagementAlgorithms: ['dir'], contentEncryptionAlgorithms: ['A256GCM'], issuer: HANDOFF_ISSUER, audience: HANDOFF_AUDIENCE, typ: HANDOFF_TYP, requiredClaims: ['iss', 'aud', 'exp', 'iat', 'nbf', 'jti'], maxTokenAge: `${HANDOFF_TTL_SECONDS}s`, clockTolerance: 2 });
  if (protectedHeader.alg !== 'dir' || protectedHeader.enc !== 'A256GCM' || protectedHeader.typ !== HANDOFF_TYP) throw new Error('Invalid Studio handoff.');
  return validate(payload);
}
