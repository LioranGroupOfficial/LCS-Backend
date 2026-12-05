function normalizeOrigin(value: string): string | undefined {
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
    if (
      url.pathname !== '/' ||
      url.search ||
      url.hash ||
      url.username ||
      url.password
    )
      return undefined;
    return url.origin;
  } catch {
    return undefined;
  }
}

export function allowedOrigins(): Set<string> {
  const configured = (process.env.CORS_ALLOWED_ORIGINS || '')
    .split(',')
    .map((origin) => normalizeOrigin(origin))
    .filter((origin): origin is string => Boolean(origin));

  const defaults = [
    process.env.APP_URL,
    'https://app.liorandb.com',
    'https://studio.liorandb.com',
    'https://liorandb.com',
    'https://www.liorandb.com',
    ...(process.env.NODE_ENV === 'development'
      ? ['http://localhost:3000', 'http://127.0.0.1:3000']
      : []),
    ...(process.env.NODE_ENV === 'test'
      ? [
          'http://localhost:3000',
          'http://127.0.0.1:3000',
          'http://127.0.0.1:5050',
        ]
      : []),
  ]
    .map((origin) => (origin ? normalizeOrigin(origin) : undefined))
    .filter((origin): origin is string => Boolean(origin));

  return new Set([...defaults, ...configured]);
}
