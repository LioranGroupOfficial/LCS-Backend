import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { connectToDatabase, BillingInterval, HostingNode, ManagedDatabase, StudioHandoff, User } from '../../database';
import { decrypt, encrypt, sha256 } from '../../common/crypto';
import { createAuditLog } from '../../common/audit';
import { createNotification } from '../notifications/notifications.service';
import { AccountVerifiedGuard } from '../../common/guards/auth.guards';
import { ProvisioningService } from '../provisioning/provisioning.service';
import { SharedHostingService } from '../shared-hosting/shared-hosting.service';
import { CreateInstanceSchema, getZodErrorMessage } from '../../common/validation/schemas';
import { getPlan, PLANS, formatPaiseToInr, formatPaiseToRupees } from '../billing/plans';
import { validateCoupon, incrementCouponRedemption } from '../billing/coupons.service';
import { calculateInstanceUsage, getCurrentMonthPeriod } from '../billing/billing.service';
import { buildLioranDBConnectionUri, buildStudioConnectionUri, parseLioranDBConnectionUri } from '../../integrations/liorandb-admin/uri';
import { getSharedRecordLogicalDatabaseName, getSharedTenantLogicalDatabaseName } from '../../integrations/liorandb-admin/shared-hosting';
import { pageResult, parsePageParams } from '../../common/http/pagination';
import { assertCustomerDatabaseRole, CUSTOMER_DATABASE_ROLES, LioranDBAdminClient } from '../../integrations/liorandb-admin/client';
import { encryptStudioHandoff } from '../studio/studio-handoff';

@Controller('api/instances')
@UseGuards(AccountVerifiedGuard)
export class InstancesController {
  constructor(
    private readonly provisioning: ProvisioningService,
    private readonly sharedHosting: SharedHostingService,
  ) {}

  @Get()
  async list(@Req() req: Request, @Query() query: Record<string, unknown>) {
    await connectToDatabase();
    const page = parsePageParams(query, 100);
    const instances = await ManagedDatabase.find({ $or: [{ customerId: req.authUser!.userId }, { userId: req.authUser!.userId }], status: { $nin: ['TERMINATED', 'DELETED', 'FAILED'] } })
      .select('_id name planId planName status hourlyRatePaise billingStartedAt billingStoppedAt backupEnabled backupMonthlyPaise backupStartedAt backupStoppedAt couponCode couponDiscountPercentage host port type databaseName createdAt')
      .sort({ createdAt: -1, _id: -1 }).skip(page.skip).limit(page.limit + 1).lean();
    const period = getCurrentMonthPeriod();
    const result = pageResult(instances, page);
    return { instances: result.items.map((inst) => {
      const plan = PLANS[inst.planId] || { name: inst.planId, hourlyRatePaise: inst.hourlyRatePaise || 100 };
      const rate = inst.hourlyRatePaise || plan.hourlyRatePaise || 100;
      const calc = calculateInstanceUsage(inst as any, period);
      return { id: inst._id.toString(), name: inst.name, planId: inst.planId, planName: inst.planName || plan.name, type: inst.type || (inst.planId === 'free' ? 'shared' : 'dedicated'), hourlyRatePaise: rate, hourlyRateFormatted: `${formatPaiseToInr(rate)}/hr`, status: inst.status, host: inst.host, port: inst.port, databaseName: inst.planId === 'free' || inst.type === 'shared' ? getSharedRecordLogicalDatabaseName(inst) : inst.databaseName, region: (inst as any).region || null, backupEnabled: Boolean(inst.backupEnabled), billingStartedAt: inst.billingStartedAt ? new Date(inst.billingStartedAt).toISOString() : null, currentEstimatedUsagePaise: calc.totalPaise, currentEstimatedHours: calc.billableHours, createdAt: inst.createdAt ? new Date(inst.createdAt).toISOString() : new Date().toISOString() };
    }), pagination: result.pagination };
  }

