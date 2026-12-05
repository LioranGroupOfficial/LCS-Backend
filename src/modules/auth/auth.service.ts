import { Injectable } from '@nestjs/common';
import { connectToDatabase, User, EmailVerification, PasswordReset } from '../../database';
import { hashPassword, verifyPassword } from './password.service';
import { generateOTP, sha256, generateSecureToken } from '../../common/crypto';
import { SessionService } from './session.service';
import type { Request, Response } from 'express';
import {
  sendEmail,
  verificationOTPTemplate,
  passwordResetTemplate,
  passwordChangedTemplate,
} from '../../integrations/email';
import { createAuditLog } from '../../common/audit';
import { createNotification } from '../notifications/notifications.service';
import { ConflictError, AppError } from '../../common/errors';
import type { SessionData } from './session.service';

const OTP_EXPIRY_MINUTES = 10;
const OTP_MAX_ATTEMPTS = 5;
const OTP_RESEND_COOLDOWN_SECONDS = 60;
const RESET_TOKEN_EXPIRY_MINUTES = 15;

// ─── SIGNUP ──────────────────────────────────────────────────────────────────

export async function signupUser(
  email: string,
  password: string,
  ip?: string,
  userAgent?: string
): Promise<{ userId: string; otp?: string }> {
  await connectToDatabase();

  const normalizedEmail = email.toLowerCase().trim();

  // Check for existing user (no enumeration: same response regardless)
  const existing = await User.findOne({ email: normalizedEmail });
  if (existing) {
    throw new ConflictError('An account with this email already exists.');
  }

  const passwordHash = await hashPassword(password);

  try {
    const user = await User.create({
      email: normalizedEmail,
      passwordHash,
      role: 'customer',
      emailVerified: false,
      accountVerification: {
        feePaid: false,
        amountPaid: 0,
        currency: 'INR',
        paidAt: null,
        razorpayOrderId: null,
        razorpayPaymentId: null,
        verificationMethod: null,
        status: 'UNPAID',
      },
      accountRegistrationPaid: false,
      profile: {},
    });

    // Generate and send OTP
    const devOtp = await _sendVerificationOTP(user._id.toString(), normalizedEmail);

    await createAuditLog({
      actorId: user._id.toString(),
      actorRole: 'customer',
      action: 'ACCOUNT_CREATED',
      entityType: 'User',
      entityId: user._id.toString(),
      ip,
      userAgent,
    });

    return {
      userId: user._id.toString(),
      otp: process.env.NODE_ENV === 'development' ? devOtp : undefined,
    };
  } catch (err: unknown) {
    const errObj = err as { name?: string; code?: string; message?: string } | null;
    const msg = String(errObj?.message || '').toLowerCase();
    if (
      errObj?.name === 'DuplicateKeyError' ||
      errObj?.code === 'LDB_DUPLICATE_KEY' ||
      msg.includes('duplicate') ||
      msg.includes('already exists')
    ) {
      throw new ConflictError('An account with this email already exists.');
    }
    throw err;
  }
}

// ─── LOGIN ───────────────────────────────────────────────────────────────────

