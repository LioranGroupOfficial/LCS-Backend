import { Injectable } from '@nestjs/common';
import type { Request, Response } from 'express';
import { createHash, randomBytes } from 'node:crypto';
import { jwtVerify, SignJWT, errors as JoseErrors } from 'jose';
import { AppError } from '../../common/errors';
import { connectToDatabase, AuthSession, User } from '../../database';

export interface SessionData {
  userId: string; email: string; role: 'customer' | 'admin' | 'support';
  emailVerified: boolean; accountVerified?: boolean; sessionVersion?: number; sessionId?: string;
}

/**
 * Build the public authenticated-user projection from the same database
 * record for login, refresh, guards, and /auth/me. Keeping this projection in
 * one place prevents verification flags from drifting between endpoints.
 */
export function toSessionData(user: any, sessionId?: string): SessionData {
  return {
    userId: user._id.toString(),
    email: user.email,
    role: user.role,
    emailVerified: user.emailVerified === true,
    accountVerified:
      user.role === 'admin' ||
      user.role === 'support' ||
      user.accountVerification?.feePaid === true ||
      user.accountRegistrationPaid === true,
    sessionVersion: user.sessionVersion ?? 0,
    sessionId,
  };
}

const ACCESS_COOKIE = 'liorandb_access';
const REFRESH_COOKIE = 'liorandb_refresh';
const LEGACY_COOKIE = 'liorandb_session';
const CSRF_COOKIE = 'liorandb_csrf';
const ACCESS_ISSUER = 'api.liorandb.com';
const ACCESS_AUDIENCE = 'app.liorandb.com';
const ACCESS_TTL_DEFAULT = 86400;
const REFRESH_TTL_DEFAULT = 604800;
const CSRF_TOKEN_PATTERN = /^[A-Fa-f0-9]{64}$/;

function ttl(name: string, fallback: number): number {
  const value = Number(process.env[name] || fallback);
  return Number.isInteger(value) && value > 0 ? value : fallback;
}
function cookieSecure(): boolean { return process.env.NODE_ENV === 'production'; }
function secretKey(): Uint8Array {
  const secret = process.env.AUTH_SECRET || '';
  if (secret.length < 32) throw new Error('AUTH_SECRET is not configured');
  return new TextEncoder().encode(secret);
}
function hashToken(token: string): string { return createHash('sha256').update(token).digest('hex'); }
function readCookie(req: Request, name: string): string | undefined {
  const match = (req.headers.cookie || '').match(new RegExp(`(?:^|;\\s*)${name}=([^;]*)`));
  return match ? decodeURIComponent(match[1]) : undefined;
}
@Injectable()
export class SessionService {
  async createSession(user: any, req: Request, res: Response, ip?: string, userAgent?: string): Promise<SessionData> {
    await connectToDatabase();
    await this.revokeCurrentSession(req, res, 'replaced_by_login');
    const now = new Date();
    const refreshToken = randomBytes(48).toString('base64url');
    const sessionId = randomBytes(24).toString('hex');
    const tokenFamilyId = randomBytes(24).toString('hex');
    const expiresAt = new Date(now.getTime() + ttl('AUTH_REFRESH_TOKEN_TTL_SECONDS', REFRESH_TTL_DEFAULT) * 1000);
    await AuthSession.create({ sessionId, userId: user._id.toString(), tokenFamilyId, refreshTokenHash: hashToken(refreshToken), createdAt: now, updatedAt: now, expiresAt, lastUsedAt: now, ip, userAgent });
    const data = toSessionData(user, sessionId);
    this.setAccessCookie(res, await this.signAccessToken(data));
    this.setRefreshCookie(res, refreshToken, expiresAt);
    return data;
  }