  @Post()
  async create(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Body() body: unknown) {
    await connectToDatabase();
    const user = await User.findById(req.authUser!.userId);
    if (!user) return this.status(res, 404, { error: 'User account not found.' });
    const parsed = CreateInstanceSchema.safeParse(body);
    if (!parsed.success) return this.status(res, 400, { error: getZodErrorMessage(parsed.error) });
    const { name, planId, backupEnabled, couponCode } = parsed.data;
    const plan = getPlan(planId);
    if (!plan) return this.status(res, 400, { error: 'Invalid database plan selected.' });
    if (!plan.isSelfService) return this.status(res, 400, { error: `The ${plan.name} plan requires manual communication with LioranDB. Please contact ${plan.contactEmail || 'support@liorandb.com'}.` });
    if (planId !== 'free' && !name?.trim()) return this.status(res, 400, { error: 'An instance name is required for this plan.' });
    const currentCount = await ManagedDatabase.countDocuments({ $or: [{ customerId: user._id }, { userId: user._id }], status: { $in: ['ACTIVE', 'RUNNING', 'SUSPENDED', 'STOPPED', 'PROVISIONING'] } });
    if (user.role !== 'admin' && currentCount >= 2) return this.status(res, 400, { error: 'Database limit reached: You can create a maximum of 2 databases per account. Please terminate an existing database before creating a new one.', code: 'DATABASE_LIMIT_EXCEEDED', limit: 2, currentCount });
    const idempotencyKey = req.get('idempotency-key') || undefined;
    if (planId === 'free') {
      try {
        const result = await this.sharedHosting.provisionFree({ ownerId: user._id.toString(), ownerEmail: user.email, idempotencyKey });
        if (!result.database) return this.status(res, 202, { error: 'The shared database was provisioned, but its dashboard record is still synchronizing. Refresh shortly.', code: 'DASHBOARD_RECORD_SYNC_PENDING' });
        await createNotification({ userId: user._id.toString(), type: 'PROVISIONING_COMPLETE', title: 'Free shared database active', body: `Your free shared database "${result.database.name}" is ready to use.`, link: `/database/${result.database.id}` });
        return { success: true, instance: { id: result.database.id, name: result.database.name, planId: 'free', planName: 'Free Shared', status: result.database.status, host: result.database.host, port: result.database.port, databaseName: result.database.databaseName, username: result.credentials?.username, password: result.credentials?.password, hourlyRatePaise: 0, backupEnabled: false, billingStartedAt: null } };
      } catch (error) {
        const message = error instanceof Error ? error.message : '';
        if (message === 'FREE_TIER_ALREADY_ALLOCATED') return this.status(res, 409, { error: 'Your account already has a free shared database. Existing free databases remain available even when new capacity is full.', code: message });
        if (message === 'SHARED_HOSTING_CAPACITY_EXHAUSTED') return this.status(res, 409, { error: 'No free shared database slots are currently available. Please try again later.', code: message });
        return this.status(res, 502, { error: 'The shared hosting control plane could not confirm provisioning. No successful allocation was reported.', code: 'SHARED_PROVISIONING_FAILED' });
      }
    }
    const normalizedName = name!.trim().toLowerCase();
    const existing = await ManagedDatabase.findOne({ customerId: user._id, name: normalizedName, status: { $in: ['ACTIVE', 'RUNNING', 'SUSPENDED', 'STOPPED', 'PROVISIONING'] } });
    if (existing) return this.status(res, 409, { error: `You already have an active database instance named "${name}". Please choose another name.` });
    let appliedCouponCode: string | undefined;
    let discount = 0;
    if (couponCode?.trim()) {
      const coupon = await validateCoupon({ code: couponCode, customerId: user._id, planId: plan.id });
      if (!coupon.valid) return this.status(res, 400, { error: coupon.error || 'Invalid coupon code.' });
      appliedCouponCode = coupon.code; discount = coupon.discountPercentage;
    }
    try {
      const result = await this.provisioning.allocateAndProvision({ customerId: user._id, customerEmail: user.email, name: normalizedName, planId: plan.id, backupEnabled: Boolean(backupEnabled), couponCode: appliedCouponCode, couponDiscountPercentage: discount, idempotencyKey });
      if (appliedCouponCode) await incrementCouponRedemption(appliedCouponCode);
      const password = result.instance.encryptedControlPlaneCredential ? (() => { try { return decrypt(result.instance.encryptedControlPlaneCredential!); } catch { return result.masterPassword; } })() : result.masterPassword;
      await createAuditLog({ actorId: user._id.toString(), actorRole: user.role, action: 'DATABASE_PROVISIONED', entityType: 'ManagedDatabase', entityId: result.instance._id.toString(), metadata: { planId: result.instance.planId, name: result.instance.name, backupEnabled: result.instance.backupEnabled, couponCode: appliedCouponCode } });
      await createNotification({ userId: user._id.toString(), type: 'PROVISIONING_COMPLETE', title: 'Database Instance Active', body: `Your database "${result.instance.name}" is now active and running.`, link: `/database/${result.instance._id}` });
      return { success: true, instance: { id: result.instance._id.toString(), name: result.instance.name, planId: result.instance.planId, planName: plan.name, type: result.instance.type || 'dedicated', status: result.instance.status, host: result.instance.host, port: result.instance.port, grpcUrl: result.instance.grpcUrl, grpcPort: result.instance.grpcPort, databaseName: result.instance.databaseName, username: result.instance.username || 'admin', password, hourlyRatePaise: result.instance.hourlyRatePaise, backupEnabled: result.instance.backupEnabled, billingStartedAt: result.instance.billingStartedAt } };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Instance provisioning encountered an infrastructure error. Please try again or contact support.';
      const code = message.includes('No dedicated database hosting servers') ? 400 : message.includes('already in progress') || message.includes('already being fulfilled') ? 409 : 500;
      return this.status(res, code, { error: message, contactEmail: 'support@liorandb.com' });
    }
  }

