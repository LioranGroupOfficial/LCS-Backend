import { Injectable } from '@nestjs/common';
import { createRazorpayOrder, fetchRazorpayOrderPayments, fetchRazorpayPayment, verifyRazorpaySignature, verifyWebhookSignature } from '../../integrations/razorpay';

@Injectable()
export class PaymentsService {
  createOrder(params: Parameters<typeof createRazorpayOrder>[0]) { return createRazorpayOrder(params); }
  fetchPayment(paymentId: string) { return fetchRazorpayPayment(paymentId); }
  fetchOrderPayments(orderId: string) { return fetchRazorpayOrderPayments(orderId); }
  verifyCheckoutSignature(orderId: string, paymentId: string, signature: string) { return verifyRazorpaySignature(orderId, paymentId, signature); }
  verifyWebhook(rawBody: string, signature: string) { return verifyWebhookSignature(rawBody, signature); }
}
