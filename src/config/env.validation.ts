const REQUIRED_IN_PRODUCTION = [
  'AUTH_SECRET',
  'CREDENTIAL_ENCRYPTION_KEY',
] as const;

const DATABASE_KEYS = ['MONGODB_URI', 'LIORANDB_URI'] as const;

function present(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isHex(value: string, length: number): boolean {
  return new RegExp(`^[0-9a-fA-F]{${length}}$`).test(value);
}

/**
 * Validates configuration without supplying replacement credentials or
 * silently changing financial, authentication, or encryption settings.
 */
export function validateEnvironment(config: Record<string, unknown>): Record<string, unknown> {
  const environment = String(config.NODE_ENV || 'development');
  const failures: string[] = [];

  if (environment === 'production') {
    for (const key of REQUIRED_IN_PRODUCTION) {
      if (!present(config[key])) failures.push(`${key} is required in production`);
    }
    if (!DATABASE_KEYS.some((key) => present(config[key]))) {
      failures.push('MONGODB_URI or LIORANDB_URI is required in production');
    }
    if (String(config.LIORANDB_MOCK_DRIVER).toLowerCase() === 'true') {
      failures.push('LIORANDB_MOCK_DRIVER must not be enabled in production');
    }
  }

  if (present(config.AUTH_SECRET) && config.AUTH_SECRET.trim().length < 32) {
    failures.push('AUTH_SECRET must contain at least 32 characters when configured');
  }
  if (present(config.SESSION_COOKIE_DOMAIN) && config.SESSION_COOKIE_DOMAIN.trim() !== '.liorandb.com') {
    failures.push('SESSION_COOKIE_DOMAIN may only be .liorandb.com when configured');
  }
  if (present(config.CREDENTIAL_ENCRYPTION_KEY) && !isHex(config.CREDENTIAL_ENCRYPTION_KEY.trim(), 64)) {
    failures.push('CREDENTIAL_ENCRYPTION_KEY must be a 64-character hexadecimal key when configured');
  }

  const razorpayConfigured = present(config.RAZORPAY_KEY_ID) ||
    present(config.RAZORPAY_KEY_SECRET) ||
    present(config.RAZORPAY_WEBHOOK_SECRET);
  if (razorpayConfigured && (!present(config.RAZORPAY_KEY_ID) || !present(config.RAZORPAY_KEY_SECRET))) {
    failures.push('RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET must be configured together');
  }

  if (environment === 'production' && (present(config.SMTP_HOST) || present(config.SMTP_USER) || present(config.SMTP_PASS))) {
    for (const key of ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS']) {
      if (!present(config[key])) failures.push(`${key} is required when SMTP is configured`);
    }
  }

  const numericKeys = ['PORT', 'SMTP_PORT', 'HOSTING_NODE_MAX_CAPACITY'];
  for (const key of numericKeys) {
    if (present(config[key]) && !/^\d+$/.test(config[key].trim())) {
      failures.push(`${key} must be an integer when configured`);
    }
  }

  if (failures.length > 0) {
    throw new Error(`Invalid environment configuration: ${failures.join('; ')}`);
  }

  return config;
}

