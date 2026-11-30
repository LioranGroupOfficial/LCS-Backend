import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { CommonModule } from '../../common/common.module';
import { EmailIntegrationModule } from '../../integrations/email/email.module';
import { AuthAuthorizationService } from './authorization.service';
import { PasswordService } from './password.service';
import { SessionService } from './session.service';

@Module({
  imports: [DatabaseModule, CommonModule, EmailIntegrationModule],
  providers: [AuthAuthorizationService, PasswordService, SessionService],
  exports: [AuthAuthorizationService, PasswordService, SessionService],
})
export class AuthModule {}

