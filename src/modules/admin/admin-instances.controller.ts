import { Body, Controller, Get, Param, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { connectToDatabase, ManagedDatabase } from '../../database';
import { createAuditLog } from '../../common/audit';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard, SessionAuthGuard } from '../../common/guards/auth.guards';
import { ControlPlaneService } from '../control-plane/control-plane.service';
import { ProvisioningService } from '../provisioning/provisioning.service';

@Controller('api/admin/instances')
@UseGuards(SessionAuthGuard, RolesGuard)
@Roles('admin')
export class AdminInstancesController {
  constructor(private readonly controlPlane: ControlPlaneService, private readonly provisioning: ProvisioningService) {}

  @Get()
  async list() {
    await connectToDatabase();
    return { success: true, instances: await ManagedDatabase.find().populate('customerId', 'email profile').sort({ createdAt: -1 }).limit(500).lean() };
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
