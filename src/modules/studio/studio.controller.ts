import { Body, Controller, Options, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { connectToDatabase, HostingNode, ManagedDatabase, StudioHandoff } from '../../database';
import { decrypt, sha256 } from '../../common/crypto';
import { RateLimitService } from '../../common/guards/rate-limit.service';
import { buildStudioConnectionUri } from '../../integrations/liorandb-admin/uri';
import { getSharedTenantLogicalDatabaseName } from '../../integrations/liorandb-admin/shared-hosting';
import { SharedHostingService } from '../shared-hosting/shared-hosting.service';
import { decryptStudioHandoff } from './studio-handoff';

const STUDIO_ORIGIN = 'https://studio.liorandb.com';
function responseHeaders(origin?: string): Record<string, string> {
  return { ...(origin === STUDIO_ORIGIN ? { 'Access-Control-Allow-Origin': STUDIO_ORIGIN } : {}), 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '600', Vary: 'Origin', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };
}

@Controller('api/studio/handoff')
export class StudioController {
  constructor(private readonly sharedHosting: SharedHostingService, private readonly rateLimit: RateLimitService) {}

  @Options()
  options(@Req() req: Request, @Res() res: Response) {
    const origin = req.get('origin');
    if (origin && origin !== STUDIO_ORIGIN) return res.status(403).send();
    return res.set(responseHeaders(origin)).status(204).send();
  }

  @Post()
  async handoff(@Req() req: Request, @Res() res: Response, @Body() body: unknown) {
    const origin = req.get('origin');
    const headers = responseHeaders(origin);
    console.info('[StudioHandoff] request received', JSON.stringify({ requestId: req.correlationId, origin: origin || 'none', contentType: req.get('content-type') || 'none' }));
    if (origin && origin !== STUDIO_ORIGIN) {
      console.warn('[StudioHandoff] rejection', JSON.stringify({ requestId: req.correlationId, stage: 'origin_validation', reason: 'origin_not_allowed' }));
      return res.set(headers).status(403).json({ error: 'Origin not allowed.' });
    }
    const limited = this.rateLimit.check('studio_exchange', req.ip || 'unknown');
    if (!limited.allowed) return res.set({ ...headers, 'Retry-After': String(Math.max(1, Math.ceil((limited.resetAt.getTime() - Date.now()) / 1000))) }).status(429).json({ error: 'Too many Studio handoff attempts.', code: 'RATE_LIMITED' });
    try {
      const supplied = typeof (body as { token?: unknown })?.token === 'string' ? (body as { token: string }).token : '';
      const payload = await decryptStudioHandoff(supplied);
      const tokenHash = sha256(payload.jti);
      await connectToDatabase();
      const now = new Date();
      const redemption = await StudioHandoff.updateOne({ tokenHash, usedAt: { $exists: false }, expiresAt: { $gt: now } }, { $set: { usedAt: now } });
      if (redemption.matchedCount !== 1) {
        console.warn('[StudioHandoff] rejection', JSON.stringify({ requestId: req.correlationId, stage: 'replay_protection', reason: 'token_missing_used_or_expired' }));
        return res.set(headers).status(401).json({ error: 'Invalid or expired Studio handoff.', code: 'HANDOFF_REPLAYED' });
      }
      const handoff = await StudioHandoff.findOne({ tokenHash }).lean();
      if (!handoff || payload.customerId !== handoff.customerId.toString() || payload.instanceId !== handoff.instanceId.toString() || payload.exp !== Math.floor(new Date(handoff.expiresAt).getTime() / 1000)) {
        console.warn('[StudioHandoff] rejection', JSON.stringify({ requestId: req.correlationId, stage: 'ownership_validation', reason: 'token_metadata_mismatch' }));
        return res.set(headers).status(401).json({ error: 'Invalid or expired Studio handoff.', code: 'HANDOFF_INVALID' });
      }
      const instance: any = await ManagedDatabase.findOne({ _id: handoff.instanceId, $or: [{ customerId: handoff.customerId }, { userId: handoff.customerId }], status: { $in: ['ACTIVE', 'RUNNING'] } }).lean();
      if (!instance?.encryptedConnectionUri) return res.set(headers).status(409).json({ error: 'The database connection is no longer available.', code: 'ALLOCATION_UNAVAILABLE' });
      let databaseName = instance.databaseName?.trim();
      if (instance.planId === 'free' || instance.type === 'shared') {
        const tenantId = instance.sharedTenantId || instance.providerDeploymentId;
        if (!tenantId) return res.set(headers).status(409).json({ error: 'The shared tenant connection is no longer available.', code: 'ALLOCATION_UNAVAILABLE' });
        const owned = await this.sharedHosting.getOwned(instance.customerId.toString(), tenantId, false);
        if (!['ACTIVE', 'QUOTA_EXCEEDED'].includes(owned.tenant.status)) return res.set(headers).status(409).json({ error: 'The shared allocation is not active.', code: 'ALLOCATION_INACTIVE' });
        databaseName = getSharedTenantLogicalDatabaseName(owned.tenant, owned.database?.databaseName || instance.name);
      }
      if (!databaseName) return res.set(headers).status(409).json({ error: 'The database connection is no longer available.', code: 'ALLOCATION_UNAVAILABLE' });
      const node: any = instance.hostingNodeId ? await HostingNode.findById(instance.hostingNodeId).lean() : null;
      const connectionUri = buildStudioConnectionUri({ allocatedUri: decrypt(instance.encryptedConnectionUri), databaseName, authenticationHost: instance.host || node?.dbUrl || '', authenticationPort: instance.port || node?.port || 0 });
      if (payload.databaseName !== databaseName || payload.connectionUri !== connectionUri) return res.set(headers).status(409).json({ error: 'The database connection has changed. Please reopen Studio.', code: 'ALLOCATION_CHANGED' });
      console.info('[StudioHandoff] token redemption succeeded', JSON.stringify({ requestId: req.correlationId, instanceId: instance._id.toString(), deploymentMode: instance.type === 'shared' || instance.planId === 'free' ? 'shared' : 'dedicated' }));
      return res.set(headers).json({ uri: connectionUri, connectionUri, databaseName, instanceId: instance._id.toString(), customerId: payload.customerId, jti: payload.jti, deploymentMode: instance.type === 'shared' || instance.planId === 'free' ? 'shared' : 'dedicated' });
    } catch (error) {
      console.warn('[StudioHandoff] rejection', JSON.stringify({ requestId: req.correlationId, stage: 'token_decryption_or_validation', reason: error instanceof Error ? error.message : 'unknown' }));
      return res.set(headers).status(401).json({ error: 'Invalid or expired Studio handoff.', code: 'HANDOFF_INVALID' });
    }
  }
}
