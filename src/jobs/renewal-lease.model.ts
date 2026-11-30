import { Document, Model, Schema, model, models } from '../database/adapter';

export interface IRenewalLease extends Document { key: string; ownerId: string; leaseUntil: Date; updatedAt: Date; }
const RenewalLeaseSchema = new Schema<IRenewalLease>({ key: { type: String, required: true, unique: true }, ownerId: { type: String, required: true }, leaseUntil: { type: Date, required: true }, updatedAt: { type: Date, required: true, default: () => new Date() } }, { timestamps: { createdAt: true, updatedAt: true } });
const RenewalLease: Model<IRenewalLease> = models.RenewalLease || model<IRenewalLease>('RenewalLease', RenewalLeaseSchema);
export default RenewalLease;
