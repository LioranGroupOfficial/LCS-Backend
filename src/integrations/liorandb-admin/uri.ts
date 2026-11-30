/**
 * Native LioranDB Connection URI Generator & Parser
 *
 * Implements the Dashboard's canonical @liorandb/driver connection scheme:
 *   liorandb://username:password@host:port/
 *
 * Also supports:
 *   liorandb+http://, liorandb+https://, http://, https://, grpc://
 *
 * Handles RFC-3986 percent-encoding for usernames and passwords containing
 * special characters (@, :, /, ?, #, %, &, etc.). Database names are carried
 * separately as allocation metadata.
 */

export type LioranDBScheme =
  | 'liorandb'
  | 'liorandb+http'
  | 'liorandb+https'
  | 'http'
  | 'https'
  | 'grpc';

function rfc3986Encode(str: string): string {
  return encodeURIComponent(str).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
}

export interface LioranDBConnectionUriOptions {
  username?: string;
  password?: string;
  host: string;
  port?: number;
  database?: string;
  databaseName?: string;
  scheme?: LioranDBScheme;
  tls?: boolean;
  transport?: 'grpc' | 'http' | 'auto';
  allowHttpFallback?: boolean;
  appName?: string;
  authSource?: string;
  options?: Record<string, string | number | boolean>;
  /** Already encoded user-info from an existing URI. Server-side use only. */
  encodedUsername?: string;
  /** Already encoded user-info from an existing URI. Server-side use only. */
  encodedPassword?: string;
}

export interface ParsedLioranDBUri {
  scheme: LioranDBScheme;
  username?: string;
  password?: string;
  host: string;
  port: number;
  database: string;
  databaseName: string;
  tls?: boolean;
  transport?: 'grpc' | 'http' | 'auto';
  allowHttpFallback?: boolean;
  appName?: string;
  authSource?: string;
  options: Record<string, string>;
  raw: string;
}

/**
 * Builds the single canonical minimal LioranDB connection URI. Legacy options
 * remain accepted by callers but are intentionally not emitted.
 */
export function buildLioranDBConnectionUri(options: LioranDBConnectionUriOptions): string {
  const scheme = 'liorandb';
  let host = (options.host || '127.0.0.1').trim();

  // Strip any leading protocol accidentally passed in host
  host = host.replace(/^(https?:\/\/|grpc:\/\/|liorandb(\+(https?))?:\/\/|mongodb:\/\/)/i, '');
  host = host.split('/')[0].split('?')[0];

  let port = options.port;
  if (host.startsWith('[')) {
    const closingBracket = host.indexOf(']');
    if (closingBracket < 0) throw new Error('Invalid LioranDB hostname.');
    const bracketPort = host.slice(closingBracket + 1);
    host = host.slice(1, closingBracket);
    if (!port && bracketPort.startsWith(':')) {
      port = Number.parseInt(bracketPort.slice(1), 10);
    }
  } else if (host.split(':').length === 2) {
    const [hostPart, portPart] = host.split(':');
    if (/^\d+$/.test(portPart)) {
      host = hostPart;
      if (!port) port = Number.parseInt(portPart, 10);
    }
  }

  // Format IPv6 hosts
  if (host.includes(':') && !host.startsWith('[')) {
    host = `[${host}]`;
  }

  const normalizedPort = port === undefined ? 27018 : port;
  if (!Number.isInteger(normalizedPort) || normalizedPort < 1 || normalizedPort > 65535) {
    throw new Error('Invalid LioranDB port.');
  }
  let userInfo = '';
  if (options.username && options.password !== undefined) {
    const encodedUser = options.encodedUsername || rfc3986Encode(options.username);
    const encodedPass = options.encodedPassword || rfc3986Encode(options.password);
    userInfo = `${encodedUser}:${encodedPass}@`;
  }

  return `${scheme}://${userInfo}${host}:${normalizedPort}/`;
}

/** Normalize any supported stored URI into the Dashboard's minimal form. */
export function canonicalizeLioranDBConnectionUri(
  uri: string,
  hostOverride?: string,
  portOverride?: number,
): string {
  const parsed = parseLioranDBConnectionUri(uri);
  if (!parsed.username || parsed.password === undefined) {
    throw new Error('LioranDB credentials are unavailable.');
  }
  const rawUrl = new URL(parsed.raw);
  return buildLioranDBConnectionUri({
    username: parsed.username,
    password: parsed.password,
    encodedUsername: rawUrl.username,
    encodedPassword: rawUrl.password,
    host: hostOverride?.trim() || parsed.host,
    port: portOverride || parsed.port,
  });
}

