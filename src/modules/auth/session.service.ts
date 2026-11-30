import { Injectable } from '@nestjs/common';
import { getIronSession, type IronSession } from 'iron-session';
import type { Request, Response } from 'express';

export interface SessionData {
  userId: string;
  email: string;
  role: 'customer' | 'admin' | 'support';
  emailVerified: boolean;
  accountVerified?: boolean;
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

function getSessionOptions() {
  return { ...SESSION_OPTIONS, password: process.env.AUTH_SECRET || '' };
}

@Injectable()
export class SessionService {
  async getSession(req: Request, res: Response): Promise<IronSession<SessionData>> {
    const options = getSessionOptions();
    if (!options.password) throw new Error('AUTH_SECRET is not configured');
    return getIronSession<SessionData>(req, res, options);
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
      };
    } catch {
      return null;
    }
  }

  async clear(req: Request, res: Response): Promise<void> {
    const session = await this.getSession(req, res);
    session.destroy();
  }
}