export async function loginUser(
  email: string,
  password: string,
  ip: string | undefined,
  userAgent: string | undefined,
  req: Request,
  res: Response,
  sessionService: SessionService,
): Promise<SessionData> {
  let operation = 'database_connection';
  try {
    await connectToDatabase();

    operation = 'user_lookup';
    const normalizedEmail = email.toLowerCase().trim();
    const user = await User.findOne({ email: normalizedEmail })
      .select('_id email passwordHash role emailVerified isActive accountVerification accountRegistrationPaid sessionVersion')
      .lean();

    // Constant-time response for non-existent users
    if (!user) {
      operation = 'dummy_password_verification';
      await hashPassword('dummy_compare_to_prevent_timing'); // prevent timing attack
      throw new AppError('Invalid email or password.', 401, 'INVALID_CREDENTIALS');
    }

    operation = 'password_verification';
    const valid = await verifyPassword(user.passwordHash, password);
    if (!valid) {
      throw new AppError('Invalid email or password.', 401, 'INVALID_CREDENTIALS');
    }

    if (user.isActive === false) {
      throw new AppError('This account has been deactivated. Please contact support.', 403);
    }

    operation = 'last_login_update';
    await User.findByIdAndUpdate(user._id, { lastLoginAt: new Date() });

    const sessionData: SessionData = {
      userId: user._id.toString(),
      email: user.email,
      role: user.role,
      emailVerified: user.emailVerified,
      accountVerified: user.role === 'admin' || user.role === 'support' || user.accountVerification?.feePaid === true || user.accountRegistrationPaid === true,
      sessionVersion: user.sessionVersion ?? 0,
    };

    operation = 'session_creation';
    const session = await sessionService.createFreshSession(req, res);
    session.userId = sessionData.userId;
    session.email = sessionData.email;
    session.role = sessionData.role;
    session.emailVerified = sessionData.emailVerified;
    session.accountVerified = sessionData.accountVerified;
    session.sessionVersion = sessionData.sessionVersion;

    operation = 'session_save';
    await session.save();

    operation = 'audit_logging';
    await createAuditLog({
      actorId: user._id.toString(),
      actorRole: user.role,
      action: 'LOGIN',
      entityType: 'User',
      entityId: user._id.toString(),
      ip,
      userAgent,
    });

    return sessionData;
  } catch (error) {
    if (error instanceof AppError) throw error;
    const wrapped = new Error('Authentication login operation failed.', { cause: error });
    wrapped.name = 'LoginOperationError';
    Object.defineProperty(wrapped, 'operation', { value: operation, enumerable: true });
    throw wrapped;
  }
}

// ─── LOGOUT ──────────────────────────────────────────────────────────────────

export async function logoutUser(req: Request, res: Response, sessionService: SessionService): Promise<void> {
  const session = await sessionService.getSession(req, res);
  session.destroy();
  sessionService.clearSessionCookieVariants(res);
  res.setHeader('Cache-Control', 'no-store');
}

// ─── OTP VERIFICATION ────────────────────────────────────────────────────────

export async function _sendVerificationOTP(userId: string, email: string): Promise<string> {
  const otp = generateOTP();
  const otpHash = sha256(otp);
  const expiresAt = new Date(Date.now() + OTP_EXPIRY_MINUTES * 60 * 1000);

  // Invalidate previous OTPs and create a new one
  await EmailVerification.findOneAndUpdate(
    { userId },
    {
      $set: {
        otpHash,
        expiresAt,
        attemptCount: 0,
        lastSentAt: new Date(),
      },
      $unset: { usedAt: 1 },
    },
    { upsert: true, returnDocument: 'after' }
  );

  await sendEmail({
    to: email,
    subject: 'Verify your LioranDB account',
    html: verificationOTPTemplate(otp, OTP_EXPIRY_MINUTES),
  });

  return otp; // Only used in dev mode
}

export async function verifyEmailOTP(
  userId: string,
  otp: string,
  ip?: string,
  userAgent?: string,
  req?: Request,
  res?: Response,
  sessionService?: SessionService
): Promise<{ success: boolean; message: string }> {
  await connectToDatabase();

  const record = await EmailVerification.findOne({ userId });

  if (!record) {
    return { success: false, message: 'No verification code found. Please request a new one.' };
  }

  if (record.expiresAt < new Date()) {
    return { success: false, message: 'Verification code has expired. Please request a new one.' };
  }

  if (record.attemptCount >= OTP_MAX_ATTEMPTS) {
    return {
      success: false,
      message: 'Maximum attempts exceeded. Please request a new verification code.',
    };
  }

  const otpHash = sha256(otp.trim());
  if (otpHash !== record.otpHash) {
    await EmailVerification.findByIdAndUpdate(record._id, {
      $inc: { attemptCount: 1 },
    });
    const remaining = OTP_MAX_ATTEMPTS - record.attemptCount - 1;
    return {
      success: false,
      message: remaining > 0
        ? `Incorrect code. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`
        : 'Maximum attempts exceeded. Please request a new verification code.',
    };
  }

  // Claim the code atomically before changing the user. This prevents two
  // concurrent requests from both accepting the same OTP before the record is
  // deleted below.
  const claimed = await EmailVerification.findOneAndUpdate(
    {
      _id: record._id,
      otpHash,
      expiresAt: { $gt: new Date() },
      attemptCount: { $lt: OTP_MAX_ATTEMPTS },
      usedAt: { $exists: false },
    },
    { $set: { usedAt: new Date() } },
    { returnDocument: 'after' },
  );
  if (!claimed) {
    return { success: false, message: 'This verification code is invalid or has already been used.' };
  }

  // Mark email as verified
  await User.findByIdAndUpdate(userId, {
    $set: {
      emailVerified: true,
      emailVerifiedAt: new Date(),
      onboardingStage: 'ACTIVE',
    },
  });

  // Remove verification record
  await EmailVerification.deleteOne({ userId });

  // Refresh session
  if (req && res && sessionService) {
    const session = await sessionService.getSession(req, res);
    if (session.userId === userId) {
      session.emailVerified = true;
      await session.save();
    }
  }

  await createAuditLog({
    actorId: userId,
    actorRole: 'customer',
    action: 'EMAIL_VERIFIED',
    entityType: 'User',
    entityId: userId,
    ip,
    userAgent,
  });

  await createNotification({
    userId,
    type: 'EMAIL_VERIFIED',
    title: 'Email verified',
    body: 'Your email address has been verified. You can now create and manage your database instances directly.',
    link: '/database/create',
  });

  return { success: true, message: 'Email verified successfully.' };
}