  @Get(':id')
  async get(@Req() req: Request, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    await connectToDatabase();
    const instance = await ManagedDatabase.findOne({ _id: id, $or: [{ customerId: req.authUser!.userId }, { userId: req.authUser!.userId }] }).lean();
    if (!instance) return this.status(res, 404, { error: 'Database instance not found.' });
    const plan = PLANS[instance.planId] || { name: instance.planId, hourlyRatePaise: instance.hourlyRatePaise || 100 };
    const calc = calculateInstanceUsage(instance as any, getCurrentMonthPeriod());
    return { instance: { id: instance._id.toString(), name: instance.name, planId: instance.planId, planName: instance.planName || plan.name, hourlyRatePaise: instance.hourlyRatePaise || plan.hourlyRatePaise || 100, hourlyRateFormatted: `${formatPaiseToInr(instance.hourlyRatePaise || plan.hourlyRatePaise || 100)}/hr`, status: instance.status, type: instance.type, host: instance.host, port: instance.port, region: instance.region, databaseName: instance.planId === 'free' || instance.type === 'shared' ? getSharedRecordLogicalDatabaseName(instance) : instance.databaseName, username: instance.username, serverHealth: instance.serverHealth, provisionedAt: instance.provisionedAt ? new Date(instance.provisionedAt).toISOString() : null, hostingNodeId: instance.hostingNodeId?.toString(), sharedTenantId: instance.sharedTenantId, providerDeploymentId: instance.providerDeploymentId, backupEnabled: Boolean(instance.backupEnabled), billingStartedAt: instance.billingStartedAt ? new Date(instance.billingStartedAt).toISOString() : null, currentEstimatedUsagePaise: calc.totalPaise, currentEstimatedHours: calc.billableHours, couponCode: instance.couponCode, couponDiscountPercentage: instance.couponDiscountPercentage, databaseUsers: (instance.databaseUsers || []).map((u) => ({ username: u.username, createdAt: u.createdAt })), createdAt: instance.createdAt ? new Date(instance.createdAt).toISOString() : new Date().toISOString() } };
  }

