import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { connectToDatabase, ManagedDatabase, User } from '../../database';
import { createAuditLog } from '../../common/audit';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard, SessionAuthGuard } from '../../common/guards/auth.guards';
import { ControlPlaneService } from '../control-plane/control-plane.service';
import { ProvisioningService } from '../provisioning/provisioning.service';
import { SharedHostingService } from '../shared-hosting/shared-hosting.service';
import { pageResult, parsePageParams } from '../../common/http/pagination';

@Controller('api/admin/databases')
@UseGuards(SessionAuthGuard, RolesGuard)
@Roles('admin')
export class AdminDatabasesController {
  constructor(private readonly controlPlane: ControlPlaneService, private readonly provisioning: ProvisioningService, private readonly sharedHosting: SharedHostingService) {}

  @Get()
  async list(@Query() query: Record<string, string>) {
    await connectToDatabase();
    const filter: Record<string, unknown> = {};
    if (query.status && query.status !== 'ALL') filter.status = query.status.toUpperCase();
    if (query.plan && query.plan !== 'ALL') filter.planId = query.plan.toLowerCase();
    if (query.customerId) filter.customerId = query.customerId;
    const page = parsePageParams(query, 100);
    if (query.q) {
      const q = query.q.slice(0, 100).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const matchingCustomers = await User.find({ $or: [{ email: { $regex: q } }, { 'profile.fullName': { $regex: q } }] }).select('_id').limit(1000).lean<any[]>();
      filter.$or = [
        { name: { $regex: q } },
        { host: { $regex: q } },
        { _id: q },
        ...(matchingCustomers.length ? [{ customerId: { $in: matchingCustomers.map((customer) => customer._id) } }] : []),
      ];
    }
    const instances = await ManagedDatabase.find(filter)
      .select('_id customerId name host port status planId planName hourlyRatePaise backupEnabled backupMonthlyPaise billingStartedAt billingStoppedAt databaseUsers createdAt updatedAt')
      .sort({ createdAt: -1, _id: -1 }).skip(page.skip).limit(page.limit + 1).lean<any[]>();
    const customerIds = Array.from(new Set(instances.map((instance) => instance.customerId?.toString()).filter(Boolean)));
    const customers = customerIds.length ? await User.find({ _id: { $in: customerIds } }).select('_id email profile').limit(customerIds.length).lean<any[]>() : [];
    const customerById = new Map(customers.map((customer) => [customer._id.toString(), customer]));
    const result = pageResult(instances, page);
    return { success: true, databases: result.items.map((i) => { const customer = i.customerId ? customerById.get(i.customerId.toString()) : undefined; return { _id: i._id.toString(), name: i.name, host: i.host, port: i.port, status: i.status, planId: i.planId, planName: i.planName || (i.planId === 'dedicated' ? 'Dedicated' : 'Shared'), hourlyRatePaise: i.hourlyRatePaise || 100, backupEnabled: Boolean(i.backupEnabled), backupMonthlyPaise: i.backupMonthlyPaise || 0, billingStartedAt: i.billingStartedAt || null, billingStoppedAt: i.billingStoppedAt || null, databaseUsersCount: (i.databaseUsers || []).length, customer: customer ? { _id: customer._id.toString(), email: customer.email, fullName: customer.profile?.fullName || '' } : null, createdAt: i.createdAt, updatedAt: i.updatedAt }; }), pagination: result.pagination };
  }

  @Get(':id')
  async get(@Param('id') id: string, @Res({ passthrough: true }) res: Response) { const instance = await this.load(id, res); if (!instance) return; return { success: true, database: instance }; }

  @Post(':id/backup')
  async backup(@Param('id') id: string, @Req() req: Request, @Res({ passthrough: true }) res: Response) { const instance = await this.load(id, res); if (!instance) return; const client = await this.controlPlane.forInstance(instance); const result = await client.triggerBackup(); await createAuditLog({ actorId: req.authUser!.userId, actorRole: 'admin', action: 'INSTANCE_RESTARTED', entityType: 'ManagedDatabase', entityId: id, metadata: { operation: 'backup' } }); return { success: true, ...result }; }