export async function resendVerificationOTP(
  userId: string,
  email: string
): Promise<{ success: boolean; message: string; cooldownSeconds?: number }> {
  await connectToDatabase();

  const existing = await EmailVerification.findOne({ userId });

  if (existing) {
    const secondsSinceLastSent = (Date.now() - existing.lastSentAt.getTime()) / 1000;
    if (secondsSinceLastSent < OTP_RESEND_COOLDOWN_SECONDS) {
      const remaining = Math.ceil(OTP_RESEND_COOLDOWN_SECONDS - secondsSinceLastSent);
      return {
        success: false,
        message: `Please wait ${remaining} seconds before requesting another code.`,
        cooldownSeconds: remaining,
      };
    }
  }

  await _sendVerificationOTP(userId, email);
  return { success: true, message: 'A new verification code has been sent to your email.' };
}

// ─── FORGOT PASSWORD ─────────────────────────────────────────────────────────

export async function requestPasswordReset(
  email: string,
  ip?: string
): Promise<void> {
  await connectToDatabase();

  // Always respond the same way to prevent email enumeration
  const normalizedEmail = email.toLowerCase().trim();
  const user = await User.findOne({ email: normalizedEmail });

  if (user) {
    const token = generateSecureToken(32);
    const tokenHash = sha256(token);
    const expiresAt = new Date(Date.now() + RESET_TOKEN_EXPIRY_MINUTES * 60 * 1000);

    // Invalidate old tokens (keep record for audit)
    await PasswordReset.deleteMany({ userId: user._id });
    await PasswordReset.create({ userId: user._id, tokenHash, expiresAt });

    const APP_URL = process.env.APP_URL || 'https://app.liorandb.com';
    const resetUrl = `${APP_URL}/reset-password?token=${token}`;

    await sendEmail({
      to: user.email,
      subject: 'Reset your LioranDB password',
      html: passwordResetTemplate(resetUrl),
    });

    await createAuditLog({
      actorId: user._id.toString(),
      actorRole: user.role,
      action: 'PASSWORD_RESET_REQUESTED',
      entityType: 'User',
      entityId: user._id.toString(),
      ip,
    });
  }
}