  @Delete(':id')
  async terminate(@Req() req: Request, @Param('id') id: string, @Body() body: { confirmName?: string; reason?: string }, @Res({ passthrough: true }) res: Response) {
    await connectToDatabase();
    const instance = await ManagedDatabase.findOne({ _id: id, $or: [{ customerId: req.authUser!.userId }, { userId: req.authUser!.userId }] });
    if (!instance) return this.status(res, 404, { error: 'Database instance not found.' });
    if (instance.status === 'TERMINATED') return this.status(res, 400, { error: 'This instance is already terminated.' });
    if (body?.confirmName !== instance.name) return this.status(res, 400, { error: `Confirmation name does not match. Please enter "${instance.name}" to confirm termination.` });
    const now = new Date();
    const result = await this.provisioning.terminateDeployment(instance._id.toString());
    if (!result.success) return this.status(res, 500, { error: result.error || 'Failed to safely clean and terminate database instance.' });
    instance.status = 'TERMINATED'; instance.billingStoppedAt = now; if (instance.backupEnabled) instance.backupStoppedAt = now; await instance.save();
    await BillingInterval.findOneAndUpdate({ instanceId: instance._id, endedAt: null }, { endedAt: now });
    await createAuditLog({ actorId: req.authUser!.userId, actorRole: req.authUser!.role, action: 'DATABASE_TERMINATED', entityType: 'ManagedDatabase', entityId: id, metadata: { instanceName: instance.name, reason: body?.reason || 'Customer requested termination', billingStoppedAt: now } });
    await createNotification({ userId: req.authUser!.userId, type: 'SERVICE_DELETED', title: 'Database Instance Terminated', body: `Your database instance "${instance.name}" has been terminated and its billing has been halted.`, link: '/database' });
    return { success: true, message: `Database instance "${instance.name}" has been terminated. Usage billing stopped.` };
  }

  @Post(':id/retry-provisioning')
  async retry(@Req() req: Request, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    await connectToDatabase(); const instance = await ManagedDatabase.findById(id); if (!instance) return this.status(res, 404, { error: 'Instance not found.' });
    if (req.authUser!.role !== 'admin' && instance.customerId.toString() !== req.authUser!.userId && instance.userId?.toString() !== req.authUser!.userId) return this.status(res, 403, { error: 'Unauthorized.' });
    const user = await User.findById(req.authUser!.userId); instance.status = 'PROVISIONING'; await instance.save(); const provisioned = await this.provisioning.provision(instance, user?.email); return { success: true, instanceId: provisioned._id.toString(), status: provisioned.status, host: provisioned.host, port: provisioned.port };
  }

  @Post(':id/credentials')
  async credentials(@Req() req: Request, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    await connectToDatabase(); const inst = await ManagedDatabase.findById(id); if (!inst) return this.status(res, 404, { error: 'Instance not found' });
    if (req.authUser!.role !== 'admin' && inst.customerId.toString() !== req.authUser!.userId && inst.userId?.toString() !== req.authUser!.userId) return this.status(res, 403, { error: 'Unauthorized' });
    const databaseName = inst.planId === 'free' || inst.type === 'shared' ? getSharedRecordLogicalDatabaseName(inst) : inst.databaseName;
    const node = inst.hostingNodeId ? await HostingNode.findById(inst.hostingNodeId).lean() : null;
    const customerHost = inst.host || node?.dbUrl;
    const customerPort = inst.port || node?.port;
    let uri = ''; if (inst.encryptedConnectionUri) { try { uri = decrypt(inst.encryptedConnectionUri); const parsed = parseLioranDBConnectionUri(uri); if (parsed.username && parsed.password !== undefined) uri = buildLioranDBConnectionUri({ username: parsed.username, password: parsed.password, host: customerHost || parsed.host, port: customerPort || parsed.port }); } catch { uri = ''; } }
    if (!uri) return this.status(res, 409, { error: 'The customer connection credentials are not available yet.' });
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate'); res.setHeader('Pragma', 'no-cache'); res.setHeader('Expires', '0');
    await createAuditLog({ actorId: req.authUser!.userId, actorRole: req.authUser!.role, action: 'CREDENTIALS_REVEALED', entityType: 'ManagedDatabase', entityId: id });
    let actualUsername = inst.username;
    try { actualUsername = parseLioranDBConnectionUri(uri).username || actualUsername; } catch { /* URI was already validated above. */ }
    return { success: true, connectionReady: Boolean(uri) && ['ACTIVE', 'RUNNING'].includes(inst.status), connectionUri: uri, host: inst.host, port: inst.port, grpcUrl: inst.grpcUrl, grpcPort: inst.grpcPort, databaseName, username: actualUsername, serverVersion: inst.serverVersion };
  }

