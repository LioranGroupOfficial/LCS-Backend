import { Body, Controller, Get, Param, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { connectToDatabase, Invoice } from '../../database';
import { AccountVerifiedGuard } from '../../common/guards/auth.guards';
import { InvoicesService } from './invoices.service';
import { BillingService } from '../billing/billing.service';
import { pageResult, parsePageParams } from '../../common/http/pagination';

@Controller('api')
@UseGuards(AccountVerifiedGuard)
export class InvoicesController {
  constructor(private readonly invoices: InvoicesService, private readonly billing: BillingService) {}

  @Get('billing/estimate') async estimate(@Req() req: Request) { return { success: true, estimate: await this.billing.getCustomerMonthEstimate(req.authUser!.userId) }; }
  @Get('invoices') async list(@Req() req: Request, @Query() query: Record<string, unknown>) { await connectToDatabase(); const page = parsePageParams(query, 100); const invoices = await Invoice.find({ customerId: req.authUser!.userId }).select('_id invoiceNumber status totalPaise currency dueDate paidAt createdAt lineItems').sort({ createdAt: -1, _id: -1 }).skip(page.skip).limit(page.limit + 1).lean(); const result = pageResult(invoices, page); return { success: true, invoices: result.items, pagination: result.pagination }; }
  @Get('invoices/:id') async get(@Req() req: Request, @Param('id') id: string, @Res({ passthrough: true }) res: Response) { await connectToDatabase(); const query: any = { _id: id }; if (req.authUser!.role !== 'admin') query.customerId = req.authUser!.userId; const invoice = await Invoice.findOne(query).lean(); if (!invoice) { res.status(404); return { error: 'Invoice not found' }; } return { success: true, invoice }; }
  @Post('invoices/:id/checkout') async checkout(@Req() req: Request, @Param('id') id: string) { return this.invoices.createCheckoutOrder(id, req.authUser!.userId, req.authUser!.role === 'admin'); }
  @Post('invoices/:id/verify') async verify(@Req() req: Request, @Param('id') id: string, @Body() body: any) { return this.invoices.verifyCheckoutPayment(id, req.authUser!.userId, req.authUser!.role === 'admin', body || {}); }
}
