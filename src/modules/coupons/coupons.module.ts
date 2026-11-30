import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { BillingModule } from '../billing/billing.module';
import { CouponsController, AdminCouponsController } from './coupons.controller';
@Module({ imports: [AuthModule, BillingModule], controllers: [CouponsController, AdminCouponsController] })
export class CouponsModule {}
