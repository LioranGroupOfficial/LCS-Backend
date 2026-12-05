const REQUIRED_IN_PRODUCTION = [
  'AUTH_SECRET',
  'CREDENTIAL_ENCRYPTION_KEY',
  'APP_URL',
  'RAZORPAY_KEY_ID',
  'RAZORPAY_KEY_SECRET',
  'RAZORPAY_WEBHOOK_SECRET',
  'CRON_SECRET',
  'SMTP_HOST',
  'SMTP_USER',
  'SMTP_PASS',
] as const;
const DATABASE_KEYS = ['MONGODB_URI', 'LIORANDB_URI'] as const;

function present(value: unknown): value is string { return typeof value === 'string' && value.trim().length > 0; }
function isHex(value: string, length: number): boolean { return new RegExp(`^[0-9a-fA-F]{${length}}$`).test(value); }
function unquote(value: string): string {
  const trimmed = value.trim();
  return trimmed.length >= 2 && ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'")))
    ? trimmed.slice(1, -1)
    : trimmed;
}
function isStudioHandoffSecret(value: string): boolean {
  const normalized = unquote(value);
  if (isHex(normalized, 64)) return true;
  if (!/^[A-Za-z0-9_-]+$/.test(normalized)) return false;
  const decoded = Buffer.from(normalized, 'base64url');
  return decoded.length >= 32 && decoded.length <= 64 && decoded.toString('base64url') === normalized;
}
function isCredentialEncryptionKey(value: string): boolean {
  const normalized = unquote(value);
  if (isHex(normalized, 64)) return true;
  if (!/^[A-Za-z0-9_-]+$/.test(normalized)) return false;
  const decoded = Buffer.from(normalized, 'base64url');
  return decoded.length >= 32 && decoded.length <= 64 && decoded.toString('base64url') === normalized;
}

/** Fails closed without generating replacement credentials or financial configuration. */
export function validateEnvironment(config: Record<string, unknown>): Record<string, unknown> {
  // Docker Compose and dotenv callers sometimes retain matching wrapper quotes
  // in environment values. Normalize them once so validation and runtime code
  // consume the same value without weakening secret requirements.
  for (const [key, value] of Object.entries(config)) if (typeof value === 'string') config[key] = unquote(value);
  const environment = String(config.NODE_ENV || 'development'); const failures: string[] = [];
  if (environment === 'production') {
    for (const key of REQUIRED_IN_PRODUCTION) if (!present(config[key])) failures.push(`${key} is required in production`);
    if (!DATABASE_KEYS.some((key) => present(config[key]))) failures.push('MONGODB_URI or LIORANDB_URI is required in production');
    if (String(config.LIORANDB_MOCK_DRIVER).toLowerCase() === 'true') failures.push('LIORANDB_MOCK_DRIVER must not be enabled in production');
  }
  if (environment !== 'test' && present(config.AUTH_SECRET) && config.AUTH_SECRET.trim().length < 32) failures.push('AUTH_SECRET must contain at least 32 characters');
  for (const key of ['AUTH_ACCESS_TOKEN_TTL_SECONDS', 'AUTH_REFRESH_TOKEN_TTL_SECONDS']) {
    if (present(config[key]) && (!/^\d+$/.test(String(config[key]).trim()) || Number(config[key]) <= 0)) failures.push(`${key} must be a positive integer when configured`);
  }
  if (present(config.AUTH_ACCESS_TOKEN_TTL_SECONDS) && Number(config.AUTH_ACCESS_TOKEN_TTL_SECONDS) > 86400 * 7) failures.push('AUTH_ACCESS_TOKEN_TTL_SECONDS must not exceed 7 days');
  if (present(config.AUTH_REFRESH_TOKEN_TTL_SECONDS) && Number(config.AUTH_REFRESH_TOKEN_TTL_SECONDS) > 86400 * 30) failures.push('AUTH_REFRESH_TOKEN_TTL_SECONDS must not exceed 30 days');
  if (present(config.CREDENTIAL_ENCRYPTION_KEY) && !isCredentialEncryptionKey(config.CREDENTIAL_ENCRYPTION_KEY)) failures.push('CREDENTIAL_ENCRYPTION_KEY must encode 32-64 random bytes as base64url or be a 64-character hexadecimal key when configured');
  if (present(config.LIORANDB_STUDIO_HANDOFF_SECRET) && !isStudioHandoffSecret(config.LIORANDB_STUDIO_HANDOFF_SECRET)) failures.push('LIORANDB_STUDIO_HANDOFF_SECRET must encode 32-64 random bytes as base64url or be a 64-character hexadecimal key when configured');
  const razorpayConfigured = present(config.RAZORPAY_KEY_ID) || present(config.RAZORPAY_KEY_SECRET) || present(config.RAZORPAY_WEBHOOK_SECRET);
  if (razorpayConfigured && (!present(config.RAZORPAY_KEY_ID) || !present(config.RAZORPAY_KEY_SECRET))) failures.push('RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET must be configured together');
  if (environment === 'production' && (present(config.RAZORPAY_KEY_ID) || present(config.RAZORPAY_KEY_SECRET)) && !present(config.RAZORPAY_WEBHOOK_SECRET)) failures.push('RAZORPAY_WEBHOOK_SECRET is required in production when Razorpay is configured');
  if (present(config.SMTP_PORT) && String(config.SMTP_PORT).trim() !== '587') failures.push('SMTP_PORT must be 587; STARTTLS on port 587 is required');
  if (environment === 'production' && (present(config.SMTP_HOST) || present(config.SMTP_USER) || present(config.SMTP_PASS))) for (const key of ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS']) if (!present(config[key])) failures.push(`${key} is required when SMTP is configured`);
  for (const key of ['PORT', 'SMTP_PORT', 'TRUST_PROXY_HOPS', 'HOSTING_NODE_MAX_CAPACITY']) if (present(config[key]) && !/^\d+$/.test(config[key].trim())) failures.push(`${key} must be an integer when configured`);
  if (failures.length > 0) throw new Error(`Invalid environment configuration: ${failures.join('; ')}`);
  return config;
}