  async refresh(req: Request, res: Response): Promise<SessionData> {
    await connectToDatabase();
    const refreshToken = readCookie(req, REFRESH_COOKIE);
    if (!refreshToken) throw new AppError('Refresh session required.', 401, 'REFRESH_TOKEN_INVALID');
    const now = new Date();
    const hash = hashToken(refreshToken);
    const session = await AuthSession.findOne({ refreshTokenHash: hash, revokedAt: { $exists: false }, expiresAt: { $gt: now } }).lean();
    if (!session) {
      const historical = await AuthSession.findOne({ refreshTokenHash: hash }).lean();
      if (historical?.revokedAt) throw new AppError('Refresh session is revoked.', 401, 'SESSION_REVOKED');
      if (historical && historical.expiresAt <= now) throw new AppError('Refresh session has expired.', 401, 'REFRESH_TOKEN_EXPIRED');
      const sessionId = this.readAccessSessionId(req);
      if (sessionId || hash) {
        const associated = sessionId
          ? await AuthSession.findOne({ sessionId }).lean()
          : await AuthSession.findOne({ previousRefreshTokenHash: hash }).lean();
        if (associated?.previousRefreshTokenHash === hash && associated.previousRefreshTokenExpiresAt && associated.previousRefreshTokenExpiresAt > now) throw new AppError('Refresh is already being processed; retry through the client single-flight.', 409, 'REFRESH_IN_PROGRESS');
        if (associated?.tokenFamilyId) await AuthSession.updateMany({ tokenFamilyId: associated.tokenFamilyId, revokedAt: { $exists: false } }, { $set: { revokedAt: now, revocationReason: 'refresh_token_reuse' } });
      }
      throw new AppError('Refresh session is invalid or expired.', 401, 'REFRESH_TOKEN_REUSED');
    }
    const user = await User.findById(session.userId).select('_id email role emailVerified isActive accountVerification accountRegistrationPaid sessionVersion').lean();
    if (!user || user.isActive === false) {
      await AuthSession.updateOne({ sessionId: session.sessionId }, { $set: { revokedAt: now, revocationReason: 'account_disabled' } });
      throw new AppError('Account is unavailable.', 401, 'SESSION_REVOKED');
    }
    const nextRefresh = randomBytes(48).toString('base64url');
    const rotated = await AuthSession.updateOne({ sessionId: session.sessionId, refreshTokenHash: hash, revokedAt: { $exists: false }, expiresAt: { $gt: now } }, { $set: { refreshTokenHash: hashToken(nextRefresh), previousRefreshTokenHash: hash, previousRefreshTokenExpiresAt: new Date(now.getTime() + 10000), updatedAt: now, lastUsedAt: now } });
    if (rotated.matchedCount !== 1) throw new AppError('Refresh is already being processed; retry through the client single-flight.', 409, 'REFRESH_IN_PROGRESS');
    const data = toSessionData(user, session.sessionId);
    this.setAccessCookie(res, await this.signAccessToken(data));
    this.setRefreshCookie(res, nextRefresh, session.expiresAt);
    await this.cleanupExpiredSessions();
    return data;
  }

  async getCurrentUser(req: Request, _res: Response): Promise<SessionData | null> {
    const token = readCookie(req, ACCESS_COOKIE);
    if (!token) return null;
    let claims: any;
    try { claims = (await jwtVerify(token, secretKey(), { issuer: ACCESS_ISSUER, audience: ACCESS_AUDIENCE })).payload; }
    catch (error) {
      if (error instanceof JoseErrors.JWTExpired) throw new AppError('Access token expired.', 401, 'ACCESS_TOKEN_EXPIRED');
      throw new AppError('Access token invalid.', 401, 'ACCESS_TOKEN_INVALID');
    }
    const userId = typeof claims.sub === 'string' ? claims.sub : undefined;
    const sessionId = typeof claims.jti === 'string' ? claims.jti : undefined;
    if (!userId || !sessionId) throw new AppError('Access token invalid.', 401, 'ACCESS_TOKEN_INVALID');
    await connectToDatabase();
    const [session, user] = await Promise.all([
      AuthSession.findOne({ sessionId, userId, revokedAt: { $exists: false }, expiresAt: { $gt: new Date() } }).lean(),
      User.findById(userId).select('_id email role emailVerified isActive accountVerification accountRegistrationPaid sessionVersion').lean(),
    ]);
    if (!session || !user || user.isActive === false || (claims.ver !== undefined && claims.ver !== (user.sessionVersion ?? 0))) throw new AppError('Session is revoked.', 401, 'SESSION_REVOKED');
    return toSessionData(user, sessionId);
  }

