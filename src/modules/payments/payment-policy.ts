export const ACCOUNT_VERIFICATION_AMOUNT_PAISE = 3000;
export const ACCOUNT_VERIFICATION_CURRENCY = 'INR' as const;
export const ACCOUNT_VERIFICATION_AMOUNT_RUPEES = ACCOUNT_VERIFICATION_AMOUNT_PAISE / 100;

export interface RazorpayPaymentLike {
  id?: string;
  order_id?: string;
  amount?: number;
  currency?: string;
  status?: string;
  captured?: boolean;
}

export function isCapturedAccountVerificationPayment(
  payment: RazorpayPaymentLike | null | undefined,
  orderId: string,
): boolean {
  return Boolean(
    payment &&
      payment.id &&
      payment.order_id === orderId &&
      Number.isInteger(payment.amount) &&
      payment.amount === ACCOUNT_VERIFICATION_AMOUNT_PAISE &&
      payment.currency === ACCOUNT_VERIFICATION_CURRENCY &&
      payment.status === 'captured' &&
      payment.captured !== false,
  );
}

export function isCapturedPayment(
  payment: RazorpayPaymentLike | null | undefined,
  orderId: string,
  amountPaise: number,
  currency: string,
): boolean {
  return Boolean(
    payment &&
      payment.id &&
      payment.order_id === orderId &&
      Number.isInteger(payment.amount) &&
      payment.amount === amountPaise &&
      payment.currency === currency &&
      payment.status === 'captured' &&
      payment.captured !== false,
  );
}

export function isAuthoritativeAccountVerificationRecord(payment: {
  type?: string;
  amountPaise?: number;
  currency?: string;
} | null | undefined): boolean {
  return Boolean(
    payment?.type === 'account_verification' &&
      payment.amountPaise === ACCOUNT_VERIFICATION_AMOUNT_PAISE &&
      payment.currency === ACCOUNT_VERIFICATION_CURRENCY,
  );
}