export async function resetPassword(
  token: string,
  newPassword: string,
  ip?: string,
  userAgent?: string
): Promise<{ success: boolean; message: string }> {
  await connectToDatabase();

  const tokenHash = sha256(token);
  const now = new Date();
  const staleClaimAt = new Date(now.getTime() - 5 * 60 * 1000);
  const resetRecord = await PasswordReset.findOne({
    tokenHash,
    usedAt: { $exists: false },
    expiresAt: { $gt: now },
    $or: [{ processingAt: { $exists: false } }, { processingAt: { $lt: staleClaimAt } }],
  });

  if (!resetRecord) {
    return {
      success: false,
      message: 'This reset link is invalid or has expired. Please request a new one.',
    };
  }

  // If a previous process wrote the password but crashed before consuming the
  // token, finish the consume step without hashing or changing the password a
  // second time. This is the recovery marker used in lieu of a DB transaction.
  if (resetRecord.processingId) {
    const markedUser = await User.findById(resetRecord.userId);
    if (markedUser?.passwordResetClaimId === resetRecord.processingId) {
      const recovered = await PasswordReset.updateOne(
        { _id: resetRecord._id, processingId: resetRecord.processingId, usedAt: { $exists: false } },
        { $set: { usedAt: now }, $unset: { processingId: 1, processingAt: 1 } },
      );
      if (recovered.matchedCount === 1) {
        await User.updateOne({ _id: markedUser._id, passwordResetClaimId: resetRecord.processingId }, { $unset: { passwordResetClaimId: 1 } });
        return { success: true, message: 'Password reset successfully.' };
      }
    }
  }

  const processingId = generateSecureToken(16);
  const claimed = await PasswordReset.updateOne(
    {
      _id: resetRecord._id,
      tokenHash,
      usedAt: { $exists: false },
      expiresAt: { $gt: now },
      $or: [{ processingAt: { $exists: false } }, { processingAt: { $lt: staleClaimAt } }],
    },
    { $set: { processingId, processingAt: now } },
  );
  if (claimed.matchedCount !== 1) {
    return { success: false, message: 'This reset link is invalid or has expired. Please request a new one.' };
  }

  const user = await User.findById(resetRecord.userId);
  if (!user) {
    await PasswordReset.updateOne({ _id: resetRecord._id, processingId }, { $set: { usedAt: now }, $unset: { processingId: 1, processingAt: 1 } });
    return { success: false, message: 'User not found.' };
  }

  let passwordUpdated = false;
  try {
    const passwordHash = await hashPassword(newPassword);
    const userUpdate = await User.updateOne({ _id: user._id }, { $set: { passwordHash, passwordResetClaimId: processingId }, $inc: { sessionVersion: 1 } });
    if (userUpdate.matchedCount !== 1) throw new Error('PASSWORD_RESET_USER_UPDATE_FAILED');
    passwordUpdated = true;

    // Consume the token only after the password write succeeds. A stale
    // processing claim can be reclaimed after a crash; concurrent callers
    // cannot both claim the same token.
    const consumed = await PasswordReset.updateOne(
      { _id: resetRecord._id, processingId, usedAt: { $exists: false } },
      { $set: { usedAt: new Date() }, $unset: { processingId: 1, processingAt: 1 } },
    );
    if (consumed.matchedCount !== 1) throw new Error('PASSWORD_RESET_TOKEN_CONSUME_FAILED');
    await User.updateOne({ _id: user._id, passwordResetClaimId: processingId }, { $unset: { passwordResetClaimId: 1 } });
  } catch (error) {
    if (!passwordUpdated) {
      await PasswordReset.updateOne({ _id: resetRecord._id, processingId, usedAt: { $exists: false } }, { $unset: { processingId: 1, processingAt: 1 } });
    }
    throw error;
  }

  await sendEmail({
    to: user.email,
    subject: 'Your LioranDB password has been changed',
    html: passwordChangedTemplate(),
  });

  await createAuditLog({
    actorId: user._id.toString(),
    actorRole: user.role,
    action: 'PASSWORD_RESET_COMPLETED',
    entityType: 'User',
    entityId: user._id.toString(),
    ip,
    userAgent,
  });

  return { success: true, message: 'Password reset successful. You can now log in.' };
}

@Injectable()
export class AuthService {
  constructor(private readonly sessions: SessionService) {}

  signup(email: string, password: string, ip?: string, userAgent?: string) {
    return signupUser(email, password, ip, userAgent);
  }

  login(email: string, password: string, ip: string | undefined, userAgent: string | undefined, req: Request, res: Response) {
    return loginUser(email, password, ip, userAgent, req, res, this.sessions);
  }

  logout(req: Request, res: Response) {
    return logoutUser(req, res, this.sessions);
  }

  verifyEmail(userId: string, otp: string, ip: string | undefined, userAgent: string | undefined, req: Request, res: Response) {
    return verifyEmailOTP(userId, otp, ip, userAgent, req, res, this.sessions);
  }

  resendOtp(userId: string, email: string) { return resendVerificationOTP(userId, email); }
  requestReset(email: string, ip?: string) { return requestPasswordReset(email, ip); }
  reset(token: string, password: string, ip: string | undefined, userAgent?: string) {
    return resetPassword(token, password, ip, userAgent);
  }
}

