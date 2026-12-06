import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Put, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { connectToDatabase, HostingNode, ManagedDatabase } from '../../database';
import { encrypt } from '../../common/crypto';
import { createAuditLog } from '../../common/audit';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard, SessionAuthGuard } from '../../common/guards/auth.guards';
import { LioranDBAdminClient } from '../../integrations/liorandb-admin/client';
import { isLocalhost, normalizeControlPlaneUrl, resolveControlPlaneEndpoint } from '../../integrations/liorandb-admin/url';
import { HostingReconciliationService } from '../hosting/reconciliation.service';
import { pageResult, parsePageParams } from '../../common/http/pagination';
import { ManagedInstanceHealthService } from '../hosting/managed-instance-health.service';

@Controller('api/admin/hosting')
@UseGuards(SessionAuthGuard, RolesGuard)
@Roles('admin')
export class AdminHostingController {
  constructor(private readonly reconciliation: HostingReconciliationService, private readonly health: ManagedInstanceHealthService) {}

  @Get()
  async list(@Query() query: Record<string, unknown>) { await connectToDatabase(); const page = parsePageParams(query, 100); const nodes = await HostingNode.find().sort({ createdAt: -1, _id: -1 }).skip(page.skip).limit(page.limit + 1).lean(); const result = pageResult(nodes, page); return { success: true, nodes: result.items.map((node) => safeNodeView(node)), pagination: result.pagination }; }
  @Get(':id/health') async healthCheck(@Param('id') id: string, @Query('force') force?: string) { return { success: true, health: await this.health.checkNode(id, force === 'true') }; }
  @Get(':id') async get(@Param('id') id: string, @Res({ passthrough: true }) res: Response) { const node = await HostingNode.findById(id).lean(); if (!node) return this.fail(res, 404, { error: 'Hosting node not found' }); return { success: true, node: safeNodeView(node) }; }

  @Post('test')
  async testEndpoint(@Body() body: any, @Res({ passthrough: true }) res: Response) {
    const endpoint = body?.endpoint || (body?.host ? resolveControlPlaneEndpoint({ dbUrl: body.host, port: Number(body.port || 27018), protocol: body.protocol || 'http', httpPort: Number(body.port || 27018) }) : '');
    if (!endpoint) return this.fail(res, 400, { error: 'Endpoint or Host is required' });
    const trustedEndpoint = validateAdminControlPlaneEndpoint(endpoint);
    if (!trustedEndpoint) return this.fail(res, 400, { error: 'Control-plane endpoint is not an approved LioranDB management endpoint.' });
    const client = new LioranDBAdminClient({ endpoint: trustedEndpoint, controlPlaneToken: typeof body?.token === 'string' ? body.token : undefined, timeoutMs: 6000 });
    const started = Date.now();
    try { const status = await client.getServerStatus(); return { success: true, healthy: status.status === 'HEALTHY', status: status.status, serverIdentity: status.instanceId, serverVersion: status.version, uptimeSeconds: status.uptimeSeconds, databaseCount: status.databaseCount, storageBytes: status.storageBytes, engineStatus: status.rawEngineStatus, latencyMs: Date.now() - started, endpoint: client.endpoint, message: `Successfully connected to LioranDB Rust node (${Date.now() - started}ms).` }; }
    catch (error) { const statusCode = (error as any)?.statusCode; return { success: false, healthy: false, latencyMs: Date.now() - started, endpoint: client.endpoint, error: 'Connection test failed', errorType: statusCode === 401 ? 'BEARER_AUTH_FAILED' : statusCode === 403 ? 'GATEWAY_OR_FORBIDDEN' : 'UNREACHABLE' }; }
  }

