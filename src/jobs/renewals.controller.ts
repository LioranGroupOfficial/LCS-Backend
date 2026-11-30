import { Body, Controller, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { MonthlyBillingJob } from './monthly-billing.job';

@Controller('api/cron/renewals')
export class RenewalsController {
  constructor(private readonly monthly: MonthlyBillingJob) {}
  @Post()
  async run(@Req() req: Request, @Body() body: any, @Res() res: Response) {
    const secret = process.env.CRON_SECRET || process.env.AUTH_SECRET; const auth = req.get('authorization'); if (secret && auth !== `Bearer ${secret}`) return res.status(401).json({ error: 'Unauthorized' });
    try { return res.json({ success: true, timestamp: new Date().toISOString(), result: await this.monthly.processCron() }); }
    catch (error) { if (error instanceof Error && error.message === 'RENEWAL_JOB_ALREADY_RUNNING') return res.status(409).json({ error: 'Renewal processing is already running.' }); return res.status(500).json({ error: error instanceof Error ? error.message : 'Monthly billing processing failed' }); }
  }
}
