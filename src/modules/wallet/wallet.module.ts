import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { BillingModule } from '../billing/billing.module';
import { WalletController } from './wallet.controller';
@Module({ imports: [AuthModule, BillingModule], controllers: [WalletController] })
export class WalletModule {}
