import { Body, Controller, Get, Param, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { connectToDatabase, ManagedDatabase, User } from '../../database';
import { createAuditLog } from '../../common/audit';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard, SessionAuthGuard } from '../../common/guards/auth.guards';
import { ControlPlaneService } from '../control-plane/control-plane.service';
import { ProvisioningService } from '../provisioning/provisioning.service';
import { pageResult, parsePageParams } from '../../common/http/pagination';

@Controller('api/admin/instances')
@UseGuards(SessionAuthGuard, RolesGuard)
@Roles('admin')
export class AdminInstancesController {
  constructor(private readonly controlPlane: ControlPlaneService, private readonly provisioning: ProvisioningService) {}

  @Get()
  async list(@Query() query: Record<string, unknown>) {
    await connectToDatabase();
    const page = parsePageParams(query, 100);
    const instances = await ManagedDatabase.find().select('_id customerId name host port status planId planName hourlyRatePaise backupEnabled billingStartedAt billingStoppedAt createdAt updatedAt').sort({ createdAt: -1, _id: -1 }).skip(page.skip).limit(page.limit + 1).lean<any[]>();
    const customerIds = Array.from(new Set(instances.map((instance) => instance.customerId?.toString()).filter(Boolean)));
    const customers = customerIds.length ? await User.find({ _id: { $in: customerIds } }).select('_id email profile').limit(customerIds.length).lean<any[]>() : [];
    const customerById = new Map(customers.map((customer) => [customer._id.toString(), customer]));
    const result = pageResult(instances, page);
    return { success: true, instances: result.items.map((instance) => ({ ...instance, customerId: instance.customerId ? customerById.get(instance.customerId.toString()) || instance.customerId : null })), pagination: result.pagination };
  }

  @Post(':id/suspend')
  suspend(@Param('id') id: string, @Req() req: Request, @Res({ passthrough: true }) res: Response) { return this.mutate(id, req, res, 'suspend'); }
  @Post(':id/resume')
  resume(@Param('id') id: string, @Req() req: Request, @Res({ passthrough: true }) res: Response) { return this.mutate(id, req, res, 'resume'); }

  @Post(':id/terminate')
  async terminate(@Param('id') id: string, @Body() body: { confirmation?: string }, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const instance = await this.load(id, res); if (!instance) return;
    if (body?.confirmation !== instance.name) return this.fail(res, 400, { error: `Confirmation text must match instance name '${instance.name}'` });
    const result = await this.provisioning.terminateDeployment(id);
    if (!result.success) return this.fail(res, 502, { error: result.error || 'Authoritative termination failed' });
    instance.status = 'TERMINATED'; instance.terminatedAt = new Date(); instance.billingStoppedAt = new Date(); await instance.save();
    await createAuditLog({ actorId: req.authUser!.userId, actorRole: 'admin', action: 'INSTANCE_TERMINATED', entityType: 'ManagedDatabase', entityId: id });
    return { success: true, status: 'TERMINATED' };
  }

  @Post(':id/reset')
  async reset(@Param('id') id: string, @Body() body: { confirmation?: string }, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const instance = await this.load(id, res); if (!instance) return;
    const result = await (await this.controlPlane.forInstance(instance)).resetInstance({ instanceId: id, confirmation: body?.confirmation, idempotencyKey: req.get('idempotency-key') || undefined });
    await createAuditLog({ actorId: req.authUser!.userId, actorRole: 'admin', action: 'INSTANCE_RESET_COMPLETED', entityType: 'ManagedDatabase', entityId: id });
    return { success: true, result };
  }

  private async mutate(id: string, req: Request, res: Response, action: 'suspend' | 'resume') {
    const instance = await this.load(id, res); if (!instance) return;
    const client = await this.controlPlane.forInstance(instance); await client[action]();
    instance.status = action === 'suspend' ? 'SUSPENDED' : 'ACTIVE'; await instance.save();
    await createAuditLog({ actorId: req.authUser!.userId, actorRole: 'admin', action: action === 'suspend' ? 'INSTANCE_SUSPENDED' : 'INSTANCE_RESUMED', entityType: 'ManagedDatabase', entityId: id });
    return { success: true, status: instance.status };
  }
  private async load(id: string, res: Response): Promise<any | null> { await connectToDatabase(); const instance = await ManagedDatabase.findById(id); if (!instance) { this.fail(res, 404, { error: 'Database instance not found' }); return null; } return instance; }
  private fail<T>(res: Response, status: number, body: T) { res.status(status); return body; }
}
