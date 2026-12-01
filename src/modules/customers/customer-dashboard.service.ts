import { Injectable } from '@nestjs/common';
import { connectToDatabase, Invoice, ManagedDatabase } from '../../database';
import type { IManagedDatabase } from '../../database/models/ManagedDatabase';
import { getPlan } from '../billing/plans';
import { BillingService } from '../billing/billing.service';
import { getSharedRecordLogicalDatabaseName } from '../../integrations/liorandb-admin/shared-hosting';

const CUSTOMER_INSTANCE_SCOPE = (userId: string) => ({
  $or: [{ customerId: userId }, { userId }],
  // Preserve the existing /api/instances contract used by the dashboard.
  status: { $ne: 'TERMINATED' },
});

export interface CustomerDashboardSummary {
  instanceCounts: {
    total: number;
    active: number;
    backups: number;
  };
  outstandingInvoices: {
    count: number;
    totalPaise: number;
  };
  billingEstimate: Awaited<ReturnType<BillingService['getCustomerMonthEstimate']>>;
  recentInstances: Array<{
    id: string;
    name: string;
    status: string;
    type?: string;
    planId: string;
    planName: string;
    hourlyRatePaise: number;
    host: string;
    port: number;
    databaseName: string;
    backupEnabled: boolean;
    createdAt: string;
  }>;
}

@Injectable()
export class CustomerDashboardService {
  constructor(private readonly billing: BillingService) {}

  async getSummary(userId: string): Promise<CustomerDashboardSummary> {
    await connectToDatabase();

    const instanceScope = CUSTOMER_INSTANCE_SCOPE(userId);
    const invoiceScope = {
      customerId: userId,
      status: { $in: ['OPEN', 'OVERDUE'] },
    };

    const [totalInstances, activeInstances, backupInstances, recentInstances, invoiceTotals, billingEstimate] = await Promise.all([
      ManagedDatabase.countDocuments(instanceScope),
      ManagedDatabase.countDocuments({ ...instanceScope, status: { $in: ['ACTIVE', 'RUNNING'] } }),
      ManagedDatabase.countDocuments({ ...instanceScope, backupEnabled: true }),
      ManagedDatabase.find(instanceScope)
        .sort({ createdAt: -1 })
        .limit(6)
        .select('_id name status type planId planName hourlyRatePaise host port databaseName sharedLogicalDatabaseName backupEnabled createdAt')
        .lean(),
      Invoice.aggregate<{ _id: null; count: number; totalPaise: number }>([
        { $match: invoiceScope },
        { $group: { _id: null, count: { $sum: 1 }, totalPaise: { $sum: '$totalPaise' } } },
      ]),
      this.billing.getCustomerMonthEstimate(userId),
    ]);

    const invoiceSummary = invoiceTotals[0] || { count: 0, totalPaise: 0 };

    return {
      instanceCounts: {
        total: totalInstances,
        active: activeInstances,
        backups: backupInstances,
      },
      outstandingInvoices: {
        count: Number(invoiceSummary.count || 0),
        totalPaise: Number(invoiceSummary.totalPaise || 0),
      },
      billingEstimate,
      recentInstances: recentInstances.map((instance) => this.toRecentInstance(instance as IManagedDatabase)),
    };
  }

  private toRecentInstance(instance: IManagedDatabase): CustomerDashboardSummary['recentInstances'][number] {
    const plan = getPlan(instance.planId);
    const shared = instance.planId === 'free' || instance.type === 'shared';
    const databaseName = shared
      ? getSharedRecordLogicalDatabaseName(instance)
      : instance.databaseName;

    return {
      id: instance._id.toString(),
      name: instance.name,
      status: instance.status,
      type: instance.type,
      planId: instance.planId,
      planName: instance.planName || plan?.name || instance.planId,
      hourlyRatePaise: instance.hourlyRatePaise || plan?.hourlyRatePaise || 100,
      host: instance.host,
      port: instance.port,
      databaseName,
      backupEnabled: Boolean(instance.backupEnabled),
      createdAt: instance.createdAt ? new Date(instance.createdAt).toISOString() : new Date().toISOString(),
    };
  }
}
