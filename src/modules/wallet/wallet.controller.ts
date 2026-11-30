import { Body, Controller, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard, SessionAuthGuard } from '../../common/guards/auth.guards';
import { WalletService } from '../billing/wallet.service';
import { createAuditLog } from '../../common/audit';

@Controller('api/admin/wallet')
@UseGuards(SessionAuthGuard, RolesGuard)
@Roles('admin')
export class WalletController {
  constructor(private readonly wallet: WalletService) {}
  @Post('adjust')
  async adjust(@Req() req: Request, @Body() body: any, @Res({ passthrough: true }) res: Response) {
    if (!body?.targetUserId || typeof body?.reason !== 'string' || body.reason.trim().length < 3) { res.status(400); return { error: 'Target user ID and a valid reason (min 3 characters) are required.' }; }
    const amountPaise = typeof body.amountPaise === 'number' ? Math.round(body.amountPaise) : typeof body.amountRupees === 'number' ? Math.round(body.amountRupees * 100) : 0;
    if (amountPaise <= 0) { res.status(400); return { error: 'Adjustment amount must be a positive number.' }; }
    const result = await this.wallet.adminAdjustWallet({ adminUserId: req.authUser!.userId, targetUserId: body.targetUserId, amountPaise, isCredit: Boolean(body.isCredit), reason: body.reason });
    await createAuditLog({ actorId: req.authUser!.userId, actorRole: 'admin', action: 'ADMIN_ACTION', entityType: 'Wallet', entityId: result.wallet._id.toString(), metadata: { targetUserId: body.targetUserId, amountPaise, isCredit: Boolean(body.isCredit), reason: body.reason.trim() } });
    return { success: true, newBalancePaise: result.wallet.balancePaise, newBalanceRupees: result.wallet.balancePaise / 100, transactionId: result.transaction._id.toString(), message: 'Admin wallet adjustment recorded successfully.' };
  }
}
