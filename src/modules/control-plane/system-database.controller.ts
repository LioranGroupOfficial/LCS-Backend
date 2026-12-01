import { Controller, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { reconnectToDatabase } from '../../database';
import { RateLimitService } from '../../common/guards/rate-limit.service';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard, SessionAuthGuard } from '../../common/guards/auth.guards';

@Controller('api/system/database')
@UseGuards(SessionAuthGuard, RolesGuard)
@Roles('admin')
export class SystemDatabaseController {
  constructor(private readonly rateLimit: RateLimitService) {}

  @Post('reconnect')
  async reconnect(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const origin = req.get('origin');
    const expected = `${req.protocol}://${req.get('host')}`;
    if (origin && origin !== expected) { res.status(403); return { error: 'Origin not allowed' }; }
    const limited = this.rateLimit.check('database_reconnect', req.ip || 'unknown');
    if (!limited.allowed) { res.status(429); return { error: 'Too many reconnect attempts' }; }
    try { await reconnectToDatabase(); return { success: true, message: 'Database connection restored' }; }
    catch { res.status(503); return { success: false, error: 'Database connection could not be restored' }; }
  }
}
