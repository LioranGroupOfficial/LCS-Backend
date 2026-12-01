import { Controller, Get, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AccountVerifiedGuard } from '../../common/guards/auth.guards';
import { CustomerDashboardService } from './customer-dashboard.service';

@Controller('api/customer/dashboard')
@UseGuards(AccountVerifiedGuard)
export class CustomerDashboardController {
  constructor(private readonly dashboard: CustomerDashboardService) {}

  @Get('summary')
  async summary(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    // This response is user-specific and must never enter a shared cache.
    res.setHeader('Cache-Control', 'private, no-store');
    return {
      success: true,
      summary: await this.dashboard.getSummary(req.authUser!.userId),
    };
  }
}