/**
 * Parses and validates a native LioranDB connection URI according to driver specifications.
 */
export function parseLioranDBConnectionUri(uri: string): ParsedLioranDBUri {
  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch (err) {
    throw new Error(`Invalid LioranDB connection URI format: ${(err as Error).message}`);
  }

  const rawProtocol = parsed.protocol.replace(/:$/, '') as LioranDBScheme;
  const allowedSchemes: LioranDBScheme[] = [
    'liorandb',
    'liorandb+http',
    'liorandb+https',
    'http',
    'https',
    'grpc',
  ];

  if (!allowedSchemes.includes(rawProtocol)) {
    throw new Error(`Unsupported LioranDB URI scheme: '${rawProtocol}'. Expected 'liorandb://'`);
  }

  const username = parsed.username ? decodeURIComponent(parsed.username) : undefined;
  const password = parsed.password ? decodeURIComponent(parsed.password) : undefined;
  const host = parsed.hostname;
  const port = parsed.port ? parseInt(parsed.port, 10) : 27018;
  const database = parsed.pathname ? decodeURIComponent(parsed.pathname.replace(/^\/+/, '')) || 'default' : 'default';

  const tlsParam = parsed.searchParams.get('tls');
  const tls = tlsParam === 'true' ? true : tlsParam === 'false' ? false : undefined;
  const transportParam = parsed.searchParams.get('transport');
  const transport = transportParam === 'grpc' || transportParam === 'http' || transportParam === 'auto' ? transportParam : undefined;
  const fallbackParam = parsed.searchParams.get('allowHttpFallback');
  const allowHttpFallback = fallbackParam === 'true' ? true : fallbackParam === 'false' ? false : undefined;
  const appName = parsed.searchParams.get('appName') || undefined;
  const authSource = parsed.searchParams.get('authSource') || undefined;

  const optionsMap: Record<string, string> = {};
  parsed.searchParams.forEach((val, key) => {
    optionsMap[key] = val;
  });

  return {
    scheme: rawProtocol,
    username,
    password,
    host,
    port,
    database,
    databaseName: database,
    tls,
    transport,
    allowHttpFallback,
    appName,
    authSource,
    options: optionsMap,
    raw: uri,
  };
}

/**
 * Builds the explicit, canonical gRPC URI used by Studio from an allocated URI.
 * Studio is gRPC-only, so the endpoint must come from the verified gRPC
 * allocation fields rather than the saved HTTP/fallback endpoint.
 */
export function buildStudioConnectionUri(options: {
  allocatedUri: string;
  databaseName: string;
  authenticationHost: string;
  authenticationPort: number;
}): string {
  const parsed = parseLioranDBConnectionUri(options.allocatedUri);
  if (!options.databaseName.trim()) {
    throw new Error('Database name is unavailable.');
  }
  const credentials = `${parsed.username || ''}${parsed.password || ''}`;
  if (
    !parsed.username ||
    parsed.password === undefined ||
    /[<>]|\$\{|[\u2022\u2014\u25cf]/.test(credentials) ||
    /^\*+$/.test(parsed.password) ||
    /^(?:REPLACE_WITH_.*|YOUR_PASSWORD|REDACTED)$/i.test(parsed.password)
  ) {
    throw new Error('Missing LioranDB credentials.');
  }

  const host = options.authenticationHost.trim();
  const port = options.authenticationPort;
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Verified authentication endpoint is unavailable.');
  }

  const rawUrl = new URL(parsed.raw);
  return buildLioranDBConnectionUri({
    scheme: 'liorandb',
    username: parsed.username,
    password: parsed.password,
    encodedUsername: rawUrl.username,
    encodedPassword: rawUrl.password,
    host,
    port,
  });
}

/**
 * Safely masks database credentials in a URI for logging or display.
 */
export function maskLioranDBConnectionUri(uri: string): string {
  try {
    const parsed = new URL(uri);
    if (parsed.password) {
      parsed.password = '*****';
    }
    return parsed.toString();
  } catch {
    return uri.replace(/:([^@/]+)@/, ':*****@');
  }
}

