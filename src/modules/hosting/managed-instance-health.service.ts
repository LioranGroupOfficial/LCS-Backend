import { Injectable, Logger } from '@nestjs/common';
import { HostingNode } from '../../database';
import { LioranDBAdminClient } from '../../integrations/liorandb-admin/client';
import { LioranDBAdminError, sanitizeErrorForLog } from '../../integrations/liorandb-admin/errors';

export const MANAGED_HEALTH_CONFIG = {
  connectionDeadlineMs: 2000,
  requestDeadlineMs: 3000,
  cacheTtlMs: 15000,
  circuitCooldownMs: 30000,
  failureThreshold: 3,
} as const;

export type ManagedHealthStatus = 'unknown' | 'checking' | 'healthy' | 'degraded' | 'unreachable' | 'stopped' | 'maintenance';
export interface ManagedHealthResult {
  instanceId: string;
  status: ManagedHealthStatus;
  reachable: boolean;
  checkedAt: string;
  lastSuccessfulCheckAt: string | null;
  error: { code: string; message: string; retryable: boolean } | null;
  metrics: null;
}

interface Entry { result?: ManagedHealthResult; lastSuccess: string | null; failures: number; openedAt: number; inFlight?: Promise<ManagedHealthResult>; lastUsed: number }

@Injectable()
export class ManagedInstanceHealthService {
  private readonly logger = new Logger(ManagedInstanceHealthService.name);
  private readonly entries = new Map<string, Entry>();

  async checkNode(nodeId: string, force = false): Promise<ManagedHealthResult> {
    const node = await HostingNode.findById(nodeId).lean();
    if (!node) throw new LioranDBAdminError('Hosting node not found.', { statusCode: 404, code: 'HOSTING_NODE_NOT_FOUND' });
    return this.check(node, force);
  }

  private async check(node: any, force: boolean): Promise<ManagedHealthResult> {
    const id = String(node._id);
    const now = Date.now();
    const entry = this.entries.get(id) || { failures: 0, openedAt: 0, lastSuccess: null, lastUsed: now };
    entry.lastUsed = now;
    if (!force && entry.result && now - Date.parse(entry.result.checkedAt) < MANAGED_HEALTH_CONFIG.cacheTtlMs) return entry.result;
    if (!force && entry.failures >= MANAGED_HEALTH_CONFIG.failureThreshold && now - entry.openedAt < MANAGED_HEALTH_CONFIG.circuitCooldownMs) {
      return this.unreachable(id, entry, 'INSTANCE_UNREACHABLE');
    }
    if (entry.inFlight) return entry.inFlight;
    entry.inFlight = this.probe(node, entry).finally(() => { entry.inFlight = undefined; this.prune(); });
    this.entries.set(id, entry);
    return entry.inFlight;
  }

  private async probe(node: any, entry: Entry): Promise<ManagedHealthResult> {
    const id = String(node._id);
    try {
      const status = await LioranDBAdminClient.forNode(node).getServerStatus({ timeoutMs: MANAGED_HEALTH_CONFIG.requestDeadlineMs, retries: 0 });
      const checkedAt = new Date().toISOString();
      entry.failures = 0; entry.openedAt = 0; entry.lastSuccess = checkedAt;
      const state: ManagedHealthStatus = status.status === 'HEALTHY' ? 'healthy' : status.status === 'MAINTENANCE' ? 'maintenance' : 'degraded';
      return this.save(id, entry, { instanceId: status.instanceId || id, status: state, reachable: true, checkedAt, lastSuccessfulCheckAt: checkedAt, error: null, metrics: null });
    } catch (error) {
      entry.failures += 1; entry.openedAt = entry.failures >= MANAGED_HEALTH_CONFIG.failureThreshold ? Date.now() : entry.openedAt;
      this.logger.debug(`Managed instance health probe failed: ${JSON.stringify({ instanceId: id, ...sanitizeErrorForLog(error) })}`);
      return this.unreachable(id, entry, error instanceof LioranDBAdminError && error.statusCode === 401 ? 'INSTANCE_AUTHENTICATION_FAILED' : 'INSTANCE_UNREACHABLE');
    }
  }

  private unreachable(id: string, entry: Entry, code: string): ManagedHealthResult {
    return this.save(id, entry, { instanceId: id, status: 'unreachable', reachable: false, checkedAt: new Date().toISOString(), lastSuccessfulCheckAt: entry.lastSuccess, error: { code, message: code === 'INSTANCE_AUTHENTICATION_FAILED' ? 'The instance credentials could not be accepted.' : 'Unable to connect to this instance.', retryable: code !== 'INSTANCE_AUTHENTICATION_FAILED' }, metrics: null });
  }

  private save(id: string, entry: Entry, result: ManagedHealthResult) { entry.result = result; this.entries.set(id, entry); return result; }
  private prune() { if (this.entries.size <= 1000) return; for (const [id, entry] of this.entries) if (!entry.inFlight && Date.now() - entry.lastUsed > MANAGED_HEALTH_CONFIG.cacheTtlMs * 4) this.entries.delete(id); }
}
