import { Injectable } from '@nestjs/common';
import RenewalLease from './renewal-lease.model';

@Injectable()
export class RenewalLeaseService {
  async acquire(key: string, ownerId: string, leaseMs: number): Promise<boolean> { const now = new Date(); const until = new Date(Date.now() + leaseMs); const lease = await RenewalLease.findOneAndUpdate({ key, $or: [{ leaseUntil: { $lte: now } }, { leaseUntil: { $exists: false } }] }, { $set: { ownerId, leaseUntil: until } }, { upsert: true, returnDocument: 'after' }); return lease?.ownerId === ownerId && lease.leaseUntil.getTime() === until.getTime(); }
  async release(key: string, ownerId: string) { await RenewalLease.findOneAndUpdate({ key, ownerId }, { $set: { leaseUntil: new Date(0) } }); }
}
