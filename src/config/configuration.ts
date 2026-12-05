function env(name: string, fallback = ''): string {
  const value = process.env[name] || fallback;
  const trimmed = value.trim();
  return trimmed.length >= 2 && ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'")))
    ? trimmed.slice(1, -1)
    : trimmed;
}

export default () => ({
  nodeEnv: env('NODE_ENV', 'development'),
  port: Number(env('PORT', '5000')),
  appUrl: env('APP_URL'),
  trustProxyHops: Number(env('TRUST_PROXY_HOPS', '1')),
  authAccessTokenTtlSeconds: Number(env('AUTH_ACCESS_TOKEN_TTL_SECONDS', '86400')),
  authRefreshTokenTtlSeconds: Number(env('AUTH_REFRESH_TOKEN_TTL_SECONDS', '604800')),
});