  async revokeCurrentSession(req: Request, res: Response, reason = 'logout'): Promise<void> {
    const sessionId = this.readAccessSessionId(req);
    const refreshToken = readCookie(req, REFRESH_COOKIE);
    const now = new Date();
    if (sessionId) await AuthSession.updateOne({ sessionId, revokedAt: { $exists: false } }, { $set: { revokedAt: now, revocationReason: reason } });
    if (refreshToken) await AuthSession.updateOne({ refreshTokenHash: hashToken(refreshToken), revokedAt: { $exists: false } }, { $set: { revokedAt: now, revocationReason: reason } });
    this.clearCookies(res);
  }

  async updateCurrentAccess(req: Request, res: Response): Promise<void> {
    const user = await this.getCurrentUser(req, res);
    if (!user) return;
    const fresh = await User.findById(user.userId).select('_id email role emailVerified isActive accountVerification accountRegistrationPaid sessionVersion').lean();
    if (fresh) this.setAccessCookie(res, await this.signAccessToken(toSessionData(fresh, user.sessionId)));
  }

  ensureCsrfToken(req: Request, res: Response): string {
    const existing = readCookie(req, CSRF_COOKIE);
    const token = existing && CSRF_TOKEN_PATTERN.test(existing) ? existing : randomBytes(32).toString('hex');
    res.cookie(CSRF_COOKIE, token, { httpOnly: false, secure: cookieSecure(), sameSite: 'lax', path: '/' });
    return token;
  }
  clearSessionCookieVariants(res: Response): void { this.clearCookies(res); }

  private async signAccessToken(data: SessionData): Promise<string> {
    return new SignJWT({ role: data.role, emailVerified: data.emailVerified, ver: data.sessionVersion ?? 0 }).setProtectedHeader({ alg: 'HS256', typ: 'JWT' }).setIssuer(ACCESS_ISSUER).setAudience(ACCESS_AUDIENCE).setSubject(data.userId).setJti(data.sessionId || '').setIssuedAt().setExpirationTime(`${ttl('AUTH_ACCESS_TOKEN_TTL_SECONDS', ACCESS_TTL_DEFAULT)}s`).sign(secretKey());
  }
  private readAccessSessionId(req: Request): string | undefined {
    const token = readCookie(req, ACCESS_COOKIE);
    if (!token) return undefined;
    try { return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).jti; } catch { return undefined; }
  }
  private setAccessCookie(res: Response, token: string): void { res.cookie(ACCESS_COOKIE, token, { httpOnly: true, secure: cookieSecure(), sameSite: 'lax', path: '/', maxAge: ttl('AUTH_ACCESS_TOKEN_TTL_SECONDS', ACCESS_TTL_DEFAULT) * 1000 }); }
  private setRefreshCookie(res: Response, token: string, expiresAt: Date): void { res.cookie(REFRESH_COOKIE, token, { httpOnly: true, secure: cookieSecure(), sameSite: 'lax', path: '/api/auth', expires: expiresAt }); }
  private clearCookies(res: Response): void { for (const name of [ACCESS_COOKIE, REFRESH_COOKIE, LEGACY_COOKIE]) for (const options of [{ path: '/' }, { path: '/api/auth' }, { domain: '.liorandb.com', path: '/' }, { domain: '.liorandb.com', path: '/api' }]) res.clearCookie(name, options); }
  private async cleanupExpiredSessions(): Promise<void> { const expired = await AuthSession.find({ expiresAt: { $lt: new Date() } }).select('sessionId').limit(100).lean(); for (const session of expired) await AuthSession.deleteOne({ sessionId: session.sessionId }); }
}
