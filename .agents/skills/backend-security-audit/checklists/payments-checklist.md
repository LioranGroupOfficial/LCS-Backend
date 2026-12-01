# Payments & Business-Logic Checklist

Use this when the app takes money. Payment flaws are high-severity: they cause direct financial loss and are trivially exploitable if the server trusts the client.

## Price integrity (never trust the client)
- [ ] Server computes the total independently from trusted data (DB prices), not from a client-sent amount
- [ ] Quantity is validated (positive integer, within stock limits)
- [ ] Discounts/coupons are validated and applied server-side (not accepted from the request body)
- [ ] Taxes/fees computed server-side
- [ ] Currency is fixed/validated server-side (no client-chosen currency to dodge price)
- [ ] Cannot submit a **negative** amount, quantity, or discount

## Webhooks
- [ ] Payment webhook verifies the provider **signature** (Stripe `Stripe-Signature`, Razorpay HMAC, etc.)
- [ ] Webhook uses the raw request body for signature verification (not parsed/re-serialized)
- [ ] Webhook endpoint is idempotent (same event twice ≠ double fulfillment)
- [ ] Webhook secret is in env, server-side only

## Access gating
- [ ] Paid features unlocked only after **server-verified** payment/subscription status
- [ ] Entitlement is re-checked server-side on each access, not cached client-side or in a client-editable token
- [ ] Subscription expiry/cancellation actually revokes access

## Order / charge integrity
- [ ] Order creation is idempotent (no double order from a double click / retry)
- [ ] Charge amount matches the order the server recorded
- [ ] Refund/partial-refund paths can't be abused for over-refund
- [ ] Payment status transitions are validated (can't jump to "paid" without a real charge)

## Business-logic abuse
- [ ] Discount/coupon **stacking** is limited (can't apply the same or many coupons infinitely)
- [ ] Coupons are single-use / usage-capped where intended
- [ ] Free trials can't be restarted repeatedly (per user/device/payment method, not just per email)
- [ ] Referral/promo systems can't be self-referred or looped for infinite credit
- [ ] Wallet/credit balances can't go negative or be spent twice (race conditions)

## Race conditions
- [ ] Concurrent requests can't double-spend credits, double-redeem coupons, or oversell stock (DB transaction / row lock / atomic update)

## Secrets
- [ ] Only the payment provider's **publishable** key is client-side; **secret** key server-side only
- [ ] Webhook signing secret server-side only

## Fix & verify
- [ ] Moved all price/total math server-side
- [ ] Added/verified webhook signature verification
- [ ] Closed the specific abuse vectors found (negative amounts, stacking, trial restart, self-referral)
- [ ] Added idempotency where charges/orders could double
- [ ] Re-tested: tampered price/qty/discount in the request → rejected; unsigned webhook → rejected
- [ ] `typecheck` / `lint` / `test` pass
- [ ] Recommended a human review (real money = high stakes)