  @Get(':id/metrics')
  async metrics(@Req() req: Request, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    await connectToDatabase();
    const instance = await ManagedDatabase.findOne({ _id: id, $or: [{ customerId: req.authUser!.userId }, { userId: req.authUser!.userId }] }).lean();
    if (!instance) return this.status(res, 404, { error: 'Database instance not found.' });
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    if (!['ACTIVE', 'RUNNING'].includes(instance.status)) return this.status(res, 409, { error: 'Live metrics are unavailable while this database is not running.' });

    if (instance.planId === 'free' || instance.type === 'shared') {
      const tenantId = instance.sharedTenantId || instance.providerDeploymentId;
      if (!tenantId) return this.status(res, 409, { error: 'Shared allocation identity is unavailable.' });
      const owned = await this.sharedHosting.getOwned(req.authUser!.userId, tenantId, true);
      if (!owned.usage) return this.status(res, 503, { error: 'Live tenant metrics are unavailable.' });
      return { metrics: { scope: 'tenant', health: instance.serverHealth || 'UNKNOWN', availability: owned.tenant.status, storageBytes: owned.usage.storage_used_bytes, readThroughput: owned.usage.reads_total, writeThroughput: owned.usage.writes_total, activeRequests: owned.usage.active_requests, measuredAt: new Date(owned.usage.measured_at_unix_ms).toISOString(), freshness: owned.usage.freshness, databaseCount: null, collectionCount: null, documentCount: null, memoryBytesUsed: null, activeConnections: null, uptimeSeconds: null, engineVersion: null, latencyMs: null } };
    }

    const status = await LioranDBAdminClient.forInstanceAsync(instance).then((client) => client.getServerStatus({ timeoutMs: 3000, retries: 0 }));
    return { metrics: { scope: 'instance', health: status.status, availability: status.state, storageBytes: status.storageBytes, memoryBytesUsed: status.memoryBytesUsed ?? null, databaseCount: status.databaseCount, collectionCount: status.collectionCount, documentCount: status.documentCount ?? null, activeConnections: status.activeConnections ?? null, uptimeSeconds: status.uptimeSeconds, engineVersion: status.version, readThroughput: null, writeThroughput: null, activeRequests: null, latencyMs: null, measuredAt: new Date().toISOString(), freshness: 'control_plane_status' } };
  }

  @Get(':id/users')
  async users(@Req() req: Request, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    await connectToDatabase();
    const instance = await ManagedDatabase.findById(id);
    if (!instance) return this.status(res, 404, { error: 'Instance not found' });
    if (req.authUser!.role !== 'admin' && instance.customerId.toString() !== req.authUser!.userId && instance.userId?.toString() !== req.authUser!.userId) return this.status(res, 403, { error: 'Unauthorized' });

    const internalUsernames = new Set(['_lioran', '_lioran_system', 'lioran_admin', 'root']);
    let users = (instance.databaseUsers || []).filter((u) => {
      const username = u.username?.trim().toLowerCase();
      return Boolean(username) && !internalUsernames.has(username);
    });
    if (instance.planId !== 'free' && instance.type !== 'shared') {
      // Rust supplies live status and identity data. The instance's persisted
      // databaseUsers list remains the customer ownership boundary: a partial
      // or filtered Rust response must not make valid persisted users vanish.
      const authoritative = await (await import('../../integrations/liorandb-admin/client')).LioranDBAdminClient.forInstanceAsync(instance).then((client) => client.listUsers());
      const primary = instance.username?.toLowerCase();
      const ownedIds = new Set(users.map((u) => u.userId).filter((id): id is string => Boolean(id)));
      const ownedNames = new Set(users.map((u) => u.username.toLowerCase()));
      if (primary) ownedNames.add(primary);
      const visible = authoritative.filter((u) => {
        const name = u.username.toLowerCase();
        return !internalUsernames.has(name) && name !== '' && (ownedIds.has(u.userId || '') || ownedNames.has(name));
      });
      console.info('[Instances] customer user reconciliation', JSON.stringify({ instanceId: id, allocationType: instance.type || 'dedicated', rustUserCount: authoritative.length, customerUserCount: visible.length }));
      const now = new Date();
      for (const remote of visible) {
        const existing = users.find((u) => u.username.toLowerCase() === remote.username.toLowerCase());
        if (existing) {
          existing.userId = remote.userId;
          existing.role = remote.role || existing.role || 'read_write';
          existing.status = remote.status;
          existing.updatedAt = remote.updatedAt ? new Date(remote.updatedAt) : existing.updatedAt;
        } else if (remote.username.toLowerCase() === primary) {
          users.push({ userId: remote.userId, username: remote.username, role: remote.role || 'database_admin', status: remote.status, createdAt: remote.createdAt ? new Date(remote.createdAt) : now });
        }
      }
      instance.databaseUsers = users;
      await instance.save();
    }

    const maxUsers = instance.planId === 'free' || instance.type === 'shared' ? 1 : 5;
    const mapped = users.map((u) => ({ userId: u.userId, username: u.username, role: u.role || (u.username.toLowerCase() === (instance.username || 'admin').toLowerCase() ? 'database_admin' : 'read_write'), status: u.status || 'ACTIVE', createdAt: u.createdAt || instance.createdAt, passwordAvailable: Boolean(u.encryptedPassword), capabilities: { canDelete: u.username.toLowerCase() !== (instance.username || '').toLowerCase() && maxUsers > 1, canRotatePassword: true, canAssignRole: maxUsers > 1 } }));
    const visible = instance.planId === 'free' ? mapped.filter((u) => u.username.toLowerCase() === (instance.username || '').toLowerCase()).slice(0, 1) : mapped;
    return { success: true, users: visible, maxUsers, currentCount: visible.length, capabilities: { scope: 'database', allowedRoles: [...CUSTOMER_DATABASE_ROLES], canCreateUser: maxUsers > 1 && visible.length < maxUsers, canDeleteUser: maxUsers > 1, canRotatePassword: true, canAssignRole: maxUsers > 1, defaultAdminUsername: instance.username || null } };
  }

