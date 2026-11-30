import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { CommonModule } from '../../common/common.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { BillingService } from './billing.service';
import { CouponsService } from './coupons.service';
import { WalletService } from './wallet.service';

@Module({
  imports: [DatabaseModule, CommonModule, NotificationsModule],
  providers: [BillingService, CouponsService, WalletService],
  exports: [BillingService, CouponsService, WalletService],
})
export class BillingModule {}