  @Post()
  async create(@Body() body: any, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    if (!body?.name || !body?.dbUrl || !body?.grpcUrl) return this.fail(res, 400, { error: 'name, dbUrl and grpcUrl are required' });
    await connectToDatabase();
    const slug = String(body.slug || body.name).trim().toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-');
    if (await HostingNode.exists({ slug })) return this.fail(res, 409, { error: `Hosting node with slug "${slug}" already exists.` });
    const protocol = body.protocol === 'https' ? 'https' : 'http';
    const db = normalizeEndpoint(body.dbUrl, Number(body.port || 27018));
    const grpc = normalizeEndpoint(body.grpcUrl, Number(body.grpcPort || 27019));
    const controlPlaneEndpoint = validateAdminControlPlaneEndpoint(String(body.controlPlaneEndpoint || `${protocol}://${db.host}:${Number(body.httpPort || body.port || 27018)}`).trim());
    if (!controlPlaneEndpoint) return this.fail(res, 400, { error: 'Control-plane endpoint is not an approved LioranDB management endpoint.' });
    const controlPlaneToken = String(body.controlPlaneToken || '').trim() || undefined;
    let healthStatus: 'HEALTHY' | 'DEGRADED' | 'UNREACHABLE' | 'AUTHENTICATION_FAILED' | 'UNKNOWN' = 'UNKNOWN';
    let status: 'AVAILABLE' | 'QUARANTINED' = 'AVAILABLE';
    let serverIdentity: string | undefined; let serverVersion = '2.4.1'; let cleanupFailureReason: string | undefined;
    try { const live = await new LioranDBAdminClient({ endpoint: controlPlaneEndpoint, controlPlaneToken, timeoutMs: 5000 }).getServerStatus(); healthStatus = live.status === 'HEALTHY' ? 'HEALTHY' : 'DEGRADED'; serverIdentity = live.instanceId; serverVersion = live.version || serverVersion; if (healthStatus !== 'HEALTHY') status = 'QUARANTINED'; }
    catch (error) { const message = error instanceof Error ? error.message : ''; healthStatus = /401|403|auth|unauthorized/i.test(message) ? 'AUTHENTICATION_FAILED' : 'UNREACHABLE'; cleanupFailureReason = healthStatus === 'AUTHENTICATION_FAILED' ? 'Control-plane authentication failed' : 'Control-plane unavailable'; status = 'QUARANTINED'; }
    if (body.isDefault) await HostingNode.updateMany({}, { isDefault: false });
    const maxCapacity = Math.max(1, Number(body.maxCapacity || 1));
    const node = await HostingNode.create({ name: String(body.name).trim(), slug, region: body.region || 'Asia (Mumbai)', dbUrl: db.host, port: Number(body.port || db.port), protocol, httpPort: Number(body.httpPort || (protocol === 'https' ? 443 : 27018)), grpcUrl: grpc.host, grpcPort: Number(body.grpcPort || grpc.port), controlPlaneEndpoint, encryptedControlPlaneToken: controlPlaneToken && controlPlaneToken.length >= 32 ? encrypt(controlPlaneToken) : undefined, serverIdentity, serverVersion, healthStatus, cleanStatus: 'NOT_VERIFIED', cleanupFailureReason, quarantineReason: status === 'QUARANTINED' ? cleanupFailureReason : undefined, allocationMode: body.allocationMode === 'SHARED' ? 'SHARED' : 'DEDICATED', status, maxCapacity, currentAssignedCount: 0, pendingReservations: 0, capacityRemaining: maxCapacity, allocationReservations: [], allocationRevision: 0, lastHealthCheckAt: new Date(), defaultRootUsername: String(body.defaultRootUsername || 'admin').trim(), notes: body.notes || '', isDefault: Boolean(body.isDefault) });
    await createAuditLog({ actorId: req.authUser!.userId, actorRole: 'admin', action: 'HOSTING_NODE_CREATED', entityType: 'HostingNode', entityId: node._id.toString() });
    return { success: true, node: safeNodeView(node.toObject()) };
  }

