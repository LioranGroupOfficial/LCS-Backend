/**
 * Jest-only boundary double. The real driver is ESM and is intentionally not
 * loaded by the unit/integration process. This double cannot reach a network.
 */
export const DRIVER_ERROR_CODES = {
  CONFLICT: 'LDB_CONFLICT',
  COLLECTION_NOT_FOUND: 'LDB_COLLECTION_NOT_FOUND',
};

export class ConfigurationError extends Error { name = 'ConfigurationError'; }
export class ConnectionError extends Error { name = 'ConnectionError'; }
export class NotFoundError extends Error { name = 'NotFoundError'; }

export function parseConnectionString(uri: string): { scheme: string; host: string; port: number; database: string; isLoopbackHost: boolean } {
  const parsed = new URL(uri);
  const port = Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80));
  return {
    scheme: parsed.protocol.replace(':', ''),
    host: parsed.hostname,
    port,
    database: parsed.pathname.replace(/^\//, ''),
    isLoopbackHost: ['127.0.0.1', 'localhost', '::1'].includes(parsed.hostname),
  };
}

export class LioranDBClient {
  constructor(public readonly uri: string, public readonly options: Record<string, unknown> = {}) {}
  async connect(): Promise<void> { throw new ConnectionError('Synthetic driver disabled in Jest.'); }
  isConnected(): boolean { return false; }
  async close(): Promise<void> {}
  async createDatabase(): Promise<void> {}
  db(): never { throw new ConnectionError('Synthetic driver disabled in Jest.'); }
}