  @Post(':id/restart')
  async restart(@Param('id') id: string, @Req() req: Request, @Res({ passthrough: true }) res: Response) { const instance = await this.load(id, res); if (!instance) return; const result = await (await this.controlPlane.forInstance(instance)).restartInstance(); await createAuditLog({ actorId: req.authUser!.userId, actorRole: 'admin', action: 'INSTANCE_RESTARTED', entityType: 'ManagedDatabase', entityId: id }); return { success: true, ...result }; }

  @Post(':id/suspend')
  async suspend(@Param('id') id: string, @Body() body: { reason?: string }, @Req() req: Request, @Res({ passthrough: true }) res: Response) { const instance = await this.load(id, res); if (!instance) return; await (await this.controlPlane.forInstance(instance)).suspend(); instance.suspensionReason = body?.reason?.trim() || 'Administrative suspension'; instance.status = 'SUSPENDED'; await instance.save(); await createAuditLog({ actorId: req.authUser!.userId, actorRole: 'admin', action: 'INSTANCE_SUSPENDED', entityType: 'ManagedDatabase', entityId: id, metadata: { reason: instance.suspensionReason } }); return { success: true, message: `Instance '${instance.name}' suspended successfully`, status: 'SUSPENDED' }; }

  @Post(':id/resume')
  async resume(@Param('id') id: string, @Req() req: Request, @Res({ passthrough: true }) res: Response) { const instance = await this.load(id, res); if (!instance) return; await (await this.controlPlane.forInstance(instance)).resume(); instance.status = 'ACTIVE'; await instance.save(); await createAuditLog({ actorId: req.authUser!.userId, actorRole: 'admin', action: 'INSTANCE_RESUMED', entityType: 'ManagedDatabase', entityId: id }); return { success: true, message: `Instance '${instance.name}' resumed successfully`, status: 'ACTIVE' }; }

  @Post(':id/reset')
  async reset(@Param('id') id: string, @Body() body: { confirmation?: string }, @Req() req: Request, @Res({ passthrough: true }) res: Response) { const instance = await this.load(id, res); if (!instance) return; const result = await (await this.controlPlane.forInstance(instance)).resetInstance({ instanceId: id, confirmation: body?.confirmation, idempotencyKey: req.get('idempotency-key') || undefined }); await createAuditLog({ actorId: req.authUser!.userId, actorRole: 'admin', action: 'INSTANCE_RESET_COMPLETED', entityType: 'ManagedDatabase', entityId: id }); return { success: true, result }; }

  @Post(':id/rotate-root')
  async rotateRoot(@Param('id') id: string, @Req() req: Request, @Res({ passthrough: true }) res: Response) { const instance = await this.load(id, res); if (!instance) return; if (instance.type === 'shared' || instance.planId === 'free') { const tenantId = instance.sharedTenantId || instance.providerDeploymentId; if (!tenantId) return this.status(res, 409, { error: 'Shared allocation mapping is incomplete; refusing to rotate server root credentials.' }); return { success: true, result: await this.sharedHosting.adminAction(req.authUser!.userId, tenantId, 'rotate'), message: 'Only the shared tenant credentials were rotated.' }; } const result = await (await this.controlPlane.forInstance(instance)).rotateRootCredential(); await createAuditLog({ actorId: req.authUser!.userId, actorRole: 'admin', action: 'ROOT_CREDENTIAL_ROTATED', entityType: 'ManagedDatabase', entityId: id, metadata: { rootUsername: result.rootUsername } }); return { success: true, rootUsername: result.rootUsername, newGeneratedPassword: result.newGeneratedPassword, rotatedAt: result.rotatedAt }; }

  @Post(':id/terminate')
  async terminate(@Param('id') id: string, @Body() body: { confirmation?: string; reason?: string }, @Req() req: Request, @Res({ passthrough: true }) res: Response) { const instance = await this.load(id, res); if (!instance) return; if (body?.confirmation !== instance.name) return this.status(res, 400, { error: `Confirmation text must match instance name '${instance.name}'` }); const result = await this.provisioning.terminateDeployment(id); if (!result.success) return this.status(res, 500, { error: result.error || 'Failed to safely clean and terminate database instance' }); instance.status = 'TERMINATED'; instance.terminatedAt = new Date(); instance.terminationReason = body.reason || 'Admin permanent termination'; instance.billingStoppedAt = new Date(); instance.databaseUsers = []; await instance.save(); await createAuditLog({ actorId: req.authUser!.userId, actorRole: 'admin', action: 'INSTANCE_TERMINATED', entityType: 'ManagedDatabase', entityId: id, metadata: { reason: instance.terminationReason } }); return { success: true, message: `Instance '${instance.name}' has been terminated and customer access stopped.`, status: 'TERMINATED' }; }

