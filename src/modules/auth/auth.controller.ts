import { Body, Controller, Get, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import {
  ForgotPasswordSchema,
  getZodErrorMessage,
  getZodFieldErrors,
  LoginSchema,
  ResetPasswordSchema,
  SignupSchema,
  VerifyOTPSchema,
} from '../../common/validation/schemas';
import { connectToDatabase, User } from '../../database';
import { AuthService } from './auth.service';
import { SessionService } from './session.service';
import { SessionAuthGuard } from '../../common/guards/auth.guards';
import { RateLimitService } from '../../common/guards/rate-limit.service';

@Controller('api/auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly sessions: SessionService,
    private readonly rateLimit: RateLimitService,
  ) {}

  @Get('me')
  async me(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    this.noStore(res);
    const csrfToken = this.prepareCsrf(req, res);
    let session;
    try { session = await this.sessions.getCurrentUser(req, res); }
    catch (error) {
      if (error instanceof Error && 'code' in error && (error as { code?: string }).code === 'ACCESS_TOKEN_EXPIRED') return { authenticated: false, csrfToken, code: 'ACCESS_TOKEN_EXPIRED' };
      throw error;
    }
    if (!session?.userId) return { authenticated: false, csrfToken };

    await connectToDatabase();
    const user = await User.findById(session.userId)
      .select('_id email role emailVerified isActive accountVerification accountRegistrationPaid')
      .lean();
    if (!user || user.isActive === false) return { authenticated: false, csrfToken };
    return {
      authenticated: true,
      csrfToken,
      user: {
        userId: user._id.toString(),
        email: user.email,
        role: user.role,
        emailVerified: user.emailVerified,
        accountVerified: user.role === 'admin' || user.role === 'support' || user.accountVerification?.feePaid === true || user.accountRegistrationPaid === true,
      },
    };
  }

  @Post('signup')
  async signup(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Body() body: unknown) {
    this.prepareCsrf(req, res);
    const limited = this.rateLimit.check('signup', this.ip(req));
    if (!limited.allowed) return this.withStatus(res, 429, { error: 'Too many signup attempts. Please try again later.' });
    const parsed = SignupSchema.safeParse(body);
    if (!parsed.success) return this.withStatus(res, 400, { error: 'Validation failed', fieldErrors: getZodFieldErrors(parsed.error) });
    const userAgent = req.get('user-agent') || undefined;
    const { userId } = await this.auth.signup(parsed.data.email, parsed.data.password, this.ip(req), userAgent);
    const user = await User.findById(userId).select('_id email role emailVerified isActive accountVerification accountRegistrationPaid sessionVersion').lean();
    if (!user) return this.withStatus(res, 500, { error: 'Account creation did not complete.', code: 'ACCOUNT_CREATION_FAILED' });
    const session = await this.sessions.createSession(user, req, res, this.ip(req), userAgent);
    return { success: true, user: { userId: session.userId, email: session.email, role: session.role, emailVerified: session.emailVerified, accountVerified: session.accountVerified === true } };
  }

  @Post('login')
  async login(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Body() body: unknown) {
    this.prepareCsrf(req, res);
    const limited = this.rateLimit.check('login', this.ip(req));
    if (!limited.allowed) return this.withStatus(res, 429, { error: 'Too many login attempts. Please try again later.' });
    const parsed = LoginSchema.safeParse(body);
    if (!parsed.success) return this.withStatus(res, 400, { error: getZodErrorMessage(parsed.error) });
    const session = await this.auth.login(parsed.data.email, parsed.data.password, this.ip(req), req.get('user-agent') || undefined, req, res);
    return {
      success: true,
      user: {
        userId: session.userId,
        email: session.email,
        role: session.role,
        emailVerified: session.emailVerified,
        accountVerified: session.accountVerified === true,
      },
    };
  }

  @Post('logout')
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    this.noStore(res);
    await this.auth.logout(req, res);
    return { success: true };
  }

  @Post('refresh')
  async refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    this.prepareCsrf(req, res);
    const session = await this.sessions.refresh(req, res);
    return { success: true, user: { userId: session.userId, email: session.email, role: session.role, emailVerified: session.emailVerified, accountVerified: session.accountVerified === true } };
  }

  @Post('verify-email')
  @UseGuards(SessionAuthGuard)
  async verifyEmail(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Body() body: unknown) {
    this.noStore(res);
    const user = req.authUser!;
    const limited = this.rateLimit.check('verify_otp', user.userId);
    if (!limited.allowed) return this.withStatus(res, 429, { error: 'Too many verification attempts. Please request a new code.' });
    const parsed = VerifyOTPSchema.safeParse(body);
    if (!parsed.success) return this.withStatus(res, 400, { error: getZodErrorMessage(parsed.error) });
    const result = await this.auth.verifyEmail(user.userId, parsed.data.otp, this.ip(req), req.get('user-agent') || undefined, req, res);
    if (!result.success) return this.withStatus(res, 400, { error: result.message });
    return { success: true, message: result.message };
  }

  @Post('resend-otp')
  @UseGuards(SessionAuthGuard)
  async resendOtp(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    this.noStore(res);
    const sessionUser = req.authUser!;
    const limited = this.rateLimit.check('resend_otp', sessionUser.userId);
    if (!limited.allowed) return this.withStatus(res, 429, { error: 'Too many resend attempts. Please wait before requesting again.' });
    await connectToDatabase();
    const user = await User.findById(sessionUser.userId);
    if (!user) return this.withStatus(res, 404, { error: 'User not found.' });
    if (user.emailVerified) return this.withStatus(res, 400, { error: 'Email is already verified.' });
    const result = await this.auth.resendOtp(user._id.toString(), user.email);
    if (!result.success) return this.withStatus(res, 429, { error: result.message, cooldownSeconds: result.cooldownSeconds });
    return { success: true, message: result.message };
  }

  @Post('forgot-password')
  async forgotPassword(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Body() body: unknown) {
    this.prepareCsrf(req, res);
    const limited = this.rateLimit.check('forgot_password', this.ip(req));
    if (!limited.allowed) return { success: true };
    const parsed = ForgotPasswordSchema.safeParse(body);
    if (!parsed.success) return this.withStatus(res, 400, { error: getZodErrorMessage(parsed.error) });
    await this.auth.requestReset(parsed.data.email, this.ip(req));
    return { success: true };
  }

  @Post('reset-password')
  async resetPassword(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Body() body: unknown) {
    this.prepareCsrf(req, res);
    const limited = this.rateLimit.check('reset_password', this.ip(req));
    if (!limited.allowed) return this.withStatus(res, 429, { error: 'Too many attempts. Please try again later.' });
    const parsed = ResetPasswordSchema.safeParse(body);
    if (!parsed.success) return this.withStatus(res, 400, { error: getZodErrorMessage(parsed.error) });
    const result = await this.auth.reset(parsed.data.token, parsed.data.password, this.ip(req), req.get('user-agent') || undefined);
    if (!result.success) return this.withStatus(res, 400, { error: result.message });
    return { success: true, message: result.message };
  }

  private ip(req: Request): string {
    return req.get('x-forwarded-for')?.split(',')[0]?.trim() || req.ip || 'unknown';
  }

  private withStatus<T>(res: Response, status: number, body: T): T {
    res.status(status);
    return body;
  }

  private prepareCsrf(req: Request, res: Response): string {
    this.noStore(res);
    const token = this.sessions.ensureCsrfToken(req, res);
    res.setHeader('X-CSRF-Token', token);
    res.setHeader('Cache-Control', 'no-store');
    return token;
  }

  private noStore(res: Response): void {
    res.setHeader('Cache-Control', 'no-store');
  }
}

