import { Injectable } from '@nestjs/common';
import { getIronSession, type IronSession } from 'iron-session';
import type { Request, Response } from 'express';
import { randomBytes } from 'crypto';

export interface SessionData {
  userId: string;
  email: string;
  role: 'customer' | 'admin' | 'support';
  emailVerified: boolean;
  accountVerified?: boolean;
  sessionVersion?: number;
}

export const SESSION_OPTIONS = {
  cookieName: 'liorandb_session',
  cookieOptions: {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax' as const,
    maxAge: 60 * 60 * 24 * 7,
    path: '/',
  },
};

const CSRF_TOKEN_PATTERN = /^[A-Fa-f0-9]{64}$/;
const SESSION_COOKIE_NAME = 'liorandb_session';
const SESSION_COOKIE_PATHS = ['/', '/api'];

function configuredCookieDomain(): string | undefined {
  return process.env.NODE_ENV === 'production' && process.env.SESSION_COOKIE_DOMAIN === '.liorandb.com'
    ? '.liorandb.com'
    : undefined;
}

function getSessionOptions() {
  const domain = configuredCookieDomain();
  return {
    ...SESSION_OPTIONS,
    password: process.env.AUTH_SECRET || '',
    cookieOptions: {
      ...SESSION_OPTIONS.cookieOptions,
      ...(domain ? { domain } : {}),
    },
  };
}

@Injectable()
export class SessionService {
  async getSession(req: Request, res: Response): Promise<IronSession<SessionData>> {
    const options = getSessionOptions();
    if (!options.password) throw new Error('AUTH_SECRET is not configured');
    return getIronSession<SessionData>(req, res, options);
  }

  async createFreshSession(req: Request, res: Response): Promise<IronSession<SessionData>> {
    const session = await this.getSession(req, res);
    // Remove every previous field before assigning the verified identity. This
    // prevents stale role/account fields from surviving an account switch.
    session.destroy();
    this.clearSessionCookieVariants(res);
    return session;
  }

  clearSessionCookieVariants(res: Response): void {
    const configuredDomain = configuredCookieDomain();
    for (const path of SESSION_COOKIE_PATHS) {
      res.clearCookie(SESSION_COOKIE_NAME, { path });
      if (configuredDomain) res.clearCookie(SESSION_COOKIE_NAME, { domain: configuredDomain, path });
      // Remove the known legacy domain cookie during the migration window.
      // This is intentionally limited to the authentication cookie and its
      // historical paths; unrelated browser state is never touched.
      if (configuredDomain !== '.liorandb.com') {
        res.clearCookie(SESSION_COOKIE_NAME, { domain: '.liorandb.com', path });
      }
    }
  }

  async getCurrentUser(req: Request, res: Response): Promise<SessionData | null> {
    try {
      const session = await this.getSession(req, res);
      if (!session.userId) return null;
      return {
        userId: session.userId,
        email: session.email,
        role: session.role,
        emailVerified: session.emailVerified,
        accountVerified: session.accountVerified,
        sessionVersion: session.sessionVersion,
      };
    } catch {
      return null;
    }
  }

  async clear(req: Request, res: Response): Promise<void> {
    const session = await this.getSession(req, res);
    session.destroy();
    this.clearSessionCookieVariants(res);
  }

  ensureCsrfToken(req: Request, res: Response): string {
    const existing = this.readCsrfCookie(req.headers.cookie || '');
    const token = existing && CSRF_TOKEN_PATTERN.test(existing) ? existing : randomBytes(32).toString('hex');
    const domain = configuredCookieDomain();
    res.cookie('liorandb_csrf', token, {
      httpOnly: false,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      ...(domain ? { domain } : {}),
    });
    return token;
  }

  private readCsrfCookie(cookieHeader: string): string | undefined {
    const match = cookieHeader.match(/(?:^|;\s*)liorandb_csrf=([^;]*)/);
    if (!match) return undefined;
    try {
      return decodeURIComponent(match[1]);
    } catch {
      return undefined;
    }
  }
}

