import crypto from 'node:crypto';
import { RateLimitService } from '../../src/common/guards/rate-limit.service';
import { decrypt, encrypt, generateDatabasePassword, generateOTP, sha256 } from '../../src/common/crypto';
import { verifyRazorpaySignature, verifyWebhookSignature } from '../../src/integrations/razorpay';
import { isLocalhost, normalizeControlPlaneUrl, validateHostnameSSRF } from '../../src/integrations/liorandb-admin/url';

describe('security and integrity primitives', () => {
  it.each(['', 'plain text', 'unicode-安全', 'a'.repeat(1000)])('encrypts and decrypts %s', (value) => {
    const ciphertext = encrypt(value);
    expect(ciphertext.split(':')).toHaveLength(3);
    expect(decrypt(ciphertext)).toBe(value);
  });

  it('rejects tampered ciphertext', () => {
    const ciphertext = encrypt('secret');
    const parts = ciphertext.split(':');
    parts[2] = `${parts[2]}00`;
    expect(() => decrypt(parts.join(':'))).toThrow();
  });

  it.each(['abc', 'same input', 'unicode-安全'])('hashes deterministically without exposing plaintext', (value) => {
    const digest = sha256(value);
    expect(digest).toMatch(/^[a-f0-9]{64}$/);
    expect(digest).not.toContain(value);
    expect(sha256(value)).toBe(digest);
  });

  it('generates URI-safe database passwords from 24 random bytes', () => {
    const password = generateDatabasePassword();
    expect(password).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(Buffer.from(password, 'base64url')).toHaveLength(24);
  });

  it('rejects database password lengths below the production entropy policy', () => {
    expect(() => generateDatabasePassword(16)).toThrow(/at least 24/);
  });

  it.each(Array.from({ length: 8 }, (_, i) => i))('generates six digit OTP %i', () => {
    expect(generateOTP()).toMatch(/^\d{6}$/);
  });

  it('accepts a valid payment signature and rejects a different payment', () => {
    const secret = process.env.RAZORPAY_KEY_SECRET;
    process.env.RAZORPAY_KEY_SECRET = 'synthetic-payment-secret';
    const valid = crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET).update('order_1|pay_1').digest('hex');
    expect(verifyRazorpaySignature('order_1', 'pay_1', valid)).toBe(true);
    expect(verifyRazorpaySignature('order_1', 'pay_2', valid)).toBe(false);
    if (secret === undefined) delete process.env.RAZORPAY_KEY_SECRET;
    else process.env.RAZORPAY_KEY_SECRET = secret;
  });

  it('accepts only the exact webhook payload signature', () => {
    const body = JSON.stringify({ event: 'payment.captured', id: 'evt_1' });
    const signature = crypto.createHmac('sha256', 'test-webhook-secret').update(body).digest('hex');
    expect(verifyWebhookSignature(body, signature)).toBe(true);
    expect(verifyWebhookSignature(`${body} `, signature)).toBe(false);
  });

  it.each([
    ['localhost', true], ['127.0.0.1:27018', true], ['http://127.0.0.1/path', true],
    ['::1', true], ['10.0.0.1', false], ['example.invalid', false],
  ])('classifies local endpoint %s', (host, expected) => {
    expect(isLocalhost(host)).toBe(expected);
  });

  it.each([
    ['https://control.example.invalid/v1/admin', 'https://control.example.invalid'],
    ['http://127.0.0.1:27018/v1/admin', 'http://127.0.0.1:27018'],
    ['control.example.invalid', 'https://control.example.invalid'],
  ])('normalizes control-plane URL %s', (input, expected) => {
    expect(normalizeControlPlaneUrl(input)).toBe(expected);
  });

  it.each(['169.254.169.254', 'metadata.google.internal', '169.254.170.2', '100.100.100.200', '169.254.12.1'])('blocks cloud metadata host %s', (host) => {
    expect(() => validateHostnameSSRF(host)).toThrow(/SSRF|metadata/i);
  });

  it('rate limits login attempts at the configured boundary', () => {
    const limiter = new RateLimitService();
    const results = Array.from({ length: 11 }, () => limiter.check('login', 'user-a'));
    expect(results.slice(0, 10).every((result) => result.allowed)).toBe(true);
    expect(results[10].allowed).toBe(false);
    expect(results[10].remaining).toBe(0);
  });

  it('isolates rate-limit keys by action and identity', () => {
    const limiter = new RateLimitService();
    for (let i = 0; i < 10; i++) expect(limiter.check('login', 'user-a').allowed).toBe(true);
    expect(limiter.check('login', 'user-a').allowed).toBe(false);
    expect(limiter.check('login', 'user-b').allowed).toBe(true);
    expect(limiter.check('signup', 'user-a').allowed).toBe(true);
  });
});
