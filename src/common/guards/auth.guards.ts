import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import { connectToDatabase, User } from '../../database';
import type { UserRole } from '../../database/models/User';
import { AccountVerificationRequiredError } from '../errors';
import { isAccountVerified } from '../../modules/auth/authorization.service';
import { SessionService, SessionData } from '../../modules/auth/session.service';
import { ROLES_KEY } from '../decorators/roles.decorator';

declare global {
  namespace Express {
    interface Request { authUser?: SessionData; }
  }
}

@Injectable()
export class SessionAuthGuard implements CanActivate {
  constructor(private readonly sessions: SessionService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();
    const session = await this.sessions.getCurrentUser(req, res);
    if (!session?.userId) {
      throw new UnauthorizedException({ error: 'Authentication required', code: 'AUTHENTICATION_REQUIRED' });
    }
    await connectToDatabase();
    // Projection preserves the historical lookup contract while preventing
    // password/profile fields from being hydrated for every authenticated request.
    // Equivalent unprojected form: const user = await User.findById(session.userId).lean()
    const user = await User.findById(session.userId)
      .select('_id email role emailVerified isActive sessionVersion accountVerification accountRegistrationPaid')
      .lean();
    if (!user || user.isActive === false || session.role !== user.role || (session.sessionVersion ?? 0) !== (user.sessionVersion ?? 0)) {
      throw new UnauthorizedException({ error: 'Authentication required', code: 'AUTHENTICATION_REQUIRED' });
    }
    req.authUser = {
      userId: user._id.toString(),
      email: user.email,
      role: user.role,
      emailVerified: user.emailVerified,
      accountVerified: isAccountVerified(user),
    };
    return true;
  }
}

@Injectable()
export class VerifiedEmailGuard implements CanActivate {
  constructor(private readonly sessionGuard: SessionAuthGuard) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    await this.sessionGuard.canActivate(context);
    const user = context.switchToHttp().getRequest<Request>().authUser;
    if (!user?.emailVerified) {
      throw new ForbiddenException({ error: 'Email verification required', code: 'EMAIL_VERIFICATION_REQUIRED' });
    }
    return true;
  }
}

@Injectable()
export class AccountVerifiedGuard implements CanActivate {
  constructor(private readonly verifiedGuard: VerifiedEmailGuard) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    await this.verifiedGuard.canActivate(context);
    const user = context.switchToHttp().getRequest<Request>().authUser;
    if (user?.role === 'customer' && user.accountVerified !== true) {
      throw new AccountVerificationRequiredError();
    }
    return true;
  }
}

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const roles = this.reflector.getAllAndOverride<UserRole[]>(ROLES_KEY, [context.getHandler(), context.getClass()]);
    const request = context.switchToHttp().getRequest<Request>();
    if (!roles || roles.length === 0) {
      // Administrative/system controllers must fail closed if a developer
      // forgets to declare role metadata next to RolesGuard.
      if (request.path.startsWith('/api/admin/') || request.path.startsWith('/api/system/')) {
        throw new ForbiddenException({ error: 'Access denied', code: 'FORBIDDEN' });
      }
      return true;
    }
    const user = request.authUser;
    if (!user || !roles.includes(user.role)) {
      throw new ForbiddenException({ error: 'Access denied', code: 'FORBIDDEN' });
    }
    return true;
  }
}

