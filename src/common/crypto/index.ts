import { createCipheriv, createDecipheriv, randomBytes, createHash } from 'crypto';

const ALGORITHM = 'aes-256-gcm';
const KEY_LENGTH = 32;
const IV_LENGTH = 12;

function unquote(value: string): string {
  const trimmed = value.trim();
  return trimmed.length >= 2 && ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'")))
    ? trimmed.slice(1, -1)
    : trimmed;
}

export function getCredentialEncryptionKey(): Buffer {
  const raw = process.env.CREDENTIAL_ENCRYPTION_KEY;
  if (!raw) {
    throw new Error('CREDENTIAL_ENCRYPTION_KEY environment variable is not set');
  }
  const key = unquote(raw);
  if (/^[0-9a-fA-F]{64}$/.test(key)) return Buffer.from(key, 'hex');
  if (/^[A-Za-z0-9_-]+$/.test(key)) {
    const buf = Buffer.from(key, 'base64url');
    if (buf.length >= KEY_LENGTH && buf.length <= 64 && buf.toString('base64url') === key) {
      return buf.length === KEY_LENGTH ? buf : createHash('sha256').update(buf).digest();
    }
  }
  throw new Error('CREDENTIAL_ENCRYPTION_KEY must encode 32-64 random bytes as base64url or be a 64-character hexadecimal key');
}

export function encrypt(plaintext: string): string {
  const key = getCredentialEncryptionKey();
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv.toString('hex'), tag.toString('hex'), encrypted.toString('hex')].join(':');
}

export function decrypt(ciphertext: string): string {
  const key = getCredentialEncryptionKey();
  const parts = ciphertext.split(':');
  if (parts.length !== 3) {
    throw new Error('Invalid ciphertext format');
  }
  const [ivHex, tagHex, encryptedHex] = parts;
  const iv = Buffer.from(ivHex, 'hex');
  const tag = Buffer.from(tagHex, 'hex');
  const encrypted = Buffer.from(encryptedHex, 'hex');
  const decipher = createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
  return decrypted.toString('utf8');
}

export function sha256(input: string): string {
  return createHash('sha256').update(input).digest('hex');
}

export function generateSecureToken(byteLength = 32): string {
  return randomBytes(byteLength).toString('hex');
}

export function generateOTP(): string {
  const min = 100000;
  const range = 900000;
  const bytes = randomBytes(4);
  const value = bytes.readUInt32BE(0);
  return String(min + (value % range)).padStart(6, '0');
}

export function generateDatabasePassword(length = 24): string {
  const charset = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  if (!Number.isInteger(length) || length < 22) {
    throw new Error('Database passwords must be at least 22 alphanumeric characters.');
  }
  const result: string[] = [];
  const rejectionLimit = Math.floor(256 / charset.length) * charset.length;
  while (result.length < length) {
    for (const byte of randomBytes(length - result.length + 16)) {
      if (byte >= rejectionLimit) continue;
      result.push(charset[byte % charset.length]);
      if (result.length === length) break;
    }
  }
  return result.join('');
}

