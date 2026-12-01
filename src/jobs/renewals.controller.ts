import { Body, Controller, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { MonthlyBillingJob } from './monthly-billing.job';
import { timingSafeEqual } from 'node:crypto';

@Controller('api/cron/renewals')
export class RenewalsController {
  constructor(private readonly monthly: MonthlyBillingJob) {}
  @Post()
  async run(@Req() req: Request, @Body() body: any, @Res() res: Response) {
    const secret = process.env.CRON_SECRET?.trim();
    const auth = req.get('authorization') || '';
    const expected = secret ? `Bearer ${secret}` : '';
    const matches = Boolean(secret) && auth.length === expected.length && timingSafeEqual(Buffer.from(auth), Buffer.from(expected));
    if (!matches) return res.status(secret ? 401 : 503).json({ error: 'Unauthorized' });
    try { return res.json({ success: true, timestamp: new Date().toISOString(), result: await this.monthly.processCron() }); }
    catch (error) { if (error instanceof Error && error.message === 'RENEWAL_JOB_ALREADY_RUNNING') return res.status(409).json({ error: 'Renewal processing is already running.' }); return res.status(500).json({ error: 'Monthly billing processing failed' }); }
  }
}
