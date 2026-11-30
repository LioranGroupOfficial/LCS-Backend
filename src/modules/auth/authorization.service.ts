import { Injectable } from '@nestjs/common';
import { connectToDatabase, User } from '../../database';
import type { IUser, UserRole } from '../../database/models/User';
import { AccountVerificationRequiredError } from '../../common/errors';
import { SessionData } from './session.service';

export class AuthorizationError extends Error {
  constructor(message = 'Unauthorized') {
    super(message);
    this.name = 'AuthorizationError';
  }
}

export function isAccountVerified(
  user: Partial<IUser> | { role?: string; accountVerification?: { feePaid?: boolean }; accountRegistrationPaid?: boolean } | null | undefined,
): boolean {
  if (!user) return false;
  if (user.role === 'admin' || user.role === 'support') return true;
  return user.accountVerification?.feePaid === true || user.accountRegistrationPaid === true;
}

@Injectable()
export class AuthAuthorizationService {
  async requireUser(user: SessionData | null): Promise<SessionData> {
    if (!user) throw new AuthorizationError('Authentication required');
    return user;
  }

  async requireVerifiedUser(user: SessionData | null): Promise<SessionData> {
    const current = await this.requireUser(user);
    if (!current.emailVerified) throw new AuthorizationError('Email verification required');
    return current;
  }

  async requireAccountVerifiedUser(user: SessionData | null): Promise<SessionData> {
    const current = await this.requireVerifiedUser(user);
    if (current.role === 'customer') {
      await connectToDatabase();
      const dbUser = await User.findById(current.userId)
        .select('accountVerification accountRegistrationPaid role')
        .lean();
      if (!isAccountVerified(dbUser as unknown as IUser)) {
        throw new AccountVerificationRequiredError('Complete the account verification payment.');
      }
    }
    return current;
  }

  async requireRole(user: SessionData | null, role: UserRole): Promise<SessionData> {
    const current = await this.requireUser(user);
    if (current.role !== role) throw new AuthorizationError(`Requires role: ${role}`);
    return current;
  }

  async requireAnyRole(user: SessionData | null, roles: UserRole[]): Promise<SessionData> {
    const current = await this.requireUser(user);
    if (!roles.includes(current.role)) throw new AuthorizationError(`Requires one of roles: ${roles.join(', ')}`);
    return current;
  }
}

