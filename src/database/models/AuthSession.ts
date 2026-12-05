import { Document, Model, Schema, model, models } from '../adapter';

export interface IAuthSession extends Document {
  sessionId: string;
  userId: string;
  tokenFamilyId: string;
  refreshTokenHash: string;
  previousRefreshTokenHash?: string;
  previousRefreshTokenExpiresAt?: Date;
  createdAt: Date;
  updatedAt: Date;
  expiresAt: Date;
  lastUsedAt: Date;
  revokedAt?: Date;
  revocationReason?: string;
  userAgent?: string;
  ip?: string;
}

const AuthSessionSchema = new Schema<IAuthSession>({
  sessionId: { type: String, required: true, unique: true, index: true },
  userId: { type: String, required: true, index: true },
  tokenFamilyId: { type: String, required: true, index: true },
  refreshTokenHash: { type: String, required: true, unique: true, index: true },
  previousRefreshTokenHash: { type: String, index: true },
  previousRefreshTokenExpiresAt: { type: Date, index: true },
  createdAt: { type: Date, required: true },
  updatedAt: { type: Date, required: true },
  expiresAt: { type: Date, required: true, index: true },
  lastUsedAt: { type: Date, required: true },
  revokedAt: { type: Date, index: true },
  revocationReason: { type: String },
  userAgent: { type: String },
  ip: { type: String },
}, { timestamps: false, collection: 'auth_sessions' });

export const AuthSession: Model<IAuthSession> = models.AuthSession || model<IAuthSession>('AuthSession', AuthSessionSchema);
export default AuthSession;
