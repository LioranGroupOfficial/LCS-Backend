import { Injectable } from '@nestjs/common';

type RateLimitEntry = { count: number; resetAt: number };
type RateLimitResult = { allowed: boolean; remaining: number; resetAt: Date };
const MAX_ENTRIES = 10_000;

const LIMITS: Record<string, { maxRequests: number; windowMs: number }> = {
  login: { maxRequests: 10, windowMs: 15 * 60 * 1000 },
  signup: { maxRequests: 5, windowMs: 60 * 60 * 1000 },
  verify_otp: { maxRequests: 5, windowMs: 15 * 60 * 1000 },
  resend_otp: { maxRequests: 3, windowMs: 10 * 60 * 1000 },
  forgot_password: { maxRequests: 5, windowMs: 60 * 60 * 1000 },
  reset_password: { maxRequests: 5, windowMs: 15 * 60 * 1000 },
  database_reconnect: { maxRequests: 10, windowMs: 60 * 1000 },
  create_order: { maxRequests: 10, windowMs: 15 * 60 * 1000 },
  ticket_create: { maxRequests: 5, windowMs: 60 * 60 * 1000 },
};

@Injectable()
export class RateLimitService {
  private readonly store = new Map<string, RateLimitEntry>();

  check(action: string, identifier: string): RateLimitResult {
    const limit = LIMITS[action];
    if (!limit) return { allowed: true, remaining: 999, resetAt: new Date() };
    const now = Date.now();
    const key = `${action}:${identifier}`;
    if (this.store.size >= MAX_ENTRIES && !this.store.has(key)) {
      for (const [candidate, value] of this.store) {
        if (value.resetAt <= now) this.store.delete(candidate);
        if (this.store.size < MAX_ENTRIES) break;
      }
      if (this.store.size >= MAX_ENTRIES) {
        return { allowed: false, remaining: 0, resetAt: new Date(now + 1000) };
      }
    }
    const entry = this.store.get(key);
    if (!entry || now > entry.resetAt) {
      this.store.set(key, { count: 1, resetAt: now + limit.windowMs });
      return { allowed: true, remaining: limit.maxRequests - 1, resetAt: new Date(now + limit.windowMs) };
    }
    if (entry.count >= limit.maxRequests) return { allowed: false, remaining: 0, resetAt: new Date(entry.resetAt) };
    entry.count++;
    return { allowed: true, remaining: limit.maxRequests - entry.count, resetAt: new Date(entry.resetAt) };
  }
}

