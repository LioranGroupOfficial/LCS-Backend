import { Controller, Get, Param, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AccountVerifiedGuard } from '../../common/guards/auth.guards';
import { getSharedTenantLogicalDatabaseName } from '../../integrations/liorandb-admin/shared-hosting';
import { SharedHostingService } from './shared-hosting.service';

@Controller('api/customer/free-tier')
@UseGuards(AccountVerifiedGuard)
export class FreeTierController {
  constructor(private readonly sharedHosting: SharedHostingService) {}

  @Get()
  async get(@Req() req: Request) {
    const [snapshot, tenants] = await Promise.all([
      this.sharedHosting.getSnapshot(),
      this.sharedHosting.listOwned(req.authUser!.userId, true),
    ]);
    return {
      enabled: snapshot.status.enabled,
      availableSlots: snapshot.status.available_slots,
      maxTenants: snapshot.status.max_tenants,
      quotaBytes: snapshot.status.default_storage_quota_bytes,
      resources: snapshot.status.resources,
      hasAllocation: tenants.length > 0,
      databases: tenants.map(({ tenant, usage, database }) => {
        const safeUsage = usage ? (({ tenant_id: _tenantId, ...rest }) => rest)(usage) : undefined;
        return { databaseName: database?.databaseName || getSharedTenantLogicalDatabaseName(tenant), status: tenant.status, usage: safeUsage, database: database ? { ...database, connectionUri: undefined } : undefined };
      }),
      measuredAt: snapshot.measuredAt,
    };
  }

  @Post()
  async create(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    try {
      const result = await this.sharedHosting.provisionFree({
        ownerId: req.authUser!.userId,
        ownerEmail: req.authUser!.email,
        idempotencyKey: req.get('idempotency-key') || undefined,
      });
      if (!result.database) {
        res.status(202);
        return { success: true, code: 'DASHBOARD_RECORD_SYNC_PENDING' };
      }
      return { success: true, database: result.database, credentials: result.credentials };
    } catch (error) {
      const code = error instanceof Error ? error.message : 'SHARED_PROVISIONING_FAILED';
      const status = code === 'FREE_TIER_ALREADY_ALLOCATED' || code === 'SHARED_HOSTING_CAPACITY_EXHAUSTED' ? 409 : 502;
      res.status(status);
      return { success: false, code, error: code === 'SHARED_PROVISIONING_FAILED' ? 'The shared hosting control plane could not confirm provisioning.' : code };
    }
  }

  @Post(':tenantId/credentials')
  async rotate(@Req() req: Request, @Param('tenantId') tenantId: string) {
    return { success: true, credentials: await this.sharedHosting.rotateCredentials(req.authUser!.userId, tenantId) };
  }

  @Get(':tenantId/usage')
  async usage(@Req() req: Request, @Param('tenantId') tenantId: string, @Res({ passthrough: true }) res: Response) {
    res.setHeader('Cache-Control', 'no-store');
    const usage = await this.sharedHosting.getUsage(req.authUser!.userId, tenantId);
    return { usage, fetchedAt: new Date().toISOString() };
  }
}