  @Post(':id/users')
  async createUser(@Req() req: Request, @Param('id') id: string, @Body() body: { username?: string; role?: string }, @Res({ passthrough: true }) res: Response) {
    const username = (body?.username || '').trim(); if (!/^[a-zA-Z0-9_-]{3,32}$/.test(username)) return this.status(res, 400, { error: 'Username must be 3-32 alphanumeric characters, dashes, or underscores.' });
    await connectToDatabase(); const instance = await ManagedDatabase.findById(id); if (!instance) return this.status(res, 404, { error: 'Instance not found' }); if (req.authUser!.role !== 'admin' && instance.customerId.toString() !== req.authUser!.userId && instance.userId?.toString() !== req.authUser!.userId) return this.status(res, 403, { error: 'Unauthorized' }); if (instance.status === 'TERMINATED' || instance.status === 'DELETED') return this.status(res, 400, { error: 'Cannot add users to a terminated instance.' }); if (instance.planId === 'free' || instance.type === 'shared') return this.status(res, 400, { error: 'This allocation does not support additional database users.' }); if ((instance.databaseUsers || []).length >= 5) return this.status(res, 400, { error: 'Maximum limit of 5 database users reached for this instance. Delete an existing user before creating a new one.' }); if ((instance.databaseUsers || []).some((u) => u.username.toLowerCase() === username.toLowerCase())) return this.status(res, 409, { error: `Database user "${username}" already exists.` });
    let role: string; try { role = assertCustomerDatabaseRole(body?.role || 'read_write'); } catch (error) { return this.status(res, 400, { error: error instanceof Error ? error.message : 'Invalid database role.' }); }
    const result = await LioranDBAdminClient.forInstanceAsync(instance); const created = await result.createUser({ username, role }); if (!instance.databaseUsers) instance.databaseUsers = []; instance.databaseUsers.push({ userId: created.userId, username: created.username, role: created.role, status: 'ACTIVE', encryptedPassword: created.generatedPassword ? encrypt(created.generatedPassword) : undefined, createdAt: new Date() }); await instance.save(); await createAuditLog({ userId: req.authUser!.userId, action: 'DATABASE_USER_CREATED', entityType: 'INSTANCE', entityId: id, metadata: { username: created.username, role: created.role } }); return { success: true, userId: created.userId, username: created.username, role: created.role, generatedPassword: created.generatedPassword, password: created.generatedPassword, message: 'Database user created successfully.' };
  }

  @Delete(':id/users/:username')
  async deleteUser(@Req() req: Request, @Param('id') id: string, @Param('username') username: string, @Res({ passthrough: true }) res: Response) { return this.userMutation(req, res, id, decodeURIComponent(username), 'delete'); }

