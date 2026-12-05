import { Body, Controller, Get, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { connectToDatabase, PolicyAcceptance, PolicyDocument, User } from '../../database';
import { createAuditLog } from '../../common/audit';
import { createNotification } from '../notifications/notifications.service';
import { sendEmail, termsCompletedTemplate } from '../../integrations/email';
import { VerifiedEmailGuard } from '../../common/guards/auth.guards';

@Controller('api/customer/legal')
@UseGuards(VerifiedEmailGuard)
export class CustomerLegalController {
  @Get()
  async list(@Req() req: Request) {
    await connectToDatabase();
    const policies = await PolicyDocument.find({ active: true }).sort({ slug: 1 }).lean<any[]>();
    const accepted = await PolicyAcceptance.find({ userId: req.authUser!.userId }).select('policySlug policyVersion acceptedAt').lean<any[]>();
    const acceptedKeys = new Set(accepted.map((item) => `${item.policySlug}:${item.policyVersion}`));
    return { policies: policies.map((policy) => ({ id: String(policy._id), slug: policy.slug, title: policy.title, version: policy.version, content: policy.content, accepted: acceptedKeys.has(`${policy.slug}:${policy.version}`) })) };
  }

  @Post()
  async accept(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Body() body: unknown) {
    const userId = req.authUser!.userId;
    await connectToDatabase();
    const user = await User.findById(userId);
    if (!user) return this.status(res, 404, { error: 'User not found.' });
    const policyIds = (body as { policyIds?: unknown })?.policyIds;
    if (!Array.isArray(policyIds) || policyIds.length === 0 || policyIds.length > 20 || policyIds.some((id) => typeof id !== 'string' || id.length > 128) || new Set(policyIds).size !== policyIds.length) return this.status(res, 400, { error: 'Policy IDs are required and must be unique.' });
    const policies = await PolicyDocument.find({ _id: { $in: policyIds }, active: true });
    if (policies.length !== policyIds.length) return this.status(res, 400, { error: 'One or more policies are invalid or no longer active.' });
    const ip = req.get('x-forwarded-for')?.split(',')[0]?.trim();
    const userAgent = req.get('user-agent') || undefined;
    const now = new Date();
    await Promise.all(policies.map((policy) => PolicyAcceptance.create({ userId: user._id, policyId: policy._id, policySlug: policy.slug, policyVersion: policy.version, acceptedAt: now, ip, userAgent })));
    await Promise.all(policies.map((policy) => createAuditLog({ userId, action: 'POLICY_ACCEPTED', entityType: 'POLICY', entityId: policy._id.toString(), metadata: { slug: policy.slug, version: policy.version }, ip, userAgent })));
    await createNotification({ userId, type: 'TERMS_REQUIRED', title: 'Agreements accepted', body: 'You have accepted the required service agreements.', link: '/dashboard' });
    await sendEmail({ to: user.email, subject: 'Agreements accepted — LioranDB', html: termsCompletedTemplate(user.profile?.fullName || user.email) });
    return { success: true };
  }

  private status<T>(res: Response, code: number, body: T) { res.status(code); return body; }
}

