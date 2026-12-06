import { Body, Controller, Delete, Patch, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { connectToDatabase, BillingInterval, EmailVerification, Invoice, ManagedDatabase, Notification, PasswordReset, Payment, PolicyAcceptance, Subscription, SupportTicket, TicketMessage, User } from '../../database';
import { createAuditLog } from '../../common/audit';
import { getZodErrorMessage, ChangePasswordSchema } from '../../common/validation/schemas';
import { formatPaiseToRupees } from '../billing/plans';
import { getCustomerMonthEstimate } from '../billing/billing.service';
import { hashPassword, verifyPassword } from '../auth/password.service';
import { sendEmail, passwordChangedTemplate } from '../../integrations/email';
import { SessionService } from '../auth/session.service';
import { SessionAuthGuard, VerifiedEmailGuard } from '../../common/guards/auth.guards';

const ProfileSchema = z.object({ fullName: z.string().min(2).max(100).optional(), company: z.string().max(200).optional(), phone: z.string().max(30).optional(), country: z.string().max(100).optional() });

@Controller('api/customer/account')
export class CustomerAccountController {
  constructor(private readonly sessions: SessionService) {}

  @Post('password')
  @UseGuards(SessionAuthGuard)
  async password(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Body() body: unknown) {
    const parsed = ChangePasswordSchema.safeParse(body);
    if (!parsed.success) return this.status(res, 400, { error: getZodErrorMessage(parsed.error) });
    await connectToDatabase();
    const user = await User.findById(req.authUser!.userId);
    if (!user) return this.status(res, 404, { error: 'User not found.' });
    if (!(await verifyPassword(user.passwordHash, parsed.data.currentPassword))) return this.status(res, 400, { error: 'Current password is incorrect.' });
    await User.findByIdAndUpdate(user._id, { $set: { passwordHash: await hashPassword(parsed.data.newPassword) }, $inc: { sessionVersion: 1 } });
    await createAuditLog({ actorId: user._id.toString(), actorRole: user.role, action: 'PASSWORD_CHANGED', entityType: 'User', entityId: user._id.toString() });
    await sendEmail({ to: user.email, subject: 'Your LioranDB password was changed', html: passwordChangedTemplate() });
    return { success: true, message: 'Password updated successfully.' };
  }

  @Patch('profile')
  @UseGuards(SessionAuthGuard)
  async profile(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Body() body: unknown) {
    const parsed = ProfileSchema.safeParse(body);
    if (!parsed.success) return this.status(res, 400, { error: getZodErrorMessage(parsed.error) });
    const updateData: Record<string, string | undefined> = {};
    for (const key of ['fullName', 'company', 'phone', 'country'] as const) if (parsed.data[key] !== undefined) updateData[`profile.${key}`] = parsed.data[key];
    await connectToDatabase();
    await User.findByIdAndUpdate(req.authUser!.userId, { $set: updateData });
    await createAuditLog({ actorId: req.authUser!.userId, actorRole: req.authUser!.role, action: 'ADMIN_ACTION', entityType: 'User', entityId: req.authUser!.userId, metadata: { action: 'UPDATE_PROFILE' } });
    return { success: true };
  }

  @Delete('delete')
  @UseGuards(VerifiedEmailGuard)
  async delete(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const userId = req.authUser!.userId;
    await connectToDatabase();
    const active = await ManagedDatabase.find({ $or: [{ userId }, { customerId: userId }], status: { $nin: ['TERMINATED', 'DELETED', 'FAILED'] } }).lean();
    if (active.length) return this.status(res, 400, { error: `Account deletion blocked: You have ${active.length} active database instance(s) running (${active.map((db) => db.name).join(', ')}). You must terminate all databases before deleting your account.`, activeDatabasesCount: active.length });
    const unpaid = await Invoice.find({ customerId: userId, status: { $in: ['OPEN', 'OVERDUE'] } }).lean();
    const unpaidPaise = unpaid.reduce((sum, invoice) => sum + (invoice.totalPaise || 0), 0);
    if (unpaid.length) return this.status(res, 400, { error: `Account deletion blocked: You have ${unpaid.length} unpaid invoice(s) totaling ${formatPaiseToRupees(unpaidPaise)}. Please settle all outstanding invoices before deleting your account.`, unpaidCount: unpaid.length, unpaidPaise });
    const estimate = await getCustomerMonthEstimate(userId);
    if (estimate.totalEstimatedPaise > 0) return this.status(res, 400, { error: `Account deletion blocked: You have ${formatPaiseToRupees(estimate.totalEstimatedPaise)} in unbilled database runtime usage. Please settle all usage before deleting your account.`, unbilledAccruedPaise: estimate.totalEstimatedPaise });
    const pending = await Payment.find({ userId, status: { $in: ['PENDING', 'SUBMITTED'] } }).lean();
    if (pending.length) return this.status(res, 400, { error: `Account deletion blocked: You have ${pending.length} payment(s) currently being processed. Please wait for settlement before deleting your account.` });
    await createAuditLog({ userId, action: 'ACCOUNT_DELETED', entityType: 'User', entityId: userId, metadata: { email: req.authUser!.email, reason: 'User requested permanent account deletion' } });
    const tickets = await SupportTicket.find({ userId }).select('_id').lean();
    const ticketIds = tickets.map((ticket) => ticket._id);
    if (ticketIds.length) await TicketMessage.deleteMany({ ticketId: { $in: ticketIds } });
    await SupportTicket.deleteMany({ userId });
    await ManagedDatabase.deleteMany({ $or: [{ userId }, { customerId: userId }] });
    await BillingInterval.deleteMany({ customerId: userId });
    await Subscription.deleteMany({ userId });
    await Invoice.deleteMany({ customerId: userId });
    await Payment.deleteMany({ userId });
    await PolicyAcceptance.deleteMany({ userId });
    await Notification.deleteMany({ userId });
    await EmailVerification.deleteMany({ userId });
    await PasswordReset.deleteMany({ userId });
    await User.findByIdAndDelete(userId);
    await this.sessions.revokeCurrentSession(req, res, 'account_deleted');
    return { success: true, message: 'Account and associated data have been permanently removed from the database.' };
  }

  private status<T>(res: Response, code: number, body: T) { res.status(code); return body; }
}

