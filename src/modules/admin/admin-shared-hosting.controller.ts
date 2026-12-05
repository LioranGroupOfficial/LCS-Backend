import { Body, Controller, Delete, Get, Param, Patch, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { createAuditLog } from '../../common/audit';
import { connectToDatabase, User } from '../../database';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard, SessionAuthGuard } from '../../common/guards/auth.guards';
import { CreateTenantInputSchema, PatchTenantInputSchema } from '../../integrations/liorandb-admin/tenant-types';
import { SharedHostingService } from '../shared-hosting/shared-hosting.service';
import { LioranDBNotFoundError } from '../../integrations/liorandb-admin/errors';

@Controller('api/admin/shared-hosting')
@UseGuards(SessionAuthGuard, RolesGuard)
@Roles('admin')
export class AdminSharedHostingController {
  constructor(private readonly sharedHosting: SharedHostingService) {}

  @Get()
  async list(@Res({ passthrough: true }) res: Response) {
    res.setHeader('Cache-Control', 'private, no-store');
    try {
      const tenants = typeof (this.sharedHosting as any).listStoredTenantMetadata === 'function'
        ? await this.sharedHosting.listStoredTenantMetadata()
        : [];
      let snapshot: Awaited<ReturnType<SharedHostingService['getSnapshot']>> | null = null;
      try { snapshot = await this.sharedHosting.getSnapshot(); }
      catch (error) {
        if (error instanceof LioranDBNotFoundError && error.requestId === 'shared-hosting-node') throw error;
        /* live data-plane state is optional */
      }
      return { success: true, configured: true, snapshot, tenants };
    } catch (error) {
      // An installation may legitimately have no shared node yet. Keep that
      // state explicit and non-sensitive for the admin UI; do not fabricate
      // infrastructure or turn it into an internal server error.
      if (error instanceof LioranDBNotFoundError && error.requestId === 'shared-hosting-node') {
        return { success: true, configured: false, snapshot: null, tenants: [] };
      }
      throw error;
    }
  }
  @Get('consistency')
  async consistency(@Res({ passthrough: true }) res: Response) { res.setHeader('Cache-Control', 'no-store'); return { success: true, consistency: await this.sharedHosting.inspectConsistency() }; }

  @Post()
  async create(@Body() body: unknown, @Res({ passthrough: true }) res: Response, @Req() req: Request) {
    const parsed = CreateTenantInputSchema.safeParse(body); if (!parsed.success) return this.fail(res, 400, { error: 'Invalid tenant payload' });
    await connectToDatabase();
    if (!await User.exists({ _id: parsed.data.external_owner_id })) return this.fail(res, 404, { error: 'Customer account not found.' });
    const result = await this.sharedHosting.provisionFree({ ownerId: parsed.data.external_owner_id, ownerEmail: parsed.data.external_owner_id, idempotencyKey: req.get('idempotency-key') || undefined });
    res.status(201); await createAuditLog({ actorId: req.authUser!.userId, actorRole: 'admin', action: 'DATABASE_PROVISIONED', entityType: 'SharedTenant', entityId: result.tenant?.tenant_id || result.database?.id });
    return { success: true, ...result };
  }

  @Get(':tenantId') async get(@Param('tenantId') id: string) { const context = await this.sharedHosting.getContext(); return { tenant: await context.client.getSharedTenant(id) }; }
  @Patch(':tenantId')
  async patch(@Param('tenantId') id: string, @Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const parsed = PatchTenantInputSchema.safeParse(body); if (!parsed.success) return this.fail(res, 400, { error: 'Invalid tenant payload' });
    const result = await this.sharedHosting.adminAction(req.authUser!.userId, id, 'quota', parsed.data.storage_quota_bytes);
    return { success: true, ...result };
  }
  @Delete(':tenantId') action(@Param('tenantId') id: string, @Req() req: Request) { return this.sharedHosting.adminAction(req.authUser!.userId, id, 'delete').then((result) => ({ success: true, ...result })); }
  @Post(':tenantId/:action')
  async actionPost(@Param('tenantId') id: string, @Param('action') action: string, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    if (!['suspend', 'resume', 'reset', 'rotate'].includes(action)) return this.fail(res, 400, { error: 'Unsupported tenant action' });
    return { success: true, ...(await this.sharedHosting.adminAction(req.authUser!.userId, id, action as 'suspend' | 'resume' | 'reset' | 'rotate')) };
  }
  private fail<T>(res: Response, status: number, body: T) { res.status(status); return body; }
}
