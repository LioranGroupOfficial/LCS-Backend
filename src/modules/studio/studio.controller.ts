import { Body, Controller, Headers, Options, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { connectToDatabase, HostingNode, ManagedDatabase, StudioHandoff } from '../../database';
import { decrypt, sha256 } from '../../common/crypto';
import { buildStudioConnectionUri } from '../../integrations/liorandb-admin/uri';
import { getSharedTenantLogicalDatabaseName } from '../../integrations/liorandb-admin/shared-hosting';
import { SharedHostingService } from '../shared-hosting/shared-hosting.service';
import { decryptStudioHandoff } from './studio-handoff';

const STUDIO_ORIGIN = 'https://studio.liorandb.com';
function headers(origin?: string): Record<string, string> { return { ...(origin === STUDIO_ORIGIN ? { 'Access-Control-Allow-Origin': STUDIO_ORIGIN } : {}), 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '600', Vary: 'Origin', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }; }

@Controller('api/studio/handoff')
export class StudioController {
  constructor(private readonly sharedHosting: SharedHostingService) {}
  @Options() options(@Req() req: Request, @Res() res: Response) { const origin = req.get('origin'); if (origin && origin !== STUDIO_ORIGIN) return res.status(403).send(); return res.set(headers(origin)).status(204).send(); }
  @Post() async handoff(@Req() req: Request, @Res() res: Response, @Body() body: any) {
    const origin = req.get('origin'); const responseHeaders = headers(origin); if (origin && origin !== STUDIO_ORIGIN) return res.set(responseHeaders).status(403).json({ error: 'Origin not allowed.' });
    try {
      const supplied = typeof body?.handoff === 'string' ? body.handoff : typeof body?.token === 'string' ? body.token : ''; const legacy = /^[a-f0-9]{64}$/i.test(supplied); let payload: any = null; const tokenHash = legacy ? sha256(supplied) : sha256((payload = await decryptStudioHandoff(supplied)).jti); if (!tokenHash) return res.set(responseHeaders).status(401).json({ error: 'Invalid or expired Studio handoff.' });
      await connectToDatabase(); const now = new Date(); const redemption = await StudioHandoff.updateOne({ tokenHash, usedAt: { $exists: false }, expiresAt: { $gt: now } }, { $set: { usedAt: now } }); if (redemption.matchedCount !== 1) return res.set(responseHeaders).status(401).json({ error: 'Invalid or expired Studio handoff.' });
      const handoff = await StudioHandoff.findOne({ tokenHash }).lean(); if (!handoff || (payload && (payload.customerId !== handoff.customerId.toString() || payload.instanceId !== handoff.instanceId.toString() || payload.exp !== Math.floor(new Date(handoff.expiresAt).getTime() / 1000)))) return res.set(responseHeaders).status(401).json({ error: 'Invalid or expired Studio handoff.' });
      const instance: any = await ManagedDatabase.findOne({ _id: handoff.instanceId, customerId: handoff.customerId, status: { $in: ['ACTIVE', 'RUNNING'] } }).lean(); if (!instance?.encryptedConnectionUri) return res.set(responseHeaders).status(409).json({ error: 'The database connection is no longer available.' });
      let databaseName = instance.databaseName?.trim(); if (instance.planId === 'free' || instance.type === 'shared') { const tenantId = instance.sharedTenantId || instance.providerDeploymentId; if (!tenantId) return res.set(responseHeaders).status(409).json({ error: 'The shared tenant connection is no longer available.' }); const owned = await this.sharedHosting.getOwned(instance.customerId.toString(), tenantId, false); if (!['ACTIVE', 'QUOTA_EXCEEDED'].includes(owned.tenant.status)) return res.set(responseHeaders).status(409).json({ error: 'The shared allocation is not active.' }); databaseName = getSharedTenantLogicalDatabaseName(owned.tenant, owned.database?.databaseName || instance.name); }
      if (!databaseName) return res.set(responseHeaders).status(409).json({ error: 'The database connection is no longer available.' }); const node: any = instance.hostingNodeId ? await HostingNode.findById(instance.hostingNodeId).lean() : null; const connectionUri = buildStudioConnectionUri({ allocatedUri: decrypt(instance.encryptedConnectionUri), databaseName, authenticationHost: instance.host || node?.dbUrl || '', authenticationPort: instance.port || node?.port || 0 }); if (payload && (payload.databaseName !== databaseName || payload.connectionUri !== connectionUri)) return res.set(responseHeaders).status(409).json({ error: 'The database connection has changed. Please reopen Studio.' }); return res.set({ ...responseHeaders, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }).json({ connectionUri, databaseName, instanceId: instance._id.toString() });
    } catch { return res.set(responseHeaders).status(401).json({ error: 'Invalid or expired Studio handoff.' }); }
  }
}
