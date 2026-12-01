import { Injectable } from '@nestjs/common';
import { connectToDatabase, User, Invoice, ManagedDatabase, IManagedDatabase } from '../database';
import {
  getPreviousMonthPeriod,
  getCurrentMonthPeriod,
  generateMonthlyInvoice,
  calculateInstanceUsage,
  MIN_INVOICE_AMOUNT_PAISE,
  BillingPeriod,
} from '../modules/billing/billing.service';
import { createNotification } from '../modules/notifications/notifications.service';
import { sendEmail, invoiceGeneratedTemplate } from '../integrations/email';
import { formatPaiseToRupees } from '../modules/billing/plans';
import { RenewalLeaseService } from './renewal-lease.service';

export interface BillingCycleOptions {
  periodType?: 'CURRENT_MONTH' | 'PREVIOUS_MONTH' | 'ALL_UNBILLED' | 'CUSTOM';
  customerId?: string;
  startDate?: string | Date;
  endDate?: string | Date;
  forceGenerate?: boolean;
}

export interface GeneratedInvoiceSummary {
  _id: string;
  invoiceNumber: string;
  customerId: string;
  customerName: string;
  customerEmail: string;
  totalPaise: number;
  totalRupees: number;
}

export interface MonthlyBillingResult {
  invoicesGenerated: number;
  totalAmountPaise: number;
  invoices: GeneratedInvoiceSummary[];
  skippedBelowMinimumCount: number;
  skippedBelowMinimum: Array<{
    customerId: string;
    customerName: string;
    amountPaise: number;
  }>;
  overdueInvoicesCount: number;
  errors: Array<{ customerId: string; error: string }>;
}

/**
 * Scheduled cron or manual admin execution to generate usage-based monthly invoices for customers.
 * Rejects and skips any invoices with accrued usage below ₹5 (500 paise).
 */
export async function processMonthlyBillingInvoices(
  options: BillingCycleOptions = {}
): Promise<MonthlyBillingResult> {
  await connectToDatabase();
  const now = new Date();

  // Determine billing period based on options
  let period: BillingPeriod;
  if (options.periodType === 'CURRENT_MONTH') {
    const current = getCurrentMonthPeriod(now);
    period = { start: current.start, end: now };
  } else if (options.periodType === 'ALL_UNBILLED') {
    period = { start: new Date('2020-01-01T00:00:00Z'), end: now };
  } else if (options.periodType === 'CUSTOM' && options.startDate && options.endDate) {
    period = {
      start: new Date(options.startDate),
      end: new Date(options.endDate),
    };
  } else {
    // Default to previous calendar month
    period = getPreviousMonthPeriod(now);
  }

  const result: MonthlyBillingResult = {
    invoicesGenerated: 0,
    totalAmountPaise: 0,
    invoices: [],
    skippedBelowMinimumCount: 0,
    skippedBelowMinimum: [],
    overdueInvoicesCount: 0,
    errors: [],
  };

  // 1. Fetch targeted customers or all active customers
  const customerQuery: Record<string, unknown> = { role: 'customer' };
  if (options.customerId) {
    customerQuery._id = options.customerId;
  }

  const customerBatchSize = 100;
  let customerOffset = 0;
  while (true) {
    const customers = await User.find(customerQuery)
      .select('_id email profile')
      .sort({ _id: 1 })
      .skip(customerOffset)
      .limit(customerBatchSize)
      .lean();
    if (customers.length === 0) break;

    for (const customer of customers) {
    try {
      // Check if invoice already generated for this customer & exact period unless forceGenerate is enabled
      // Billing is idempotent by customer and exact period. The legacy
      // forceGenerate flag is intentionally ignored so an admin retry cannot
      // create a second charge for the same usage window.
      const existing = await Invoice.findOne({
        customerId: customer._id,
        'billingPeriod.start': period.start,
        'billingPeriod.end': period.end,
      });
      if (existing) {
        continue;
      }

      const invoice = await generateMonthlyInvoice(customer._id, period);
      if (invoice) {
        result.invoicesGenerated++;
        result.totalAmountPaise += invoice.totalPaise;
        result.invoices.push({
          _id: invoice._id.toString(),
          invoiceNumber: invoice.invoiceNumber,
          customerId: invoice.customerId.toString(),
          customerName: invoice.customerName,
          customerEmail: invoice.customerEmail,
          totalPaise: invoice.totalPaise,
          totalRupees: invoice.totalPaise / 100,
        });

        await createNotification({
          userId: customer._id.toString(),
          type: 'PAYMENT_DUE',
          title: 'Monthly Usage Invoice Generated',
          body: `Your invoice ${invoice.invoiceNumber} for ${formatPaiseToRupees(
            invoice.totalPaise
          )} has been generated. Due date: ${new Date(invoice.dueDate).toLocaleDateString('en-IN')}.`,
          link: `/billing`,
        });

        try {
          await sendEmail({
            to: customer.email,
            subject: `LioranDB Usage Invoice: ${invoice.invoiceNumber}`,
            html: invoiceGeneratedTemplate({
              customerName: invoice.customerName,
              invoiceNumber: invoice.invoiceNumber,
              amountFormatted: formatPaiseToRupees(invoice.totalPaise),
              dueDateFormatted: new Date(invoice.dueDate).toLocaleDateString('en-IN'),
            }),
          });
        } catch {
          // Email dispatch is best-effort
        }
      } else {
        // Check if customer had active usage that was rejected because it fell below ₹5 (500 paise)
        const instances = await ManagedDatabase.find({
          $and: [
            { $or: [{ customerId: customer._id }, { userId: customer._id }] },
            { billingStartedAt: { $exists: true, $ne: null, $lte: period.end } },
            { $or: [{ billingStoppedAt: { $exists: false } }, { billingStoppedAt: null }, { billingStoppedAt: { $gte: period.start } }] },
          ],
        }).lean();

        let totalAccruedPaise = 0;
        for (const inst of instances) {
          const calc = calculateInstanceUsage(inst as unknown as IManagedDatabase, period, period.end);
          totalAccruedPaise += calc.totalPaise;
        }

        if (totalAccruedPaise > 0 && totalAccruedPaise < MIN_INVOICE_AMOUNT_PAISE) {
          result.skippedBelowMinimumCount++;
          result.skippedBelowMinimum.push({
            customerId: customer._id.toString(),
            customerName: customer.profile?.fullName || customer.email.split('@')[0],
            amountPaise: totalAccruedPaise,
          });
        }
      }
    } catch (err: unknown) {
      result.errors.push({ customerId: customer._id.toString(), error: 'Billing generation failed for this customer.' });
    }
    }
    if (customers.length < customerBatchSize) break;
    customerOffset += customerBatchSize;
  }

  // 2. Mark past-due OPEN invoices as OVERDUE
  const overdueInvoices = await Invoice.find({
    status: 'OPEN',
    dueDate: { $lt: now },
  }).limit(1000);

  for (const inv of overdueInvoices) {
    inv.status = 'OVERDUE';
    await inv.save();
    result.overdueInvoicesCount++;
  }

  return result;
}

@Injectable()
export class MonthlyBillingJob {
  constructor(private readonly lease: RenewalLeaseService) {}
  process(options: BillingCycleOptions = {}) {
    return processMonthlyBillingInvoices(options);
  }
  async processCron() {
    const owner = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    if (!await this.lease.acquire('monthly-renewals', owner, 30 * 60 * 1000)) throw new Error('RENEWAL_JOB_ALREADY_RUNNING');
    try { return await processMonthlyBillingInvoices(); } finally { await this.lease.release('monthly-renewals', owner); }
  }
}

