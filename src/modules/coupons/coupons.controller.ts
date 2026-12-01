import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { connectToDatabase, Coupon } from '../../database';
import { createAuditLog } from '../../common/audit';
import { SessionAuthGuard, RolesGuard } from '../../common/guards/auth.guards';
import { Roles } from '../../common/decorators/roles.decorator';
import { CouponsService } from '../billing/coupons.service';
import { pageResult, parsePageParams } from '../../common/http/pagination';

@Controller('api/coupons')
@UseGuards(SessionAuthGuard)
export class CouponsController {
  constructor(private readonly coupons: CouponsService) {}
  @Post('validate')
  async validate(@Req() req: Request, @Body() body: any, @Res({ passthrough: true }) res: Response) { if (!body?.code) { res.status(400); return { error: 'Coupon code is required' }; } const result = await this.coupons.validateCoupon({ code: body.code, customerId: req.authUser!.userId, planId: body.planId, instanceId: body.instanceId }); if (!result.valid) { res.status(400); return { valid: false, error: result.error || 'Invalid coupon code' }; } return { valid: true, code: result.code, discountPercentage: result.discountPercentage }; }
}

@Controller('api/admin/coupons')
@UseGuards(SessionAuthGuard, RolesGuard)
@Roles('admin')
export class AdminCouponsController {
  @Get() async list(@Query() query: Record<string, unknown>) { await connectToDatabase(); const page = parsePageParams(query, 100); const coupons = await Coupon.find().sort({ createdAt: -1, _id: -1 }).skip(page.skip).limit(page.limit + 1).lean(); const result = pageResult(coupons, page); return { success: true, coupons: result.items, pagination: result.pagination }; }
  @Post() async create(@Req() req: Request, @Body() body: any, @Res({ passthrough: true }) res: Response) {
    const code = String(body?.code || '').trim().toUpperCase(); if (!/^[A-Z0-9_-]{2,30}$/.test(code)) return this.fail(res, 400, { error: 'Coupon code must be 2-30 uppercase alphanumeric characters or dashes/underscores' });
    const discount = parseInt(body?.discountPercentage, 10); if (!Number.isInteger(discount) || discount < 1 || discount > 100) return this.fail(res, 400, { error: 'Discount percentage must be an integer between 1 and 100' });
    const scope = String(body?.scope || 'ALL').toUpperCase(); if (!['ALL', 'PLAN', 'CUSTOMER', 'INSTANCE'].includes(scope)) return this.fail(res, 400, { error: 'Scope must be one of: ALL, PLAN, CUSTOMER, INSTANCE' });
    await connectToDatabase(); if (await Coupon.findOne({ code })) return this.fail(res, 400, { error: `Coupon with code "${code}" already exists` });
    const coupon = await Coupon.create({ code, discountPercentage: discount, enabled: true, scope, planIds: Array.isArray(body?.planIds) ? body.planIds : undefined, customerId: body?.customerId || undefined, instanceId: body?.instanceId || undefined, expiresAt: body?.expiresAt ? new Date(body.expiresAt) : undefined, maxRedemptions: body?.maxRedemptions ? parseInt(body.maxRedemptions, 10) : undefined, redemptionCount: 0, createdBy: req.authUser!.userId });
    await createAuditLog({ userId: req.authUser!.userId, action: 'COUPON_CREATED', entityType: 'COUPON', entityId: coupon._id.toString(), metadata: { code, discountPercentage: discount, scope } }); return { success: true, coupon };
  }
  @Patch(':id') async update(@Req() req: Request, @Param('id') id: string, @Body() body: any, @Res({ passthrough: true }) res: Response) { await connectToDatabase(); const coupon = await Coupon.findById(id); if (!coupon) return this.fail(res, 404, { error: 'Coupon not found' }); if (typeof body?.enabled === 'boolean') coupon.enabled = body.enabled; if (typeof body?.maxRedemptions === 'number' || body?.maxRedemptions === null) coupon.maxRedemptions = body.maxRedemptions || undefined; if (body?.expiresAt !== undefined) coupon.expiresAt = body.expiresAt ? new Date(body.expiresAt) : undefined; await coupon.save(); await createAuditLog({ userId: req.authUser!.userId, action: 'COUPON_UPDATED', entityType: 'COUPON', entityId: id, metadata: { code: coupon.code, enabled: coupon.enabled } }); return { success: true, coupon }; }
  @Delete(':id') async remove(@Req() req: Request, @Param('id') id: string, @Res({ passthrough: true }) res: Response) { await connectToDatabase(); const coupon = await Coupon.findByIdAndDelete(id); if (!coupon) return this.fail(res, 404, { error: 'Coupon not found' }); await createAuditLog({ userId: req.authUser!.userId, action: 'COUPON_DELETED', entityType: 'COUPON', entityId: id, metadata: { code: coupon.code } }); return { success: true, message: 'Coupon deleted successfully' }; }
  private fail<T>(res: Response, status: number, body: T) { res.status(status); return body; }
}
