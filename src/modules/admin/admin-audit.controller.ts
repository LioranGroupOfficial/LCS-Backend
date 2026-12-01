import { Controller, Get, Query, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { connectToDatabase, AuditLog } from '../../database';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard, SessionAuthGuard } from '../../common/guards/auth.guards';

@Controller('api/admin/audit')
@UseGuards(SessionAuthGuard, RolesGuard)
@Roles('admin')
export class AdminAuditController {
  @Get()
  async list(@Query() query: Record<string, string>, @Res({ passthrough: true }) res: Response) {
    res.setHeader('Cache-Control', 'private, no-store');
    await connectToDatabase();
    const limitValue = Number(query.limit || 10);
    const limit = Number.isInteger(limitValue) && limitValue > 0 ? Math.min(limitValue, 100) : 10;
    const filter: Record<string, unknown> = {};
    if (query.action) filter.action = query.action.slice(0, 80);
    if (query.actorId) filter.actorId = query.actorId;
    if (query.entityType) filter.entityType = query.entityType.slice(0, 80);
    if (query.entityId) filter.entityId = query.entityId.slice(0, 160);
    if (query.from) filter.createdAt = { ...(filter.createdAt as object || {}), $gte: new Date(query.from) };
    if (query.to) filter.createdAt = { ...(filter.createdAt as object || {}), $lte: new Date(query.to) };

    if (query.cursor) {
      const cursor = decodeCursor(query.cursor);
      if (cursor) {
        filter.$and = [
          ...(Array.isArray(filter.$and) ? filter.$and : []),
          { $or: [{ createdAt: { $lt: cursor.createdAt } }, { createdAt: cursor.createdAt, _id: { $lt: cursor.id } }] },
        ];
      }
    }

    const logs = await AuditLog.find(filter)
      .select('_id actorId actorRole action entityType entityId createdAt')
      .sort({ createdAt: -1, _id: -1 })
      .limit(limit + 1)
      .lean<any[]>();
    const hasMore = logs.length > limit;
    const items = hasMore ? logs.slice(0, limit) : logs;
    const last = items.at(-1);
    return {
      success: true,
      items,
      pagination: {
        limit,
        hasMore,
        nextCursor: hasMore && last ? encodeCursor(last.createdAt, last._id) : null,
      },
    };
  }
}

function encodeCursor(createdAt: unknown, id: unknown): string {
  return Buffer.from(JSON.stringify({ createdAt: new Date(createdAt as string).toISOString(), id: String(id) }), 'utf8').toString('base64url');
}

function decodeCursor(value: string): { createdAt: string; id: string } | null {
  try {
    const decoded = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as { createdAt?: unknown; id?: unknown };
    if (typeof decoded.createdAt !== 'string' || typeof decoded.id !== 'string' || !Number.isFinite(Date.parse(decoded.createdAt)) || decoded.id.length > 128) return null;
    return { createdAt: new Date(decoded.createdAt).toISOString(), id: decoded.id };
  } catch {
    return null;
  }
}
