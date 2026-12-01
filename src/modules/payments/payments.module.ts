import { Module } from '@nestjs/common';
import { PaymentsService } from './payments.service';
import { AccountVerificationPaymentService } from './account-verification-payment.service';
@Module({ providers: [PaymentsService, AccountVerificationPaymentService], exports: [PaymentsService, AccountVerificationPaymentService] })
export class PaymentsModule {}
