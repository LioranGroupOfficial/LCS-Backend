import type { NextFunction, Request, Response } from 'express';

export function securityHeadersMiddleware(_req: Request, res: Response, next: NextFunction): void {
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (process.env.NODE_ENV === 'production') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' https://checkout.razorpay.com https://*.razorpay.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; connect-src 'self' https://*.razorpay.com wss:; frame-src 'self' https://api.razorpay.com https://*.razorpay.com;"
  );
  // API responses may contain identity, authorization, billing, or customer
  // data. Keep them out of shared and browser caches by default; endpoints
  // that intentionally expose public data can override this explicitly.
  if (_req.path.startsWith('/api/')) {
    res.setHeader('Cache-Control', 'private, no-store');
  }
  next();
}

