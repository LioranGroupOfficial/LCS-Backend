import { Body, Controller, Get, Param, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { connectToDatabase, Invoice } from '../../database';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard, SessionAuthGuard } from '../../common/guards/auth.guards';
import { BillingService } from '../billing/billing.service';
import { InvoicesService } from '../invoices/invoices.service';
import { MonthlyBillingJob } from '../../jobs/monthly-billing.job';
import { formatPaiseToRupees } from '../billing/plans';

@Controller('api/admin/billing')
@UseGuards(SessionAuthGuard, RolesGuard)
@Roles('admin')
export class AdminBillingController {
  constructor(private readonly billing: BillingService, private readonly invoices: InvoicesService, private readonly monthly: MonthlyBillingJob) {}

  @Post('generate')
  async generate(@Body() body: any, @Res({ passthrough: true }) res: Response) {
    const result = await this.monthly.process(body || {});
    if (body?.customerId && result.invoicesGenerated === 0) {
      res.status(400);
      if (result.skippedBelowMinimumCount > 0) { const skipped = result.skippedBelowMinimum[0]; return { error: `Invoice generation rejected: Accrued unbilled usage (${formatPaiseToRupees(skipped?.amountPaise || 0)}) is below the ₹5.00 minimum threshold.`, result }; }
      return { error: 'No unbilled usage found for this customer in the selected period (or already billed).', result };
    }
    const skipped = result.skippedBelowMinimumCount > 0 ? `, skipped ${result.skippedBelowMinimumCount} below ₹5 min` : '';
    return { success: true, result, message: `Generated ${result.invoicesGenerated} invoices (${formatPaiseToRupees(result.totalAmountPaise)})${skipped}, marked ${result.overdueInvoicesCount} overdue.` };
  }

  @Get('invoices')
  async list(@Query() query: Record<string, string>) { await connectToDatabase(); const filter: any = {}; if (query.status) filter.status = query.status; if (query.customerId) filter.customerId = query.customerId; if (query.search) filter.$or = [{ invoiceNumber: { $regex: query.search.slice(0, 100), $options: 'i' } }, { customerName: { $regex: query.search.slice(0, 100), $options: 'i' } }, { customerEmail: { $regex: query.search.slice(0, 100), $options: 'i' } }]; return { success: true, invoices: await Invoice.find(filter).sort({ createdAt: -1 }).limit(500).lean() }; }
  @Get('usage') async usage() { return { success: true, usage: await this.billing.getAllCustomersLiveUsage() }; }
  @Post('invoices/:id/mark-paid') async markPaid(@Param('id') id: string, @Req() req: Request, @Body() body: any) { return this.invoices.markPaid(id, req.authUser!.userId, body?.reference); }
  @Post('invoices/:id/void') async void(@Param('id') id: string, @Req() req: Request, @Body() body: any) { return this.invoices.voidInvoice(id, req.authUser!.userId, body?.reason); }
}
