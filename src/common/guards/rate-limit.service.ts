import { Injectable, OnModuleDestroy } from '@nestjs/common';

type RateLimitEntry = { count: number; resetAt: number };
type RateLimitResult = { allowed: boolean; remaining: number; resetAt: Date };
const MAX_ENTRIES = 10_000;

const LIMITS: Record<string, { maxRequests: number; windowMs: number }> = {
  global: { maxRequests: 120, windowMs: 60 * 1000 },
  login: { maxRequests: 10, windowMs: 15 * 60 * 1000 },
  signup: { maxRequests: 5, windowMs: 60 * 60 * 1000 },
  verify_otp: { maxRequests: 5, windowMs: 15 * 60 * 1000 },
  resend_otp: { maxRequests: 3, windowMs: 10 * 60 * 1000 },
  forgot_password: { maxRequests: 5, windowMs: 60 * 60 * 1000 },
  reset_password: { maxRequests: 5, windowMs: 15 * 60 * 1000 },
  database_reconnect: { maxRequests: 10, windowMs: 60 * 1000 },
  studio_exchange: { maxRequests: 10, windowMs: 60 * 1000 },
  create_order: { maxRequests: 10, windowMs: 15 * 60 * 1000 },
  ticket_create: { maxRequests: 5, windowMs: 60 * 60 * 1000 },
};

@Injectable()
export class RateLimitService implements OnModuleDestroy {
  private readonly store = new Map<string, RateLimitEntry>();
  private readonly cleanupTimer: ReturnType<typeof setInterval>;

  constructor() {
    // A periodic sweep prevents expired identities from occupying capacity
    // when traffic stops before the map reaches its hard limit.
    this.cleanupTimer = setInterval(() => this.cleanupExpired(), 60 * 1000);
    this.cleanupTimer.unref?.();
  }

  check(action: string, identifier: string): RateLimitResult {
    const limit = LIMITS[action];
    if (!limit) return { allowed: true, remaining: 999, resetAt: new Date() };
    const now = Date.now();
    const key = `${action}:${identifier}`;
    if (this.store.size >= MAX_ENTRIES && !this.store.has(key)) {
      this.cleanupExpired(now);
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

  onModuleDestroy(): void {
    clearInterval(this.cleanupTimer);
    this.store.clear();
  }

  private cleanupExpired(now = Date.now()): void {
    for (const [key, entry] of this.store) {
      if (entry.resetAt <= now) this.store.delete(key);
    }
  }
}