  @Post(':id/users/:username')
  async resetUser(@Req() req: Request, @Param('id') id: string, @Param('username') username: string, @Res({ passthrough: true }) res: Response) {
    const decoded = decodeURIComponent(username); await connectToDatabase(); const instance = await ManagedDatabase.findById(id); if (!instance) return this.status(res, 404, { error: 'Instance not found' }); if (req.authUser!.role !== 'admin' && instance.customerId.toString() !== req.authUser!.userId && instance.userId?.toString() !== req.authUser!.userId) return this.status(res, 403, { error: 'Unauthorized' }); const master = instance.username?.toLowerCase() === decoded.toLowerCase(); const target = instance.databaseUsers?.find((u) => u.username.toLowerCase() === decoded.toLowerCase()); if (!target) return this.status(res, 404, { error: 'Database user is not part of this allocation.' }); let password = ''; if (master && (instance.planId === 'free' || instance.type === 'shared')) { const tenantId = instance.sharedTenantId || instance.providerDeploymentId; if (!tenantId) return this.status(res, 409, { error: 'Shared tenant identity is missing; refusing to rotate server root credentials.' }); const rotated = req.authUser!.role === 'admin' ? await this.sharedHosting.adminAction(req.authUser!.userId, tenantId, 'rotate') : await this.sharedHosting.rotateCredentials(req.authUser!.userId, tenantId); const credentials = 'credentials' in rotated ? rotated.credentials : undefined; if (!credentials) return this.status(res, 502, { error: 'Shared control plane did not return tenant credentials.' }); return { success: true, username: credentials.username, generatedPassword: credentials.password, password: credentials.password, message: 'Tenant credentials rotated without changing the shared server root credentials.' }; } const client = await LioranDBAdminClient.forInstanceAsync(instance); const result = await client.resetUserPassword(target.userId || decoded); password = result.newGeneratedPassword; const resultUsername = result.username; if (target) { target.userId = result.userId || target.userId; target.username = resultUsername || target.username; target.encryptedPassword = encrypt(password); target.updatedAt = new Date(); } if (master) { instance.encryptedControlPlaneCredential = encrypt(password); instance.rootRotatedAt = new Date(); instance.lastCredentialRotationAt = new Date(); } await instance.save(); await createAuditLog({ userId: req.authUser!.userId, action: 'DATABASE_USER_PASSWORD_RESET', entityType: 'INSTANCE', entityId: id, metadata: { username: resultUsername || decoded } }); return { success: true, userId: result.userId, username: resultUsername || decoded, generatedPassword: password, password, message: 'Password reset successfully.' };
  }

  @Patch(':id/users/:username')
  async assignRole(@Req() req: Request, @Param('id') id: string, @Param('username') username: string, @Body() body: { role?: string }, @Res({ passthrough: true }) res: Response) {
    const decoded = decodeURIComponent(username);
    await connectToDatabase();
    const instance = await ManagedDatabase.findById(id);
    if (!instance) return this.status(res, 404, { error: 'Instance not found' });
    if (req.authUser!.role !== 'admin' && instance.customerId.toString() !== req.authUser!.userId && instance.userId?.toString() !== req.authUser!.userId) return this.status(res, 403, { error: 'Unauthorized' });
    if (instance.planId === 'free' || instance.type === 'shared') return this.status(res, 400, { error: 'This allocation does not support database role assignment.' });
    let role: string;
    try { role = assertCustomerDatabaseRole(body?.role); } catch (error) { return this.status(res, 400, { error: error instanceof Error ? error.message : 'Invalid database role.' }); }
    const target = instance.databaseUsers?.find((u) => u.username.toLowerCase() === decoded.toLowerCase());
    if (!target) return this.status(res, 404, { error: 'Database user is not part of this allocation.' });
    const updated = await LioranDBAdminClient.forInstanceAsync(instance).then((client) => client.assignUserRole(target.userId || decoded, role));
    target.userId = updated.userId || target.userId;
    target.role = updated.role;
    target.status = updated.status;
    target.updatedAt = new Date();
    await instance.save();
    await createAuditLog({ userId: req.authUser!.userId, action: 'DATABASE_USER_ROLE_ASSIGNED', entityType: 'INSTANCE', entityId: id, metadata: { username: decoded, role: updated.role } });
    return { success: true, user: { userId: updated.userId, username: updated.username, role: updated.role, status: updated.status } };
  }

