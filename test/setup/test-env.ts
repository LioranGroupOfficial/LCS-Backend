/**
 * Runs before application modules are imported. This is intentionally explicit
 * so a developer shell containing deployment variables cannot leak into Jest.
 */
process.env.NODE_ENV = 'test';
process.env.PORT = '5050';
process.env.APP_URL = 'http://127.0.0.1:5050';
process.env.AUTH_SECRET = 'test-only-auth-secret-012345678901234567890123456789';
process.env.CREDENTIAL_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
process.env.LIORANDB_MEMORY_STORE = 'true';
process.env.LIORANDB_MOCK_DRIVER = 'true';
process.env.LIORANDB_CONTROL_PLANE_URL = 'http://127.0.0.1:9';
process.env.LIORANDB_CONTROL_PLANE_TOKEN = 'test-control-plane-token';
process.env.LIORANDB_MANAGEMENT_GATEWAY_TOKEN = 'test-management-gateway-token';
process.env.RAZORPAY_KEY_ID = 'test_key_id';
process.env.RAZORPAY_KEY_SECRET = 'test_payment_secret';
process.env.RAZORPAY_WEBHOOK_SECRET = 'test-webhook-secret';
process.env.CRON_SECRET = 'test-cron-secret';
// The application requires STARTTLS on the supported SMTP port even in the
// isolated harness; no SMTP connection is made by these tests.
process.env.SMTP_PORT = '587';
process.env.SMTP_FROM_EMAIL = 'test@example.invalid';

for (const key of [
  'MONGODB_URI',
  'LIORANDB_URI',
  'SMTP_HOST',
  'SMTP_USER',
  'SMTP_PASS',
  'SESSION_COOKIE_DOMAIN',
  'VERCEL_OIDC_TOKEN',
]) {
  delete process.env[key];
}

if (process.env.NODE_ENV !== 'test' || process.env.APP_URL !== 'http://127.0.0.1:5050') {
  throw new Error('Test isolation bootstrap failed: unsafe environment selected.');
}
