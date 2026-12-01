# Route coverage manifest

The test harness discovers Nest controller decorators directly from `src/**/*.controller.ts`; it does not rely on the migration document. The audit found 25 controller classes and 99 registered method/path pairs. `test/e2e/route-coverage.e2e-spec.ts` exercises every discovered pair with a safe boundary request. `test/security/authorization-manifest.spec.ts` adds a per-route authorization metadata assertion.

## Registered routes

```text
GET     /
GET     /health/live
GET     /health/ready
POST    /api/cron/renewals
POST    /api/account-verification/create-order
POST    /api/account-verification/confirm
GET     /api/account-verification/status
POST    /api/admin/billing/generate
GET     /api/admin/billing/invoices
GET     /api/admin/billing/usage
POST    /api/admin/billing/invoices/:id/mark-paid
POST    /api/admin/billing/invoices/:id/void
GET     /api/admin/databases
GET     /api/admin/databases/:id
POST    /api/admin/databases/:id/backup
POST    /api/admin/databases/:id/restart
POST    /api/admin/databases/:id/suspend
POST    /api/admin/databases/:id/resume
POST    /api/admin/databases/:id/reset
POST    /api/admin/databases/:id/rotate-root
POST    /api/admin/databases/:id/terminate
GET     /api/admin/databases/:id/users
POST    /api/admin/databases/:id/users
DELETE  /api/admin/databases/:id/users/:username
PATCH   /api/admin/databases/:id/users/:username
POST    /api/admin/databases/:id/users/:username/reset-password
GET     /api/admin/hosting
GET     /api/admin/hosting/:id
POST    /api/admin/hosting/test
POST    /api/admin/hosting
PUT     /api/admin/hosting/:id
DELETE  /api/admin/hosting/:id
POST    /api/admin/hosting/:id/test
POST    /api/admin/hosting/:id/cleanup
POST    /api/admin/hosting/:id/purge
GET     /api/admin/instances
POST    /api/admin/instances/:id/suspend
POST    /api/admin/instances/:id/resume
POST    /api/admin/instances/:id/terminate
POST    /api/admin/instances/:id/reset
GET     /api/admin/shared-hosting
GET     /api/admin/shared-hosting/consistency
POST    /api/admin/shared-hosting
GET     /api/admin/shared-hosting/:tenantId
PATCH   /api/admin/shared-hosting/:tenantId
DELETE  /api/admin/shared-hosting/:tenantId
POST    /api/admin/shared-hosting/:tenantId/:action
GET     /api/auth/me
POST    /api/auth/signup
POST    /api/auth/login
POST    /api/auth/logout
POST    /api/auth/verify-email
POST    /api/auth/resend-otp
POST    /api/auth/forgot-password
POST    /api/auth/reset-password
POST    /api/system/database/reconnect
POST    /api/coupons/validate
GET     /api/admin/coupons
POST    /api/admin/coupons
PATCH   /api/admin/coupons/:id
DELETE  /api/admin/coupons/:id
POST    /api/customer/account/password
PATCH   /api/customer/account/profile
DELETE  /api/customer/account/delete
GET     /api/customer/dashboard/summary
POST    /api/customer/legal
GET     /api/instances
POST    /api/instances
GET     /api/instances/:id
DELETE  /api/instances/:id
POST    /api/instances/:id/retry-provisioning
POST    /api/instances/:id/credentials
GET     /api/instances/:id/users
POST    /api/instances/:id/users
DELETE  /api/instances/:id/users/:username
POST    /api/instances/:id/users/:username
POST    /api/instances/:id/studio-handoff
GET     /api/billing/estimate
GET     /api/invoices
GET     /api/invoices/:id
POST    /api/invoices/:id/checkout
POST    /api/invoices/:id/verify
GET     /api/customer/notifications
POST    /api/customer/notifications
GET     /api/customer/notifications/unread-count
GET     /api/customer/free-tier
POST    /api/customer/free-tier
POST    /api/customer/free-tier/:tenantId/credentials
GET     /api/customer/free-tier/:tenantId/usage
OPTIONS /api/studio/handoff
POST    /api/studio/handoff
GET     /api/customer/tickets
POST    /api/customer/tickets
POST    /api/customer/tickets/:id/messages
POST    /api/customer/tickets/:id/close
POST    /api/admin/support/:id/messages
POST    /api/admin/support/:id/status
POST    /api/admin/wallet/adjust
POST    /api/webhooks/razorpay
```

## Coverage status

All 99 discovered routes have an automated route-presence test and a route-level authorization metadata assertion. Full authenticated business-flow coverage remains blocked until disposable database, control-plane, SMTP, and payment doubles are wired to the corresponding service boundaries.
