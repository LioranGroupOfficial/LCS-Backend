import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { CommonModule } from '../../common/common.module';
import { EmailIntegrationModule } from '../../integrations/email/email.module';
import { AuthAuthorizationService } from './authorization.service';
import { PasswordService } from './password.service';
import { SessionService } from './session.service';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { SessionAuthGuard, VerifiedEmailGuard, AccountVerifiedGuard, RolesGuard } from '../../common/guards/auth.guards';
import { RateLimitService } from '../../common/guards/rate-limit.service';

@Module({
  imports: [DatabaseModule, CommonModule, EmailIntegrationModule],
  controllers: [AuthController],
  providers: [AuthAuthorizationService, PasswordService, SessionService, AuthService, SessionAuthGuard, VerifiedEmailGuard, AccountVerifiedGuard, RolesGuard, RateLimitService],
  exports: [AuthAuthorizationService, PasswordService, SessionService, AuthService, SessionAuthGuard, VerifiedEmailGuard, AccountVerifiedGuard, RolesGuard, RateLimitService],
})
export class AuthModule {}

