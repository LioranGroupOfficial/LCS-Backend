import { Body, Controller, Get, Param, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { connectToDatabase, Invoice } from '../../database';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard, SessionAuthGuard } from '../../common/guards/auth.guards';
import { BillingService } from '../billing/billing.service';
import { InvoicesService } from '../invoices/invoices.service';
import { MonthlyBillingJob } from '../../jobs/monthly-billing.job';
import { formatPaiseToRupees } from '../billing/plans';
import { pageResult, parsePageParams } from '../../common/http/pagination';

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
  async list(@Query() query: Record<string, string>) { await connectToDatabase(); const filter: any = {}; if (query.status) filter.status = query.status; if (query.customerId) filter.customerId = query.customerId; if (query.search) { const search = query.search.slice(0, 100).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); filter.$or = [{ invoiceNumber: { $regex: search } }, { customerName: { $regex: search } }, { customerEmail: { $regex: search } }]; } const page = parsePageParams(query, 100); const invoices = await Invoice.find(filter).select('_id invoiceNumber customerId customerName customerEmail billingPeriod issueDate dueDate totalPaise currency status paidAt createdAt updatedAt').sort({ createdAt: -1, _id: -1 }).skip(page.skip).limit(page.limit + 1).lean(); const result = pageResult(invoices, page); return { success: true, invoices: result.items, pagination: result.pagination }; }
  @Get('usage') async usage(@Query() query: Record<string, unknown>) { const page = parsePageParams(query, 100); const usage = await this.billing.getAllCustomersLiveUsage(new Date(), page); const result = pageResult(usage, page); return { success: true, usage: result.items, pagination: result.pagination }; }
  @Post('invoices/:id/mark-paid') async markPaid(@Param('id') id: string, @Req() req: Request, @Body() body: any) { return this.invoices.markPaid(id, req.authUser!.userId, body?.reference); }
  @Post('invoices/:id/void') async void(@Param('id') id: string, @Req() req: Request, @Body() body: any) { return this.invoices.voidInvoice(id, req.authUser!.userId, body?.reason); }
}