  @Get(':id/users')
  async users(@Param('id') id: string, @Res({ passthrough: true }) res: Response) { const instance = await this.load(id, res); if (!instance) return; return { success: true, users: await (await this.controlPlane.forInstance(instance)).listUsers() }; }
  @Post(':id/users')
  async createUser(@Param('id') id: string, @Body() body: { username?: string; role?: string }, @Req() req: Request, @Res({ passthrough: true }) res: Response) { const username = body?.username?.trim() || ''; if (!/^[a-zA-Z0-9_.-]{3,32}$/.test(username)) return this.status(res, 400, { error: 'Username must be 3-32 alphanumeric characters (_ . - allowed)' }); const instance = await this.load(id, res); if (!instance) return; const result = await (await this.controlPlane.forInstance(instance)).createUser({ username, role: body.role || 'read_write' }); await createAuditLog({ actorId: req.authUser!.userId, actorRole: 'admin', action: 'DATABASE_USER_CREATED', entityType: 'ManagedDatabase', entityId: id, metadata: { username, role: body.role || 'read_write' } }); return { success: true, user: { username: result.username, role: result.role, status: result.status, createdAt: result.createdAt, generatedPassword: result.generatedPassword } }; }
  @Delete(':id/users/:username')
  async deleteUser(@Param('id') id: string, @Param('username') username: string, @Req() req: Request, @Res({ passthrough: true }) res: Response) { const instance = await this.load(id, res); if (!instance) return; const decoded = decodeURIComponent(username); await (await this.controlPlane.forInstance(instance)).deleteUser(decoded); await createAuditLog({ actorId: req.authUser!.userId, actorRole: 'admin', action: 'DATABASE_USER_DELETED', entityType: 'ManagedDatabase', entityId: id, metadata: { username: decoded } }); return { success: true, message: `User '${decoded}' deleted successfully` }; }
  @Patch(':id/users/:username')
  async patchUser(@Param('id') id: string, @Param('username') username: string, @Body() body: { status?: string }, @Req() req: Request, @Res({ passthrough: true }) res: Response) { const state = body?.status?.toUpperCase(); if (state !== 'ACTIVE' && state !== 'DISABLED') return this.status(res, 400, { error: 'Invalid status. Expected ACTIVE or DISABLED' }); const instance = await this.load(id, res); if (!instance) return; const decoded = decodeURIComponent(username); const client = await this.controlPlane.forInstance(instance); if (state === 'DISABLED') await client.disableUser(decoded); else await client.enableUser(decoded); await createAuditLog({ actorId: req.authUser!.userId, actorRole: 'admin', action: state === 'DISABLED' ? 'DATABASE_USER_DISABLED' : 'DATABASE_USER_ENABLED', entityType: 'ManagedDatabase', entityId: id, metadata: { username: decoded, newStatus: state } }); return { success: true, message: `User '${decoded}' status changed to ${state}` }; }
  @Post(':id/users/:username/reset-password')
  async resetPassword(@Param('id') id: string, @Param('username') username: string, @Req() req: Request, @Res({ passthrough: true }) res: Response) { const instance = await this.load(id, res); if (!instance) return; const result = await (await this.controlPlane.forInstance(instance)).resetUserPassword(decodeURIComponent(username)); await createAuditLog({ actorId: req.authUser!.userId, actorRole: 'admin', action: 'DATABASE_USER_PASSWORD_RESET', entityType: 'ManagedDatabase', entityId: id, metadata: { username } }); return { success: true, username: result.username, newGeneratedPassword: result.newGeneratedPassword, rotatedAt: result.rotatedAt }; }

  private async load(id: string, res: Response): Promise<any | null> { await connectToDatabase(); const instance = await ManagedDatabase.findById(id).populate('hostingNodeId'); if (!instance) { this.status(res, 404, { error: 'Database instance not found' }); return null; } return instance; }
  private status<T>(res: Response, code: number, body: T) { res.status(code); return body; }
}

