import { MiddlewareConsumer, Module, RequestMethod } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import { ConfigModule } from '@nestjs/config';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import configuration from './config/configuration';
import { validateEnvironment } from './config/env.validation';
import { DatabaseModule } from './database/database.module';
import { CommonModule } from './common/common.module';
import { correlationIdMiddleware } from './common/http/correlation-id.middleware';
import { securityHeadersMiddleware } from './common/http/security-headers.middleware';
import { GlobalRateLimitMiddleware } from './common/http/global-rate-limit.middleware';
import { RequestPerformanceMiddleware } from './common/http/request-performance.middleware';
import { HealthModule } from './health/health.module';
import { AuthModule } from './modules/auth/auth.module';
import { BillingModule } from './modules/billing/billing.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { PoliciesModule } from './modules/policies/policies.module';
import { JobsModule } from './jobs/jobs.module';
import { AccountVerificationModule } from './modules/account-verification/account-verification.module';
import { CustomersModule } from './modules/customers/customers.module';
import { CsrfInterceptor } from './common/interceptors/csrf.interceptor';
import { AuthExceptionFilter } from './common/filters/auth-exception.filter';
import { InstancesModule } from './modules/instances/instances.module';
import { AdminModule } from './modules/admin/admin.module';
import { ControlPlaneModule } from './modules/control-plane/control-plane.module';
import { InvoicesModule } from './modules/invoices/invoices.module';
import { CouponsModule } from './modules/coupons/coupons.module';
import { WalletModule } from './modules/wallet/wallet.module';
import { SupportModule } from './modules/support/support.module';
import { StudioModule } from './modules/studio/studio.module';
import { WebhooksModule } from './modules/webhooks/webhooks.module';
import { PaymentsModule } from './modules/payments/payments.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      // Never let an automated test accidentally inherit developer or deployment
      // credentials from .env.local. Tests opt into the disposable .env.test file.
      envFilePath: process.env.NODE_ENV === 'test' ? ['.env.test'] : ['.env.local', '.env'],
      load: [configuration],
      validate: validateEnvironment,
    }),
    DatabaseModule,
    CommonModule,
    AuthModule,
    BillingModule,
    NotificationsModule,
    PoliciesModule,
    JobsModule,
    AccountVerificationModule,
    CustomersModule,
    HealthModule,
    ControlPlaneModule,
    InstancesModule,
    AdminModule,
    InvoicesModule,
    CouponsModule,
    WalletModule,
    SupportModule,
    StudioModule,
    WebhooksModule,
    PaymentsModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    { provide: APP_INTERCEPTOR, useClass: CsrfInterceptor },
    { provide: APP_FILTER, useClass: AuthExceptionFilter },
  ],
})
export class AppModule {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply(correlationIdMiddleware, securityHeadersMiddleware, GlobalRateLimitMiddleware, RequestPerformanceMiddleware)
      .forRoutes({ path: '*', method: RequestMethod.ALL });
  }
}
