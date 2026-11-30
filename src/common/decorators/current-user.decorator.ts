import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { SessionData } from '../../modules/auth/session.service';

export const CurrentUser = createParamDecorator(
  (_data: unknown, context: ExecutionContext): SessionData => {
    return context.switchToHttp().getRequest().authUser;
  },
);

