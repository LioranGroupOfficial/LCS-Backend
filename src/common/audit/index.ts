import { connectToDatabase, AuditLog } from '../../database';
import type { AuditAction } from '../../database/models/AuditLog';
import type { UserRole } from '../../database/models/User';

export interface CreateAuditLogParams {
  userId?: string;
  actorId?: string;
  actorRole?: UserRole | 'system';
  action: AuditAction;
  entityType?: string;
  entityId?: string;
  metadata?: Record<string, unknown>;
  ip?: string;
  userAgent?: string;
}

export async function createAuditLog(params: CreateAuditLogParams): Promise<void> {
  try {
    await connectToDatabase();
    await AuditLog.create({
      actorId: params.actorId || params.userId,
      actorRole: params.actorRole,
      action: params.action,
      entityType: params.entityType,
      entityId: params.entityId,
      metadata: params.metadata,
      ip: params.ip,
      userAgent: params.userAgent,
    });
  } catch (err) {
    // Audit log failure must not break the main operation
    console.error('[AuditLog] Failed to create audit log entry:', err);
  }
}