  @Post(':id/studio-handoff')
  async studioHandoff(@Req() req: Request, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    await connectToDatabase();
    const instance = await ManagedDatabase.findOne({ _id: id, $or: [{ customerId: req.authUser!.userId }, { userId: req.authUser!.userId }] }).lean();
    if (!instance) return this.status(res, 404, { error: 'Database instance not found.' });
    if (!['ACTIVE', 'RUNNING'].includes(instance.status)) return this.status(res, 409, { error: 'Studio is available only for an active database.' });
    if (!instance.encryptedConnectionUri) return this.status(res, 409, { error: 'The database connection is not ready.' });
    let databaseName = instance.databaseName?.trim() || '';
    if (instance.planId === 'free' || instance.type === 'shared') {
      const tenantId = instance.sharedTenantId || instance.providerDeploymentId;
      if (!tenantId) return this.status(res, 409, { error: 'The shared tenant connection is not available.' });
      const owned = await this.sharedHosting.getOwned(req.authUser!.userId, tenantId, false);
      if (!['ACTIVE', 'QUOTA_EXCEEDED'].includes(owned.tenant.status)) return this.status(res, 409, { error: 'The shared allocation is not active.' });
      databaseName = getSharedTenantLogicalDatabaseName(owned.tenant, owned.database?.databaseName || instance.name);
    }
    if (!databaseName) return this.status(res, 409, { error: 'The database connection is not ready.' });
    const node = instance.hostingNodeId ? await HostingNode.findById(instance.hostingNodeId).lean() : null;
    const studioUri = buildStudioConnectionUri({ allocatedUri: decrypt(instance.encryptedConnectionUri), databaseName, authenticationHost: instance.host || node?.dbUrl || '', authenticationPort: instance.port || node?.port || 0 });
    const handoff = await encryptStudioHandoff({ customerId: req.authUser!.userId, instanceId: instance._id.toString(), databaseName, connectionUri: studioUri });
    await StudioHandoff.create({ customerId: req.authUser!.userId, instanceId: instance._id, tokenHash: sha256(handoff.payload.jti), expiresAt: handoff.expiresAt });
    const url = new URL('https://studio.liorandb.com/handoff');
    url.hash = `token=${encodeURIComponent(handoff.token)}`;
    res.setHeader('Cache-Control', 'no-store'); res.setHeader('Referrer-Policy', 'no-referrer');
    return { url: url.toString(), expiresAt: handoff.expiresAt.toISOString() };
  }

  private async userMutation(req: Request, res: Response, id: string, username: string, action: 'delete') {
    await connectToDatabase(); const instance = await ManagedDatabase.findById(id); if (!instance) return this.status(res, 404, { error: 'Instance not found' }); if (req.authUser!.role !== 'admin' && instance.customerId.toString() !== req.authUser!.userId && instance.userId?.toString() !== req.authUser!.userId) return this.status(res, 403, { error: 'Unauthorized' }); if (instance.planId === 'free' || instance.type === 'shared') return this.status(res, 400, { error: 'The user on a Free Shared database cannot be deleted.' }); const target = instance.databaseUsers?.find((u) => u.username.toLowerCase() === username.toLowerCase()); if (!target) return this.status(res, 404, { error: 'Database user is not part of this allocation.' }); if (instance.username?.toLowerCase() === username.toLowerCase()) return this.status(res, 400, { error: 'Cannot delete the default database administrator user.' }); const client = await (await import('../../integrations/liorandb-admin/client')).LioranDBAdminClient.forInstanceAsync(instance); await client.deleteUser(target.userId || username); instance.databaseUsers = (instance.databaseUsers || []).filter((u) => u.username.toLowerCase() !== username.toLowerCase()); await instance.save(); await createAuditLog({ userId: req.authUser!.userId, action: 'DATABASE_USER_DELETED', entityType: 'INSTANCE', entityId: id, metadata: { username } }); return { success: true, message: `User ${username} deleted successfully` };
  }

  private status<T>(res: Response, code: number, body: T) { res.status(code); return body; }
}