  @Put(':id')
  async update(@Param('id') id: string, @Body() body: any, @Req() req: Request, @Res({ passthrough: true }) res: Response) { await connectToDatabase(); const node = await HostingNode.findById(id); if (!node) return this.fail(res, 404, { error: 'Hosting node not found' }); const allowed = ['name', 'slug', 'region', 'dbUrl', 'port', 'protocol', 'httpPort', 'grpcUrl', 'grpcPort', 'controlPlaneEndpoint', 'serverIdentity', 'allocationMode', 'maxCapacity', 'defaultRootUsername', 'notes', 'adminNotes', 'isDefault']; const update: Record<string, unknown> = {}; for (const key of allowed) if (Object.prototype.hasOwnProperty.call(body || {}, key)) update[key] = body[key]; if (body?.status !== undefined) { if (!['AVAILABLE', 'DISABLED'].includes(body.status)) return this.fail(res, 400, { error: 'Only AVAILABLE and DISABLED are administrator-selectable node states.' }); if (body.status === 'DISABLED' && ['PROVISIONING', 'RESETTING'].includes(node.status)) return this.fail(res, 409, { error: 'The node is busy and cannot be disabled during an active lifecycle operation.' }); update.status = body.status === 'AVAILABLE' && node.currentAssignedCount > 0 ? 'ASSIGNED' : body.status; } if (body?.controlPlaneToken) update.encryptedControlPlaneToken = encrypt(String(body.controlPlaneToken)); if (typeof update.controlPlaneEndpoint === 'string') { const endpoint = validateAdminControlPlaneEndpoint(update.controlPlaneEndpoint); if (!endpoint) return this.fail(res, 400, { error: 'Control-plane endpoint is not an approved LioranDB management endpoint.' }); update.controlPlaneEndpoint = endpoint; } Object.assign(node, update); await node.save(); await createAuditLog({ actorId: req.authUser!.userId, actorRole: 'admin', action: 'HOSTING_NODE_UPDATED', entityType: 'HostingNode', entityId: id, metadata: { status: node.status } }); return { success: true, node: safeNodeView(node.toObject()) }; }
  @Delete(':id')
  async remove(@Param('id') id: string, @Req() req: Request, @Res({ passthrough: true }) res: Response) { await connectToDatabase(); const node = await HostingNode.findById(id); if (!node) return this.fail(res, 404, { error: 'Hosting node not found' }); const occupied = await ManagedDatabase.exists({ hostingNodeId: id, status: { $in: ['PENDING', 'PROVISIONING', 'ACTIVE', 'RUNNING', 'SUSPENDED', 'STOPPED'] } }); if (occupied) return this.fail(res, 409, { error: 'Cannot remove an occupied hosting node' }); await HostingNode.deleteOne({ _id: id }); await createAuditLog({ actorId: req.authUser!.userId, actorRole: 'admin', action: 'HOSTING_NODE_DELETED', entityType: 'HostingNode', entityId: id }); return { success: true }; }
  @Post(':id/test') @HttpCode(HttpStatus.OK) async test(@Param('id') id: string, @Res({ passthrough: true }) res: Response) { const node = await HostingNode.findById(id); if (!node) return this.fail(res, 404, { error: 'Hosting node not found' }); const status = await LioranDBAdminClient.forNode(node).getServerStatus(); return { success: true, status }; }
  @Post(':id/cleanup') async cleanup(@Param('id') id: string, @Res({ passthrough: true }) res: Response) { const node = await HostingNode.findById(id); if (!node) return this.fail(res, 404, { error: 'Hosting node not found' }); const result = await LioranDBAdminClient.forNode(node).verifyCleanState(node.serverIdentity); return { success: result.isClean, result }; }
  @Post(':id/purge') async purge(@Param('id') id: string, @Res({ passthrough: true }) res: Response) { const result = await this.reconciliation.resetNode(id); if (!result.success) return this.fail(res, 409, result); return { success: true, result }; }
  private fail<T>(res: Response, status: number, body: T) { res.status(status); return body; }
}

function validateAdminControlPlaneEndpoint(raw: string): string | undefined {
  try {
    const normalized = normalizeControlPlaneUrl(raw);
    const hostname = new URL(normalized).hostname.toLowerCase();
    const approvedDomain = hostname === 'manage.db.liorandb.com' || hostname.endsWith('.manage.db.liorandb.com');
    if (!approvedDomain && !(process.env.NODE_ENV !== 'production' && isLocalhost(hostname))) return undefined;
    return normalized;
  } catch {
    return undefined;
  }
}

function safeNodeView(node: any): Record<string, unknown> {
  const safeFields = ['_id', 'name', 'slug', 'region', 'dbUrl', 'port', 'protocol', 'httpPort', 'grpcUrl', 'grpcPort', 'controlPlaneEndpoint', 'serverIdentity', 'serverVersion', 'healthStatus', 'cleanStatus', 'allocationMode', 'status', 'maxCapacity', 'currentAssignedCount', 'pendingReservations', 'capacityRemaining', 'allocationRevision', 'assignedInstanceId', 'lastHealthCheckAt', 'lastCleanCheckAt', 'lastResetAt', 'lastCredentialRotationAt', 'lastCleanupAttemptAt', 'cleanupFailureReason', 'quarantineReason', 'quarantineCode', 'defaultRootUsername', 'notes', 'adminNotes', 'isDefault', 'createdAt', 'updatedAt'];
  return Object.fromEntries(safeFields.filter((key) => node?.[key] !== undefined).map((key) => [key, node[key]]));
}

function normalizeEndpoint(input: string, fallbackPort: number) {
  const cleaned = String(input).trim().replace(/^(https?:\/\/|grpc:\/\/|liorandb(\+(https?))?:\/\/|mongodb:\/\/)/i, '').split('/')[0].split('?')[0];
  const match = cleaned.match(/^\[?([^\]]+)\]?(?::(\d+))?$/);
  return { host: match?.[1] || cleaned, port: match?.[2] ? Number(match[2]) : fallbackPort };
}
