/**
 * Authoritative LioranDB Rust Server Admin Control Plane Client
 *
 * Implements direct HTTP integration against the Rust server control plane:
 *   - Authentication via Bearer token (Admin & SuperAdmin roles)
 *   - Real server status, version, uptime, storage, and health
 *   - Real database user management (create, delete, password reset, permissions)
 *   - Real root credential rotation (/v1/admin/root/rotate)
 *   - Real full server reset (/v1/admin/instance/reset)
 *   - Zero simulated/mock responses in production
 */

import { generateSecureToken } from '../../common/crypto';
import {
  ApiEnvelope,
  RustAdminStatusData,
  RustUserSafeView,
  RustGeneratedCredential,
  LioranDBServerStatus,
  LioranDBUser,
  CreateUserParams,
  CreateUserResult,
  ResetPasswordResult,
  RotateRootResult,
  ResetInstanceResult,
  RustProvisionInstanceResponse,
  PurgeAndResetTenantResult,
  CleanStateResult,
  RustCleanStateResponse,
  CleanVerificationStatus,
  LioranDBAdminRequestOptions,
  CustomerReadinessResult,
} from './types';
import {
  LioranDBAdminError,
  LioranDBAuthenticationError,
  LioranDBForbiddenError,
  LioranDBNotFoundError,
  LioranDBTimeoutError,
  LioranDBConflictError,
  LioranDBResetError,
  LioranDBUnreachableError,
  classifyNetworkError,
} from './errors';
import {
  normalizeControlPlaneUrl,
  resolveControlPlaneEndpoint,
  resolveControlPlaneToken,
} from './url';
import {
  parseSharedHostingStatus,
  parseSharedHostingStorage,
  parseTenant,
  parseTenantUsage,
} from './shared-hosting';
import type {
  CreateTenantInput,
  CreateTenantResult,
  PatchTenantInput,
  RustSharedHostingStatus,
  RustSharedHostingStorage,
  RustTenant,
  RustTenantUsage,
  TenantActionResult,
  TenantCredentialRotation,
} from './tenant-types';
import type { IManagedDatabase } from '../../database/models/ManagedDatabase';
import type { IHostingNode } from '../../database/models/HostingNode';

export interface LioranDBClientOptions {
  instanceId?: string;
  instanceName?: string;
  endpoint: string;
  controlPlaneToken?: string;
  gatewayToken?: string;
  timeoutMs?: number;
}

export const SYSTEM_DATABASES = new Set([
  '_system',
  'system',
  'admin',
  'local',
  '_lioran_system',
]);
export const SYSTEM_COLLECTIONS = new Set([
  'system_state',
  '_system_state',
  '_schema',
  'system_catalog',
  '_system',
  'system_users',
  'system_tables',
]);
export const SYSTEM_USERS = new Set([
  'admin',
  'root',
  '_system',
  'lioran_admin',
]);

export type CleanupStage =
  | 'HEALTH_INSPECTION'
  | 'CLEAN_STATE_INSPECTION'
  | 'CLEANUP_REQUESTED'
  | 'CLEANUP_STARTED'
  | 'PRE_CLEANUP_INSPECTION'
  | 'ACCESS_REVOCATION'
  | 'LOCK_NODE'
  | 'ENGINE_RESET'
  | 'RESET_CONFIRMED'
  | 'ROOT_CREDENTIAL_ROTATION'
  | 'OLD_CREDENTIAL_INVALIDATION_CHECK'
  | 'POST_CLEANUP_VERIFICATION'
  | 'VERIFICATION_PASSED'
  | 'VERIFICATION_FAILED'
  | 'NODE_RELEASE'
  | 'NODE_QUARANTINE';

export interface CleanupLogPayload {
  stage: CleanupStage;
  instanceId?: string;
  nodeId?: string;
  endpoint?: string;
  resetResponseStatus?: string;
  residualCollectionCount?: number;
  residualDocumentCount?: number;
  residualCustomerUserCount?: number;
  oldCredentialsValid?: boolean;
  isClean?: boolean;
  failureReason?: string | null;
  details?: Record<string, unknown>;
}

export function logCleanupStage(payload: CleanupLogPayload): void {
  // Sanitize details to guarantee sensitive tokens or passwords never appear in logs
  let sanitizedDetails: Record<string, unknown> | undefined;
  if (payload.details && typeof payload.details === 'object') {
    sanitizedDetails = {};
    for (const [k, v] of Object.entries(payload.details)) {
      if (/password|token|secret|credential|key/i.test(k)) {
        sanitizedDetails[k] = '[REDACTED]';
      } else {
        sanitizedDetails[k] = v;
      }
    }
  }

  const logEntry = {
    timestamp: new Date().toISOString(),
    level:
      payload.isClean === false || payload.failureReason ? 'error' : 'info',
    scope: 'TENANT_CLEANUP',
    instanceId: payload.instanceId,
    nodeId: payload.nodeId,
    endpoint: payload.endpoint,
    stage: payload.stage,
    resetResponseStatus: payload.resetResponseStatus,
    residualCollectionCount: payload.residualCollectionCount,
    residualDocumentCount: payload.residualDocumentCount,
    residualCustomerUserCount: payload.residualCustomerUserCount,
    oldCredentialsValid: payload.oldCredentialsValid,
    isClean: payload.isClean,
    failureReason: payload.failureReason || null,
    details: sanitizedDetails,
  };
  console.log(`[CleanupLifecycle] ${JSON.stringify(logEntry)}`);
}

export function formatResidualResourceItem(item: unknown): string {
  if (typeof item === 'string') return item;
  if (!item || typeof item !== 'object') return String(item);
  const obj = item as Record<string, unknown>;
  const type = obj.resource_type || obj.type || obj.kind || '';
  const idOrName =
    obj.name || obj.id || obj.identifier || obj.username || obj.database || '';
  if (type && idOrName) return `${type} '${idOrName}'`;
  if (idOrName) return String(idOrName);
  try {
    return JSON.stringify(obj);
  } catch {
    return '[Resource Object]';
  }
}

export function formatResidualCustomerResources(residuals: unknown): string[] {
  if (!residuals) return [];
  if (Array.isArray(residuals)) {
    return residuals.map(formatResidualResourceItem);
  }
  if (typeof residuals === 'object') {
    const entries: string[] = [];
    for (const [key, val] of Object.entries(
      residuals as Record<string, unknown>,
    )) {
      if (Array.isArray(val) && val.length > 0) {
        entries.push(
          `${key}: [${val.map(formatResidualResourceItem).join(', ')}]`,
        );
      } else if (typeof val === 'number' && val > 0) {
        entries.push(`${key}: ${val}`);
      } else if (val) {
        entries.push(`${key}: ${formatResidualResourceItem(val)}`);
      }
    }
    return entries.length > 0 ? entries : [JSON.stringify(residuals)];
  }
  return [String(residuals)];
}

export function normalizeRole(role?: string): string {
  const normalized = (role || '')
    .trim()
    .toLowerCase()
    .replace(/[-_\s]/g, '');
  if (normalized === 'readwrite' || normalized === 'rw') return 'read_write';
  if (normalized === 'readonly' || normalized === 'read' || normalized === 'ro')
    return 'read_only';
  if (
    normalized === 'writeonly' ||
    normalized === 'write' ||
    normalized === 'wo'
  )
    return 'write_only';
  if (
    normalized === 'admin' ||
    normalized === 'superadmin'
  )
    return 'admin';
  if (normalized === 'dbadmin' || normalized === 'databaseadmin') {
    return 'database_admin';
  }
  return role || 'read_write';
}

export const CUSTOMER_DATABASE_ROLES = [
  'database_admin',
  'read_write',
  'read_only',
  'write_only',
] as const;

export function assertCustomerDatabaseRole(role?: string): string {
  const normalized = normalizeRole(role || 'read_write');
  if (!CUSTOMER_DATABASE_ROLES.includes(normalized as (typeof CUSTOMER_DATABASE_ROLES)[number])) {
    throw new LioranDBAdminError(
      'Only database-scoped customer roles may be assigned to allocation users.',
      { code: 'INVALID_CUSTOMER_DATABASE_ROLE', statusCode: 400 },
    );
  }
  return normalized;
}

export class LioranDBAdminClient {
  public readonly instanceId?: string;
  public readonly instanceName?: string;
  public readonly endpoint: string;
  private controlPlaneToken?: string;
  private gatewayToken?: string;
  private timeoutMs: number;
  private lastRequestId?: string;

  constructor(options: LioranDBClientOptions & { token?: string }) {
    this.instanceId = options.instanceId;
    this.instanceName = options.instanceName;
    this.endpoint = normalizeControlPlaneUrl(options.endpoint);
    this.controlPlaneToken = options.controlPlaneToken || options.token;
    this.gatewayToken =
      options.gatewayToken ||
      process.env.LIORANDB_MANAGEMENT_GATEWAY_TOKEN?.trim() ||
      undefined;
    this.timeoutMs = options.timeoutMs || 10000;
  }

  /**
   * Factory method: instantiate client from a ManagedDatabase document.
   * Can accept an optional HostingNode document or resolve from populated instance.hostingNodeId.
   */
  public static forInstance(
    instance: Partial<IManagedDatabase> & {
      _id: unknown;
      name?: string;
      host?: string;
      port?: number;
      controlPlaneEndpoint?: string;
      encryptedControlPlaneCredential?: string;
      hostingNodeId?: unknown;
    },
    node?: Partial<IHostingNode> | null,
  ): LioranDBAdminClient {
    // 1. Check if node is provided or populated on instance
    const populatedNode =
      node ||
      (instance.hostingNodeId &&
      typeof instance.hostingNodeId === 'object' &&
      ('encryptedControlPlaneToken' in instance.hostingNodeId ||
        'controlPlaneEndpoint' in instance.hostingNodeId ||
        'dbUrl' in instance.hostingNodeId)
        ? (instance.hostingNodeId as unknown as Partial<IHostingNode>)
        : null);

    const token = resolveControlPlaneToken(populatedNode || instance);
    const endpoint = resolveControlPlaneEndpoint(populatedNode || instance);
    const gatewayToken = process.env.LIORANDB_MANAGEMENT_GATEWAY_TOKEN?.trim();

    return new LioranDBAdminClient({
      instanceId: String(instance._id),
      instanceName: instance.name,
      endpoint,
      controlPlaneToken: token,
      gatewayToken,
      timeoutMs: 10000,
    });
  }

  /**
   * Asynchronous factory method: automatically resolves and populates HostingNode if needed.
   */
  public static async forInstanceAsync(
    instance: Partial<IManagedDatabase> & {
      _id: unknown;
      name?: string;
      host?: string;
      port?: number;
      controlPlaneEndpoint?: string;
      encryptedControlPlaneCredential?: string;
      hostingNodeId?: unknown;
    },
  ): Promise<LioranDBAdminClient> {
    if (
      instance.hostingNodeId &&
      typeof instance.hostingNodeId === 'object' &&
      ('encryptedControlPlaneToken' in instance.hostingNodeId ||
        'controlPlaneEndpoint' in instance.hostingNodeId)
    ) {
      return LioranDBAdminClient.forInstance(
        instance,
        instance.hostingNodeId as unknown as Partial<IHostingNode>,
      );
    }

    if (instance.hostingNodeId) {
      try {
        const { default: HostingNode } =
          await import('../../database/models/HostingNode');
        const node = await HostingNode.findById(instance.hostingNodeId).lean();
        if (node) {
          return LioranDBAdminClient.forInstance(
            instance,
            node as Partial<IHostingNode>,
          );
        }
      } catch (err) {
        console.warn(
          '[ControlPlane] Failed to lookup hosting node by ID for instance:',
          (err as Error).message,
        );
      }
    }

    // Attempt lookup by host
    if (instance.host) {
      try {
        const { default: HostingNode } =
          await import('../../database/models/HostingNode');
        const node = await HostingNode.findOne({ dbUrl: instance.host }).lean();
        if (node) {
          return LioranDBAdminClient.forInstance(
            instance,
            node as Partial<IHostingNode>,
          );
        }
      } catch (err) {
        console.warn(
          '[ControlPlane] Failed to lookup hosting node by host for instance:',
          (err as Error).message,
        );
      }
    }

    return LioranDBAdminClient.forInstance(instance);
  }

  /**
   * Factory method: instantiate client from a HostingNode document.
   */
  public static forNode(
    node: Partial<IHostingNode> & {
      _id: unknown;
      name?: string;
      dbUrl?: string;
      httpPort?: number;
      controlPlaneEndpoint?: string;
      encryptedControlPlaneToken?: string;
      serverIdentity?: string;
    },
  ): LioranDBAdminClient {
    // 1. Resolve per-node decrypted control plane token (highest precedence)
    const token = resolveControlPlaneToken(node);
    const endpoint = resolveControlPlaneEndpoint(node);
    const gatewayToken = process.env.LIORANDB_MANAGEMENT_GATEWAY_TOKEN?.trim();

    return new LioranDBAdminClient({
      instanceId: node.serverIdentity || String(node._id),
      instanceName: node.name,
      endpoint,
      controlPlaneToken: token,
      gatewayToken,
      timeoutMs: 10000,
    });
  }

  /**
   * Internal HTTP dispatcher handling dual-layer authentication, timeouts, request IDs, retries, and ApiEnvelope parsing.
   */
  private async dispatch<T>(options: LioranDBAdminRequestOptions): Promise<T> {
    if (/\.grpc\.liorandb\.com$/i.test(new URL(this.endpoint).hostname)) {
      throw new LioranDBAdminError(
        'Management operations cannot target a gRPC hostname.',
        { code: 'GRPC_MANAGEMENT_ENDPOINT_FORBIDDEN', statusCode: 500 },
      );
    }
    const requestId = `req_${Date.now()}_${generateSecureToken(4)}`;
    const path = options.path.startsWith('/')
      ? options.path
      : `/${options.path}`;
    const url = `${this.endpoint}${path}`;
    const method = options.method || 'GET';
    const timeout = options?.timeoutMs || this.timeoutMs;
    const maxRetries = options.retries ?? (method === 'GET' ? 1 : 0);

    let lastError: unknown;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeout);

      try {
        this.lastRequestId = requestId;
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-Request-Id': requestId,
        };

        // Layer 1: Caddy Management Gateway Authentication Header
        const effectiveGatewayToken =
          this.gatewayToken ||
          process.env.LIORANDB_MANAGEMENT_GATEWAY_TOKEN?.trim();
        if (effectiveGatewayToken) {
          headers['X-Lioran-Gateway-Token'] = effectiveGatewayToken;
        }

        // Layer 2: LioranDB Control-Plane Bearer Token
        if (this.controlPlaneToken) {
          headers['Authorization'] = `Bearer ${this.controlPlaneToken}`;
        }

        if (options.idempotencyKey) {
          headers['X-Idempotency-Key'] = options.idempotencyKey;
        }

        const response = await fetch(url, {
          method,
          headers,
          body:
            options.body !== undefined
              ? JSON.stringify(options.body)
              : undefined,
          signal: controller.signal,
        });

        clearTimeout(timer);

        const responseText = await response.text().catch(() => '');
        let envelope: ApiEnvelope<T> | null = null;

        try {
          if (responseText) {
            envelope = JSON.parse(responseText) as ApiEnvelope<T>;
          }
        } catch {
          // Non-JSON response
        }

        // Distinct handling for HTTP 401 (Bearer token auth failure) vs HTTP 403 (Gateway auth or forbidden role)
        if (response.status === 401) {
          const targetId = this.instanceName || this.instanceId || 'unknown';
          console.warn(
            `[ControlPlane] Bearer authentication failed (HTTP 401) on ${method} ${path} [target: ${targetId}, endpoint: ${this.endpoint}]. Layer: LIORANDB_BEARER_AUTH`,
          );
          const errMsg =
            envelope?.error?.message ||
            'Control plane bearer token authentication failed (HTTP 401). Verify the node control plane token.';
          throw new LioranDBAuthenticationError(errMsg, { requestId });
        }

        if (response.status === 403) {
          const targetId = this.instanceName || this.instanceId || 'unknown';
          const isCaddyGateway =
            !envelope?.error?.code ||
            responseText.toLowerCase().includes('gateway') ||
            responseText.toLowerCase().includes('caddy') ||
            responseText.toLowerCase().includes('forbidden');
          const layer = isCaddyGateway
            ? 'CADDY_MANAGEMENT_GATEWAY'
            : 'LIORANDB_AUTHORIZATION';
          console.warn(
            `[ControlPlane] Access forbidden (HTTP 403) on ${method} ${path} [target: ${targetId}, endpoint: ${this.endpoint}]. Layer: ${layer}`,
          );
          const errMsg =
            envelope?.error?.message ||
            (isCaddyGateway
              ? 'Management gateway authentication failed (HTTP 403). Check X-Lioran-Gateway-Token and permissions.'
              : 'Control plane authorization failed (HTTP 403). Insufficient permissions.');
          throw new LioranDBForbiddenError(errMsg, { requestId });
        }

        if (response.status === 404) {
          const errMsg =
            envelope?.error?.message || `Resource not found at ${path}`;
          throw new LioranDBNotFoundError(errMsg, { requestId });
        }

        if (response.status === 409) {
          const errMsg =
            envelope?.error?.message ||
            `Resource conflict performing ${method} on ${path}`;
          throw new LioranDBConflictError(errMsg, { requestId });
        }

        if (!response.ok) {
          const targetId = this.instanceName || this.instanceId || 'unknown';
          console.warn(
            `[ControlPlane] Server returned HTTP ${response.status} on ${method} ${path} [target: ${targetId}, endpoint: ${this.endpoint}]`,
          );
          const errMsg =
            envelope?.error?.message ||
            `Server returned HTTP ${response.status}: ${responseText}`;
          const errCode = envelope?.error?.code || 'SERVER_ERROR';
          throw new LioranDBAdminError(errMsg, {
            statusCode: response.status,
            code: errCode,
            requestId,
          });
        }

        if (envelope && envelope.error) {
          throw new LioranDBAdminError(envelope.error.message, {
            code: envelope.error.code,
            requestId,
          });
        }

        if (path === '/v1/admin/instance/provision') {
          const data = envelope?.data;
          console.info(
            '[ControlPlane] Provisioning response received',
            JSON.stringify({
              endpoint: this.endpoint,
              httpStatus: response.status,
              requestId,
              fieldNames:
                data && typeof data === 'object'
                  ? Object.keys(data as object).sort()
                  : [],
              hasGeneratedPassword: Boolean(
                data &&
                typeof data === 'object' &&
                'generated_password' in data &&
                (data as Record<string, unknown>).generated_password,
              ),
              connectionFieldNames:
                data &&
                typeof data === 'object' &&
                (data as Record<string, unknown>).connection &&
                typeof (data as Record<string, unknown>).connection === 'object'
                  ? Object.keys(
                      (data as Record<string, unknown>).connection as object,
                    ).sort()
                  : [],
            }),
          );
        }

        // Return data from envelope or raw parsed payload
        if (envelope && envelope.data !== undefined && envelope.data !== null) {
          return envelope.data;
        }

        if (envelope) {
          return envelope as unknown as T;
        }

        return {} as T;
      } catch (err: unknown) {
        clearTimeout(timer);
        lastError = err;

        if (
          err instanceof Error &&
          (err.name === 'AbortError' || err.message.includes('timeout'))
        ) {
          const targetId = this.instanceName || this.instanceId || 'unknown';
          console.warn(
            `[ControlPlane] Request timeout on ${method} ${path} [target: ${targetId}, endpoint: ${this.endpoint}] after ${timeout}ms`,
          );
          lastError = new LioranDBTimeoutError(
            `Control plane request to ${path} timed out after ${timeout}ms`,
            { requestId, cause: err },
          );
        } else if (
          err instanceof TypeError &&
          (err.message.includes('fetch failed') ||
            err.message.includes('ECONNREFUSED') ||
            err.message.includes('ENOTFOUND'))
        ) {
          const targetId = this.instanceName || this.instanceId || 'unknown';
          const networkCode = classifyNetworkError(err);
          console.warn(
            `[ControlPlane] ${networkCode} on ${method} ${path} [target: ${targetId}, endpoint: ${this.endpoint}]`,
          );
          lastError = new LioranDBUnreachableError(
            `Cannot connect to LioranDB server (${networkCode}).`,
            {
              requestId,
              cause: err,
              code: networkCode,
            },
          );
        }

        // Retry only GET requests on transient network issues
        if (
          attempt < maxRetries &&
          (method === 'GET' || options.idempotencyKey)
        ) {
          const delay = Math.pow(2, attempt) * 200;
          await new Promise((r) => setTimeout(r, delay));
          continue;
        }
        break;
      }
    }

    throw lastError;
  }

  /**
   * Verifies a newly provisioned customer allocation through the Rust REST
   * data API. This intentionally does not instantiate the database SDK: SDK
   * transport selection is reserved for customer-facing application traffic.
   * Routes are the Rust contract: /auth/login, /auth/me, /databases and
   * /databases/:database/collections.
   */
  public async verifyCustomerReadiness(params: {
    database: string;
    username: string;
    password: string;
  }): Promise<CustomerReadinessResult> {
    const login = await this.dispatchWithoutControlPlaneToken<{
      access_token?: string;
    }>({
      path: '/v1/auth/login',
      method: 'POST',
      body: { username: params.username, password: params.password },
      retries: 0,
    });
    const accessToken = login?.access_token;
    if (!accessToken) {
      throw new LioranDBAuthenticationError(
        'Customer REST login did not return an access token.',
      );
    }

    await this.dispatchWithBearer<Record<string, unknown>>(
      '/v1/auth/me',
      accessToken,
    );
    const databases = await this.dispatchWithBearer<unknown>(
      '/v1/databases',
      accessToken,
    );
    const visibleDatabases = Array.isArray(databases)
      ? databases.map(String)
      : [];
    if (!visibleDatabases.includes(params.database)) {
      throw new LioranDBNotFoundError(
        `Customer database '${params.database}' is not visible to the authenticated user.`,
      );
    }

    await this.dispatchWithBearer<unknown>(
      `/v1/databases/${encodeURIComponent(params.database)}/collections`,
      accessToken,
    );
    return {
      database: params.database,
      username: params.username,
      authenticated: true,
      databaseVisible: true,
      permissionsVerified: true,
      ready: true,
      routes: [
        '/v1/auth/login',
        '/v1/auth/me',
        '/v1/databases',
        `/v1/databases/${encodeURIComponent(params.database)}/collections`,
      ],
    };
  }

  private async dispatchWithoutControlPlaneToken<T>(
    options: LioranDBAdminRequestOptions,
  ): Promise<T> {
    return this.dispatchWithBearer<T>(options.path, undefined, options);
  }

  private async dispatchWithBearer<T>(
    path: string,
    bearerToken?: string,
    options?: LioranDBAdminRequestOptions,
  ): Promise<T> {
    const requestId = `req_${Date.now()}_${generateSecureToken(4)}`;
    const controller = new AbortController();
    const timeout = options?.timeoutMs || this.timeoutMs;
    const timer = setTimeout(() => controller.abort(), timeout);
    const normalizedPath = path.startsWith('/') ? path : `/${path}`;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'X-Request-Id': requestId,
    };
    const gatewayToken =
      this.gatewayToken ||
      process.env.LIORANDB_MANAGEMENT_GATEWAY_TOKEN?.trim();
    if (gatewayToken) headers['X-Lioran-Gateway-Token'] = gatewayToken;
    if (bearerToken) headers.Authorization = `Bearer ${bearerToken}`;
    try {
      const response = await fetch(`${this.endpoint}${normalizedPath}`, {
        method: options?.method || 'GET',
        headers,
        body:
          options?.body === undefined
            ? undefined
            : JSON.stringify(options.body),
        signal: controller.signal,
      });
      const text = await response.text();
      let envelope: ApiEnvelope<T> | null = null;
      try {
        envelope = text ? (JSON.parse(text) as ApiEnvelope<T>) : null;
      } catch {
        /* handled below */
      }
      if (response.status === 401)
        throw new LioranDBAuthenticationError(
          envelope?.error?.message || 'Customer REST authentication failed.',
          { requestId },
        );
      if (response.status === 403)
        throw new LioranDBForbiddenError(
          envelope?.error?.message || 'Customer REST permission denied.',
          { requestId },
        );
      if (!response.ok)
        throw new LioranDBAdminError(
          envelope?.error?.message ||
            `REST request failed with HTTP ${response.status}.`,
          {
            statusCode: response.status,
            code: envelope?.error?.code || 'REST_REQUEST_FAILED',
            requestId,
          },
        );
      if (envelope?.error)
        throw new LioranDBAdminError(envelope.error.message, {
          code: envelope.error.code,
          requestId,
        });
      return (envelope?.data ?? {}) as T;
    } catch (error) {
      if (error instanceof LioranDBAdminError) throw error;
      if (error instanceof Error && error.name === 'AbortError')
        throw new LioranDBTimeoutError(
          `REST request to ${normalizedPath} timed out.`,
          { requestId, cause: error },
        );
      throw new LioranDBUnreachableError(
        `Cannot reach management REST endpoint for ${normalizedPath}.`,
        { requestId, cause: error },
      );
    } finally {
      clearTimeout(timer);
    }
  }

  // ==========================================
  // Public Authoritative Control Plane Operations
  // ==========================================

  /** Shared-hosting control-plane status. Path: GET /v1/control/shared-hosting */
  public async getSharedHostingStatus(): Promise<RustSharedHostingStatus> {
    const payload = await this.dispatch<unknown>({
      path: '/v1/control/shared-hosting',
      method: 'GET',
    });
    return parseSharedHostingStatus(payload);
  }

  /** Shared-hosting storage accounting. Path: GET /v1/control/shared-hosting/storage */
  public async getSharedHostingStorage(): Promise<RustSharedHostingStorage> {
    const payload = await this.dispatch<unknown>({
      path: '/v1/control/shared-hosting/storage',
      method: 'GET',
    });
    return parseSharedHostingStorage(payload);
  }

  /** Durable shared tenant registry. Path: GET /v1/control/tenants */
  public async listSharedTenants(): Promise<RustTenant[]> {
    const payload = await this.dispatch<unknown>({
      path: '/v1/control/tenants',
      method: 'GET',
    });
    if (!Array.isArray(payload)) {
      throw new LioranDBAdminError(
        'Control plane returned an invalid tenant list response.',
        {
          code: 'INVALID_CONTROL_PLANE_RESPONSE',
          statusCode: 502,
        },
      );
    }
    return payload.map((tenant) => parseTenant(tenant));
  }

  /** Provision a tenant. Retries are only enabled when an idempotency key is supplied. */
  public async createSharedTenant(
    input: CreateTenantInput,
    idempotencyKey: string,
  ): Promise<CreateTenantResult> {
    const payload = await this.dispatch<unknown>({
      path: '/v1/control/tenants',
      method: 'POST',
      body: input,
      idempotencyKey,
      timeoutMs: 30000,
    });
    const raw = (payload as { tenant?: unknown })?.tenant ?? payload;
    return {
      tenant: parseTenant(raw),
      credentials: (
        payload as { credentials?: { username: string; password: string } }
      )?.credentials,
      instance: (
        payload as {
          instance?: {
            type: string;
            memory_limit_bytes: number;
            cpu_limit_cores: number;
          };
        }
      )?.instance,
    };
  }

  public async getSharedTenant(tenantId: string): Promise<RustTenant> {
    const payload = await this.dispatch<unknown>({
      path: `/v1/control/tenants/${encodeURIComponent(tenantId)}`,
      method: 'GET',
    });
    return parseTenant(payload);
  }

  public async updateSharedTenant(
    tenantId: string,
    input: PatchTenantInput,
  ): Promise<RustTenant> {
    const payload = await this.dispatch<unknown>({
      path: `/v1/control/tenants/${encodeURIComponent(tenantId)}`,
      method: 'PATCH',
      body: input,
    });
    return parseTenant(payload);
  }

  public async deleteSharedTenant(
    tenantId: string,
  ): Promise<TenantActionResult> {
    return this.dispatch<TenantActionResult>({
      path: `/v1/control/tenants/${encodeURIComponent(tenantId)}`,
      method: 'DELETE',
    });
  }

  public async suspendSharedTenant(tenantId: string): Promise<RustTenant> {
    const payload = await this.dispatch<{ tenant?: unknown }>({
      path: `/v1/control/tenants/${encodeURIComponent(tenantId)}/suspend`,
      method: 'POST',
    });
    return parseTenant(payload.tenant ?? payload);
  }

  public async resumeSharedTenant(tenantId: string): Promise<RustTenant> {
    const payload = await this.dispatch<{ tenant?: unknown }>({
      path: `/v1/control/tenants/${encodeURIComponent(tenantId)}/resume`,
      method: 'POST',
    });
    return parseTenant(payload.tenant ?? payload);
  }

  public async resetSharedTenant(tenantId: string): Promise<RustTenant> {
    const payload = await this.dispatch<{ tenant?: unknown }>({
      path: `/v1/control/tenants/${encodeURIComponent(tenantId)}/reset`,
      method: 'POST',
      timeoutMs: 30000,
    });
    return parseTenant(payload.tenant ?? payload);
  }

  public async rotateSharedTenantCredentials(
    tenantId: string,
  ): Promise<TenantCredentialRotation> {
    const payload = await this.dispatch<TenantCredentialRotation>({
      path: `/v1/control/tenants/${encodeURIComponent(tenantId)}/credentials/rotate`,
      method: 'POST',
    });
    if (!payload?.credentials?.username || !payload.credentials.password) {
      throw new LioranDBAdminError(
        'Control plane did not return rotated tenant credentials.',
        {
          code: 'INVALID_CONTROL_PLANE_RESPONSE',
          statusCode: 502,
        },
      );
    }
    return payload;
  }

  public async getSharedTenantUsage(
    tenantId: string,
  ): Promise<RustTenantUsage> {
    const payload = await this.dispatch<unknown>({
      path: `/v1/control/tenants/${encodeURIComponent(tenantId)}/usage`,
      method: 'GET',
    });
    return parseTenantUsage(payload);
  }

  public async getSharedTenantMetrics(
    tenantId: string,
  ): Promise<RustTenantUsage> {
    const payload = await this.dispatch<unknown>({
      path: `/v1/control/tenants/${encodeURIComponent(tenantId)}/metrics`,
      method: 'GET',
    });
    return parseTenantUsage(payload);
  }

  /**
   * Fetches real, unsimulated server health, version, uptime, storage, and statistics.
   * Path: GET /v1/admin/status
   */
  public async getServerStatus(
    options: { timeoutMs?: number; retries?: number } = {},
  ): Promise<LioranDBServerStatus> {
    const rawData = await this.dispatch<RustAdminStatusData>({
      path: '/v1/admin/status',
      method: 'GET',
      // Management gateways can briefly return 502 while the Rust process is
      // draining or finishing a reset. Give the caller a stable health probe
      // instead of failing on the first transient upstream response.
      retries: options.retries ?? 3,
      timeoutMs: options.timeoutMs ?? Math.max(this.timeoutMs, 15000),
    });

    const stateUpper = String(
      rawData.state || rawData.status || '',
    ).toUpperCase();
    const isHealthy =
      stateUpper === 'READY' ||
      stateUpper === 'ACTIVE' ||
      stateUpper === 'OK' ||
      stateUpper === 'HEALTHY';
    const isMaintenance =
      stateUpper === 'MAINTENANCE' ||
      stateUpper === 'RESETTING' ||
      stateUpper === 'RESTORING';

    return {
      status: isHealthy
        ? 'HEALTHY'
        : isMaintenance
          ? 'MAINTENANCE'
          : 'DEGRADED',
      instanceId: rawData.instance_id,
      version: rawData.server_version || rawData.version,
      uptimeSeconds:
        rawData.uptime_ms !== undefined
          ? Math.floor(rawData.uptime_ms / 1000)
          : rawData.uptime_seconds,
      storageBytes: rawData.storage_usage?.engine_accounted_bytes,
      memoryBytesUsed:
        (rawData as any).memory_bytes ?? (rawData as any).memory_bytes_used,
      databaseCount: rawData.database_count ?? (rawData as any).total_databases,
      collectionCount:
        rawData.collection_count ?? (rawData as any).total_collections,
      documentCount: rawData.document_count ?? (rawData as any).total_documents,
      userCount: rawData.user_count,
      state: rawData.state || rawData.status || 'Ready',
      rawEngineStatus: rawData.engine_status,
    };
  }

  /**
   * Waits for the Rust engine to return to a ready state after a destructive
   * reset. Reset requests can acknowledge before the engine has finished
   * restarting, so callers must not provision against the transitional state.
   */
  public async waitForReady(options?: {
    attempts?: number;
    delayMs?: number;
  }): Promise<LioranDBServerStatus> {
    const attempts = Math.max(1, options?.attempts || 8);
    const delayMs = Math.max(0, options?.delayMs || 1000);
    let lastStatus: LioranDBServerStatus | undefined;

    for (let attempt = 0; attempt < attempts; attempt += 1) {
      try {
        const status = await this.getServerStatus();
        lastStatus = status;
        const state = String(status.state || status.status || '').toUpperCase();
        if (
          status.status === 'HEALTHY' ||
          ['READY', 'ACTIVE', 'OK', 'HEALTHY'].includes(state)
        ) {
          return status;
        }
      } catch {
        // The engine may briefly reject status requests while restarting.
      }

      if (attempt < attempts - 1 && delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }

    const state = lastStatus
      ? ` (state: ${lastStatus.state || lastStatus.status})`
      : '';
    throw new LioranDBResetError(
      `LioranDB did not return to Ready state after reset${state}.`,
      {
        statusCode: 503,
      },
    );
  }

  /**
   * Fetches all registered database user accounts directly from the Rust system catalog.
   * Path: GET /v1/admin/users
   */
  public async listUsers(): Promise<LioranDBUser[]> {
    const usersResponse = await this.dispatch<any>({
      path: '/v1/admin/users',
      method: 'GET',
    });

    const rawUsers: any[] = Array.isArray(usersResponse)
      ? usersResponse
      : Array.isArray(usersResponse?.users)
        ? usersResponse.users
        : (() => { throw new LioranDBAdminError('Control plane returned an invalid user-list response.', { code: 'INVALID_USER_LIST_RESPONSE', statusCode: 502 }); })();

    return rawUsers.map((u) => {
      if (!u || typeof u.username !== 'string' || !u.username.trim()) {
        throw new LioranDBAdminError('Control plane returned an invalid user record.', { code: 'INVALID_USER_RECORD', statusCode: 502 });
      }
      const rawRole = u.role || (u.roles && u.roles[0]) || 'read_write';
      const rawRoles = u.roles || (u.role ? [u.role] : ['read_write']);
      return {
        userId: u.user_id || u.id || '',
        username: u.username,
        role: normalizeRole(rawRole),
        roles: rawRoles.map(normalizeRole),
        status: u.enabled || u.is_active ? 'ACTIVE' : 'DISABLED',
        enabled: u.enabled ?? u.is_active ?? true,
        mustChangePassword: Boolean(u.must_change_password),
        createdAt: u.created_at_ms
          ? new Date(u.created_at_ms).toISOString()
          : new Date().toISOString(),
        updatedAt: u.updated_at_ms
          ? new Date(u.updated_at_ms).toISOString()
          : undefined,
      };
    });
  }

  /**
   * Fetches a specific database user by user ID.
   * Path: GET /v1/admin/users/:id
   */
  public async getUser(userId: string): Promise<LioranDBUser> {
    const u = await this.dispatch<RustUserSafeView>({
      path: `/v1/admin/users/${encodeURIComponent(userId)}`,
      method: 'GET',
    });

    const rawRole = u.role || (u.roles && u.roles[0]) || 'read_write';
    const rawRoles = u.roles || (u.role ? [u.role] : ['read_write']);

    return {
      userId: u.user_id || u.id || '',
      username: u.username,
      role: normalizeRole(rawRole),
      roles: rawRoles.map(normalizeRole),
      status: u.enabled || u.is_active ? 'ACTIVE' : 'DISABLED',
      enabled: u.enabled ?? u.is_active ?? true,
      mustChangePassword: Boolean(u.must_change_password),
      createdAt: u.created_at_ms
        ? new Date(u.created_at_ms).toISOString()
        : new Date().toISOString(),
      updatedAt: u.updated_at_ms
        ? new Date(u.updated_at_ms).toISOString()
        : undefined,
    };
  }

  /**
   * Creates a new database user account on the Rust server.
   * Path: POST /v1/admin/users
   */
  public async createUser(params: CreateUserParams): Promise<CreateUserResult> {
    if (!params.username || !/^[a-zA-Z0-9_.-]{3,64}$/.test(params.username)) {
      throw new LioranDBAdminError(
        'Username must be 3-64 alphanumeric characters',
        { statusCode: 400 },
      );
    }

    const inputRoles =
      params.roles && params.roles.length > 0
        ? params.roles
        : [params.role || 'read_write'];

    const roles = inputRoles.map(assertCustomerDatabaseRole);

    const response = await this.dispatch<any>({
      path: '/v1/admin/users',
      method: 'POST',
      body: {
        username: params.username,
        password: params.password || undefined,
        roles,
        must_change_password: params.mustChangePassword ?? false,
      },
    });

    const user = response.user || response;
    return {
      userId: user.user_id || user.id || user.userId || '',
      username: user.username,
      role: normalizeRole(user.role || roles[0]),
      roles: (user.roles || roles).map(normalizeRole),
      status: user.enabled || user.is_active ? 'ACTIVE' : 'DISABLED',
      generatedPassword:
        response.generated_password || response.password || params.password,
      createdAt: user.created_at_ms
        ? new Date(user.created_at_ms).toISOString()
        : new Date().toISOString(),
    };
  }

  /** Assigns database-scoped roles without exposing platform administrator roles. */
  public async assignUserRole(
    userIdOrUsername: string,
    role: string,
  ): Promise<CreateUserResult> {
    const scopedRole = assertCustomerDatabaseRole(role);
    let targetUserId = userIdOrUsername;
    if (!userIdOrUsername.startsWith('usr_')) {
      const users = await this.listUsers();
      const match = users.find(
        (u) => u.username.toLowerCase() === userIdOrUsername.toLowerCase(),
      );
      if (match?.userId) targetUserId = match.userId;
    }
    const response = await this.dispatch<any>({
      path: `/v1/admin/users/${encodeURIComponent(targetUserId)}/roles`,
      method: 'PATCH',
      body: { roles: [scopedRole] },
    });
    const user = response.user || response;
    const roles = (user.roles || [user.role || scopedRole]).map(normalizeRole);
    return {
      userId: user.user_id || user.id || user.userId || targetUserId,
      username: user.username,
      role: normalizeRole(user.role || roles[0] || scopedRole),
      roles,
      status: user.enabled || user.is_active ? 'ACTIVE' : 'DISABLED',
      generatedPassword: undefined,
      createdAt: user.created_at_ms
        ? new Date(user.created_at_ms).toISOString()
        : new Date().toISOString(),
    };
  }

  /**
   * Resets a database user's password on the Rust server.
   * Path: POST /v1/admin/users/:id/reset-password
   */
  public async resetUserPassword(
    userIdOrUsername: string,
    newPassword?: string,
  ): Promise<ResetPasswordResult> {
    let targetUserId = userIdOrUsername;

    // If username passed instead of user_id (which begins with usr_), lookup user_id
    if (!userIdOrUsername.startsWith('usr_')) {
      const users = await this.listUsers();
      const match = users.find(
        (u) => u.username.toLowerCase() === userIdOrUsername.toLowerCase(),
      );
      if (match && match.userId) {
        targetUserId = match.userId;
      }
    }

    const result = await this.dispatch<RustGeneratedCredential>({
      path: `/v1/admin/users/${encodeURIComponent(targetUserId)}/reset-password`,
      method: 'POST',
      body: {
        new_password: newPassword || undefined,
        clear_must_change: true,
      },
    });

    return {
      userId: result.user_id,
      username: result.username,
      newGeneratedPassword: result.password,
      rotatedAt: new Date().toISOString(),
    };
  }

  /**
   * Deletes a database user from the Rust server.
   * Path: DELETE /v1/admin/users/:id
   */
  public async deleteUser(userIdOrUsername: string): Promise<boolean> {
    let targetUserId = userIdOrUsername;

    if (!userIdOrUsername.startsWith('usr_')) {
      const users = await this.listUsers();
      const match = users.find(
        (u) => u.username.toLowerCase() === userIdOrUsername.toLowerCase(),
      );
      if (match && match.userId) {
        targetUserId = match.userId;
      }
    }

    await this.dispatch<{ user_id: string }>({
      path: `/v1/admin/users/${encodeURIComponent(targetUserId)}`,
      method: 'DELETE',
    });

    return true;
  }

  /**
   * Disables a database user on the Rust server.
   */
  public async disableUser(userIdOrUsername: string): Promise<boolean> {
    let targetUserId = userIdOrUsername;

    if (!userIdOrUsername.startsWith('usr_')) {
      const users = await this.listUsers();
      const match = users.find(
        (u) => u.username.toLowerCase() === userIdOrUsername.toLowerCase(),
      );
      if (match && match.userId) {
        targetUserId = match.userId;
      }
    }

    await this.dispatch({
      path: `/v1/admin/users/${encodeURIComponent(targetUserId)}/disable`,
      method: 'POST',
    });

    return true;
  }

  /**
   * Enables a database user on the Rust server.
   */
  public async enableUser(userIdOrUsername: string): Promise<boolean> {
    let targetUserId = userIdOrUsername;

    if (!userIdOrUsername.startsWith('usr_')) {
      const users = await this.listUsers();
      const match = users.find(
        (u) => u.username.toLowerCase() === userIdOrUsername.toLowerCase(),
      );
      if (match && match.userId) {
        targetUserId = match.userId;
      }
    }

    await this.dispatch({
      path: `/v1/admin/users/${encodeURIComponent(targetUserId)}/enable`,
      method: 'POST',
    });

    return true;
  }

  /**
   * Suspends the database instance operations.
   */
  public async suspend(): Promise<boolean> {
    await this.dispatch({
      path: '/v1/admin/instance/suspend',
      method: 'POST',
    });
    return true;
  }

  /**
   * Resumes the suspended database instance operations.
   */
  public async resume(): Promise<boolean> {
    await this.dispatch({
      path: '/v1/admin/instance/resume',
      method: 'POST',
    });
    return true;
  }

  /**
   * Triggers an immediate point-in-time backup on the Rust server.
   */
  public async triggerBackup(): Promise<{
    status: string;
    backupId?: string;
    sizeBytes?: number;
  }> {
    const res = await this.dispatch<{
      backup_id?: string;
      status?: string;
      size_bytes?: number;
    }>({
      path: '/v1/admin/backup/create',
      method: 'POST',
    });

    return {
      status: res.status || 'COMPLETED',
      backupId: res.backup_id,
      sizeBytes: res.size_bytes || 0,
    };
  }

  /**
   * Restarts the database engine services.
   * Note: The Rust control plane does not support an in-process HTTP restart endpoint (returns 404).
   * Process restarts are managed by container orchestration, outside the HTTP control plane.
   * Never fabricates success if the endpoint returns 404 or fails.
   */
  public async restartInstance(): Promise<{ status: string; message: string }> {
    const res = await this.dispatch<{ status?: string; message?: string }>({
      path: '/v1/admin/instance/restart',
      method: 'POST',
    });

    return {
      status: res?.status || 'RESTARTED',
      message: res?.message || 'Database engine restarted successfully',
    };
  }

  /**
   * Rotates the primary root/admin credential on the dedicated Rust server.
   * Path: POST /v1/admin/root/rotate
   * Requires SUPER_ADMIN role.
   */
  public async rotateRootCredential(): Promise<RotateRootResult> {
    const credential = await this.dispatch<any>({
      path: '/v1/admin/root/rotate',
      method: 'POST',
    });

    const user = credential?.user || credential || {};
    const pass =
      credential?.password ||
      credential?.new_generated_password ||
      credential?.newGeneratedPassword ||
      user?.password ||
      '';
    const username =
      credential?.username ||
      credential?.root_username ||
      user?.username ||
      'admin';

    return {
      userId: credential?.user_id || user?.user_id || user?.id,
      rootUsername: username,
      newGeneratedPassword: pass,
      rotatedAt: new Date().toISOString(),
    };
  }

  /** Atomically provisions the database and customer user in Rust. */
  public async provisionInstance(params: {
    instanceId: string;
    database: string;
    username: string;
    password: string;
    roles?: string[];
    mustChangePassword?: boolean;
    idempotencyKey?: string;
  }): Promise<RustProvisionInstanceResponse> {
    const result = await this.dispatch<RustProvisionInstanceResponse>({
      path: '/v1/admin/instance/provision',
      method: 'POST',
      body: {
        instance_id: params.instanceId,
        database: params.database,
        username: params.username,
        password: params.password,
        roles: params.roles || ['database_admin'],
        must_change_password: params.mustChangePassword ?? false,
      },
      idempotencyKey: params.idempotencyKey,
      timeoutMs: 30000,
    });
    const missingRequiredFields = [
      ['instance_id', result?.instance_id],
      ['lifecycle_state', result?.lifecycle_state],
      ['database_id', result?.database_id],
      ['database', result?.database || result?.database_name],
      ['username', result?.username || result?.user],
    ]
      .filter(([, value]) => typeof value !== 'string' || !value.trim())
      .map(([name]) => name);
    if (missingRequiredFields.length > 0) {
      console.warn(
        '[ControlPlane] Invalid provisioning response',
        JSON.stringify({
          endpoint: this.endpoint,
          httpStatus: 200,
          requestId: this.lastRequestId,
          fieldNames:
            result && typeof result === 'object'
              ? Object.keys(result as object).sort()
              : [],
          missingRequiredFields,
        }),
      );
      throw new LioranDBAdminError(
        'Rust control plane returned an incomplete provisioning response.',
        {
          code: 'INVALID_PROVISIONING_RESPONSE',
          statusCode: 502,
        },
      );
    }
    return result;
  }

  /**
   * Performs an authoritative, destructive reset of the assigned Rust server for clean reassignment.
   * Path: POST /v1/admin/instance/reset
   * Requires SUPER_ADMIN role and confirm="RESET_INSTANCE".
   */
  public async resetInstance(params: {
    instanceId?: string;
    confirmation?: string;
    idempotencyKey?: string;
  }): Promise<ResetInstanceResult> {
    const instanceId = params.instanceId || this.instanceId || 'primary';
    const expectedName = this.instanceName || this.instanceId || instanceId;

    if (
      params.confirmation !== undefined &&
      params.confirmation !== expectedName &&
      params.confirmation !== 'RESET_INSTANCE' &&
      params.confirmation !== instanceId &&
      params.confirmation !== this.instanceId
    ) {
      throw new LioranDBResetError(
        'Confirmation does not match instance name',
        { statusCode: 400 },
      );
    }

    try {
      const result = await this.dispatch<any>({
        path: '/v1/admin/instance/reset',
        method: 'POST',
        body: {
          instance_id: instanceId,
          confirm: 'RESET_INSTANCE',
          confirmation: 'RESET_INSTANCE',
          truncate_data: true,
          delete_collections: true,
          delete_users: true,
        },
        idempotencyKey: params.idempotencyKey,
        timeoutMs: 30000,
      });

      const rootPass =
        result?.bootstrap_credential?.password ||
        result?.new_generated_root_password ||
        result?.newGeneratedRootPassword ||
        result?.root_credential?.password ||
        result?.password ||
        '';
      const rootUser =
        result?.bootstrap_credential?.username ||
        result?.root_username ||
        result?.rootUsername ||
        result?.root_credential?.username ||
        result?.username ||
        'admin';

      return {
        instanceId: result?.instance_id || instanceId,
        rootUsername: rootUser,
        newGeneratedRootPassword: rootPass,
        state: result?.state || 'Ready',
        collectionsRemoved:
          result?.collections_removed !== undefined
            ? result.collections_removed
            : result?.collectionsRemoved,
        documentsRemoved:
          result?.documents_removed !== undefined
            ? result.documents_removed
            : result?.documentsRemoved,
        usersRemoved:
          result?.users_removed !== undefined
            ? result.users_removed
            : result?.usersRemoved,
        resetCompletedAt: new Date().toISOString(),
        status: 'ACTIVE',
        message: `Instance ${instanceId} was successfully wiped, sanitized, and reinitialized with fresh root credentials.`,
      };
    } catch (err: unknown) {
      if (err instanceof LioranDBResetError) throw err;
      throw new LioranDBResetError(
        `Server reset operation failed: ${(err as Error).message}`,
        {
          cause: err,
        },
      );
    }
  }

  /**
   * Validates that the server is in an authoritative clean, sanitized state ready for new customer provisioning.
   * Coordinates directly with Rust server clean-state contract:
   *   Primary: GET /v1/admin/instance/clean-state
   * Validates:
   *   - Engine readiness and health
   *   - Expected cloud instance identity match
   *   - Authoritative is_clean flag
   *   - Zero residual customer databases, collections, documents, or customer users
   *   - Completeness of verification
   * If the authoritative clean-state endpoint is not yet available, fails closed (returns isClean=false)
   * so that unverified nodes cannot be allocated to customers.
   */
  public async verifyCleanState(
    expectedInstanceId?: string,
  ): Promise<CleanStateResult> {
    const reasons: string[] = [];
    let status: LioranDBServerStatus | undefined;

    try {
      status = await this.getServerStatus();
    } catch (err: unknown) {
      const errMsg = (err as Error).message || String(err);
      const isAuthErr =
        err instanceof LioranDBAuthenticationError ||
        err instanceof LioranDBForbiddenError;
      return {
        isClean: false,
        verificationStatus: isAuthErr
          ? 'AUTHENTICATION_FAILED'
          : 'COMMUNICATION_ERROR',
        reasons: [`Server health check probe failed: ${errMsg}`],
        reason: `Server health check probe failed: ${errMsg}`,
      };
    }

    // 1. Validate engine readiness
    const stateUpper = String(
      status.state || status.status || '',
    ).toUpperCase();
    const isEngineReady =
      stateUpper === 'READY' ||
      stateUpper === 'ACTIVE' ||
      stateUpper === 'OK' ||
      stateUpper === 'HEALTHY';
    if (!isEngineReady) {
      reasons.push(
        `Server status is '${status.status}' (state: '${status.state}'), engine is not in READY state`,
      );
    }

    // 2. Validate cloud instance identity
    const targetExpectedId =
      expectedInstanceId ||
      (this.instanceId && this.instanceId !== 'primary'
        ? this.instanceId
        : undefined);
    if (
      targetExpectedId &&
      status.instanceId &&
      status.instanceId.toLowerCase() !== targetExpectedId.toLowerCase()
    ) {
      reasons.push(
        `Server instance identity mismatch: expected '${targetExpectedId}', received '${status.instanceId}'`,
      );
    }

    // 3. Query authoritative clean-state endpoint (GET /v1/admin/instance/clean-state)
    let cleanData: RustCleanStateResponse | null = null;
    let cleanApiUnavailable = false;

    try {
      cleanData = await this.dispatch<RustCleanStateResponse>({
        path: '/v1/admin/instance/clean-state',
        method: 'GET',
        timeoutMs: 8000,
      });
    } catch (err: unknown) {
      if (
        err instanceof LioranDBNotFoundError ||
        (err as any)?.statusCode === 404
      ) {
        cleanApiUnavailable = true;
      } else if (
        err instanceof LioranDBAuthenticationError ||
        err instanceof LioranDBForbiddenError
      ) {
        return {
          isClean: false,
          verificationStatus: 'AUTHENTICATION_FAILED',
          reasons: [
            `Authentication failed querying /v1/admin/instance/clean-state: ${(err as Error).message}`,
          ],
          reason: `Authentication failed querying clean-state endpoint: ${(err as Error).message}`,
          status,
          serverStatus: status,
        };
      } else {
        return {
          isClean: false,
          verificationStatus: 'COMMUNICATION_ERROR',
          reasons: [
            `Failed to query authoritative clean-state endpoint: ${(err as Error).message}`,
          ],
          reason: `Failed to query authoritative clean-state endpoint: ${(err as Error).message}`,
          status,
          serverStatus: status,
        };
      }
    }

    // If clean-state endpoint is not yet supported by this Rust build, fail closed
    if (cleanApiUnavailable || !cleanData) {
      return {
        isClean: false,
        verificationStatus: 'CLEAN_STATE_API_UNAVAILABLE',
        reasons: [
          'Authoritative clean-state contract (GET /v1/admin/instance/clean-state) is not supported by this Rust engine build. Clean-state cannot be verified; allocation is withheld pending authoritative clean-state API implementation.',
        ],
        reason:
          'Authoritative clean-state contract unavailable on Rust server; verification pending.',
        status,
        serverStatus: status,
        instanceId: status.instanceId,
        customerDatabaseCount: undefined,
        customerCollectionCount: status.collectionCount,
        customerDocumentCount: status.documentCount,
        customerUserCount: undefined,
        residualCustomerUserCount: undefined,
        verificationComplete: false,
      };
    }

    // 4. Validate authoritative clean-state contract response
    if (
      targetExpectedId &&
      cleanData.instance_id &&
      cleanData.instance_id.toLowerCase() !== targetExpectedId.toLowerCase()
    ) {
      reasons.push(
        `Clean-state instance identity mismatch: expected '${targetExpectedId}', received '${cleanData.instance_id}'`,
      );
    }

    const isVerificationComplete =
      cleanData.verification?.complete !== undefined
        ? cleanData.verification.complete
        : cleanData.verification_complete !== undefined
          ? cleanData.verification_complete
          : true;

    if (isVerificationComplete === false) {
      reasons.push(
        'Clean-state verification completeness check failed (marked incomplete by server)',
      );
    }

    if (cleanData.verification?.checks) {
      const checks = cleanData.verification.checks;
      if (Array.isArray(checks)) {
        for (const check of checks) {
          if (
            typeof check === 'string' &&
            (check.toLowerCase().includes('fail') ||
              check.toLowerCase().includes('error'))
          ) {
            reasons.push(`Verification check failed: ${check}`);
          }
        }
      } else if (typeof checks === 'object') {
        for (const [chkName, chkVal] of Object.entries(checks)) {
          if (
            chkVal === false ||
            (typeof chkVal === 'string' &&
              (chkVal.toLowerCase().includes('fail') ||
                chkVal.toLowerCase().includes('error')))
          ) {
            reasons.push(`Verification check '${chkName}' failed: ${chkVal}`);
          }
        }
      }
    }

    const rawEngineState =
      cleanData.engine_state ||
      cleanData.engine_readiness ||
      cleanData.state ||
      '';
    const cleanEngineState = String(rawEngineState).toUpperCase();
    if (
      cleanEngineState &&
      !['READY', 'ACTIVE', 'OK', 'HEALTHY', 'TRUE'].includes(cleanEngineState)
    ) {
      reasons.push(
        `Clean-state reported engine is not ready: '${cleanEngineState}'`,
      );
    }

    // Check customer-owned resources
    if (
      cleanData.customer_database_count !== undefined &&
      cleanData.customer_database_count > 0
    ) {
      reasons.push(
        `Residual customer databases detected (${cleanData.customer_database_count})`,
      );
    }

    if (
      cleanData.customer_collection_count !== undefined &&
      cleanData.customer_collection_count > 0
    ) {
      reasons.push(
        `Residual customer collections detected (${cleanData.customer_collection_count})`,
      );
    }

    if (
      cleanData.customer_document_count !== undefined &&
      cleanData.customer_document_count > 0
    ) {
      reasons.push(
        `Residual customer documents detected (${cleanData.customer_document_count})`,
      );
    }

    if (
      cleanData.customer_user_count !== undefined &&
      cleanData.customer_user_count > 0
    ) {
      reasons.push(
        `Residual customer users detected (${cleanData.customer_user_count})`,
      );
    }

    if (cleanData.residual_customer_resources) {
      const formattedResiduals = formatResidualCustomerResources(
        cleanData.residual_customer_resources,
      );
      if (formattedResiduals.length > 0) {
        reasons.push(
          `Residual customer resources reported: ${formattedResiduals.join(', ')}`,
        );
      }
    }

    if (
      Array.isArray(cleanData.failure_reasons) &&
      cleanData.failure_reasons.length > 0
    ) {
      reasons.push(
        ...cleanData.failure_reasons.map((r) =>
          typeof r === 'string' ? r : formatResidualResourceItem(r),
        ),
      );
    }

    if (Array.isArray(cleanData.reasons) && cleanData.reasons.length > 0) {
      reasons.push(
        ...cleanData.reasons.map((r) =>
          typeof r === 'string' ? r : formatResidualResourceItem(r),
        ),
      );
    }

    if (cleanData.is_clean !== true) {
      reasons.push('Rust engine reported is_clean=false');
    }

    const isClean = reasons.length === 0 && cleanData.is_clean === true;

    let verificationStatus: CleanVerificationStatus = 'VERIFIED_CLEAN';
    if (!isClean) {
      if (reasons.some((r) => r.toLowerCase().includes('mismatch'))) {
        verificationStatus = 'IDENTITY_MISMATCH';
      } else if (
        reasons.some(
          (r) =>
            r.toLowerCase().includes('not ready') ||
            r.toLowerCase().includes('readiness'),
        )
      ) {
        verificationStatus = 'ENGINE_NOT_READY';
      } else if (reasons.some((r) => r.toLowerCase().includes('incomplete'))) {
        verificationStatus = 'VERIFICATION_INCOMPLETE';
      } else {
        verificationStatus = 'DIRTY_RESIDUAL_RESOURCES';
      }
    }

    return {
      isClean,
      verificationStatus,
      reasons,
      reason: reasons.length > 0 ? reasons.join('; ') : undefined,
      instanceId: cleanData.instance_id || status.instanceId,
      status,
      serverStatus: status,
      authoritativeCleanData: cleanData,
      customerDatabaseCount: cleanData.customer_database_count,
      customerCollectionCount: cleanData.customer_collection_count,
      customerDocumentCount: cleanData.customer_document_count,
      customerUserCount: cleanData.customer_user_count,
      residualCustomerUserCount: cleanData.customer_user_count,
      verificationComplete: cleanData.verification_complete ?? true,
    };
  }

  /**
   * Executes full tenant data purge, authoritative instance reset, credential rotation,
   * and authoritative clean-state verification with structured logging across all stages.
   *
   * Lifecycle Stages:
   *   1. CLEANUP_REQUESTED
   *   2. PRE_CLEANUP_INSPECTION
   *   3. CLEANUP_STARTED
   *   4. ENGINE_RESET (destructive Rust reset with instance ID validation)
   *   5. RESET_CONFIRMED
   *   6. ROOT_CREDENTIAL_ROTATION (only when reset did not already provide fresh credentials)
   *   7. POST_CLEANUP_VERIFICATION (against GET /v1/admin/instance/clean-state)
   *   8. VERIFICATION_PASSED / VERIFICATION_FAILED
   * Note: The fake in-process HTTP engine restart has been removed; process restarts belong to orchestration.
   */
  public async purgeAndResetTenant(options?: {
    instanceId?: string;
    expectedInstanceName?: string;
    nodeId?: string;
  }): Promise<PurgeAndResetTenantResult> {
    let targetId = options?.instanceId || this.instanceId || 'primary';
    const targetNodeId = options?.nodeId;
    let preResetMemoryBytes: number | undefined;
    let postResetMemoryBytes: number | undefined;
    let preCollections = 0;
    let preDocuments = 0;
    let preUsers = 0;

    logCleanupStage({
      stage: 'CLEANUP_REQUESTED',
      instanceId: targetId,
      nodeId: targetNodeId,
      endpoint: this.endpoint,
    });

    try {
      // Stage 1: Pre-cleanup memory & status inspection
      try {
        const preStatus = await this.getServerStatus();
        // Use the live Rust identity for reset requests. This is important for
        // legacy hosting records whose serverIdentity was never persisted.
        if (preStatus.instanceId) targetId = preStatus.instanceId;
        preResetMemoryBytes =
          preStatus.memoryBytesUsed !== undefined
            ? preStatus.memoryBytesUsed
            : preStatus.storageBytes;
        preCollections = preStatus.collectionCount || 0;
        preDocuments = preStatus.documentCount || 0;
        preUsers = preStatus.userCount || 0;

        logCleanupStage({
          stage: 'PRE_CLEANUP_INSPECTION',
          instanceId: targetId,
          nodeId: targetNodeId,
          endpoint: this.endpoint,
          residualCollectionCount: preCollections,
          residualDocumentCount: preDocuments,
          residualCustomerUserCount: preUsers,
        });
      } catch (preErr) {
        console.warn(
          `[ControlPlane] Pre-cleanup inspection notice on ${targetId}:`,
          (preErr as Error).message,
        );
      }

      logCleanupStage({
        stage: 'CLEANUP_STARTED',
        instanceId: targetId,
        nodeId: targetNodeId,
        endpoint: this.endpoint,
      });

      // Stage 2: Authoritative Rust engine factory reset (wipes databases, collections, documents, customer users)
      const resetResult = await this.resetInstance({
        instanceId: targetId,
        confirmation: 'RESET_INSTANCE',
      });

      logCleanupStage({
        stage: 'ENGINE_RESET',
        instanceId: targetId,
        nodeId: targetNodeId,
        endpoint: this.endpoint,
        resetResponseStatus: resetResult.status,
        residualCollectionCount: 0,
        residualDocumentCount: 0,
      });

      logCleanupStage({
        stage: 'RESET_CONFIRMED',
        instanceId: targetId,
        nodeId: targetNodeId,
        endpoint: this.endpoint,
        resetResponseStatus: resetResult.status,
      });

      // Stage 3: Root credential handling.
      // If resetInstance already generated a fresh bootstrap credential, capture and use it.
      // Do NOT rotate again unnecessarily if reset generated a fresh credential.
      let newRootPass = resetResult.newGeneratedRootPassword;
      if (!newRootPass) {
        // If reset did not return a generated root password, explicitly rotate root credential
        const rotated = await this.rotateRootCredential();
        newRootPass = rotated.newGeneratedPassword;
        logCleanupStage({
          stage: 'ROOT_CREDENTIAL_ROTATION',
          instanceId: targetId,
          nodeId: targetNodeId,
          endpoint: this.endpoint,
        });
      }

      // Stage 4: wait for the engine to finish restarting, then verify health.
      // A reset acknowledgement is not itself proof that the node is reusable.
      const postStatus = await this.waitForReady({
        attempts: 8,
        delayMs: 1000,
      });
      const cleanState = await this.verifyCleanState(targetId);
      if (!cleanState.isClean || cleanState.verificationComplete === false) {
        throw new LioranDBResetError(
          cleanState.reason ||
            'Rust control plane did not verify a clean node after reset.',
          { statusCode: 409 },
        );
      }

      logCleanupStage({
        stage: 'VERIFICATION_PASSED',
        instanceId: targetId,
        nodeId: targetNodeId,
        endpoint: this.endpoint,
        isClean: true,
      });

      // Post-cleanup memory inspection
      postResetMemoryBytes =
        postStatus.memoryBytesUsed !== undefined
          ? postStatus.memoryBytesUsed
          : postStatus.storageBytes;

      const reclaimedMemoryBytes =
        preResetMemoryBytes !== undefined && postResetMemoryBytes !== undefined
          ? Math.max(0, preResetMemoryBytes - postResetMemoryBytes)
          : undefined;

      const collectionsRemoved =
        resetResult.collectionsRemoved !== undefined
          ? resetResult.collectionsRemoved
          : preCollections;
      const documentsRemoved =
        resetResult.documentsRemoved !== undefined
          ? resetResult.documentsRemoved
          : preDocuments;
      const usersRemoved =
        resetResult.usersRemoved !== undefined
          ? resetResult.usersRemoved
          : preUsers;

      return {
        success: true,
        instanceId: targetId,
        verifiedClean: cleanState.isClean,
        preResetMemoryBytes,
        postResetMemoryBytes,
        reclaimedMemoryBytes,
        collectionsRemoved,
        documentsRemoved,
        usersRemoved,
        resetCompletedAt: new Date().toISOString(),
      };
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err);
      logCleanupStage({
        stage: 'VERIFICATION_FAILED',
        instanceId: targetId,
        nodeId: targetNodeId,
        endpoint: this.endpoint,
        isClean: false,
        failureReason: errMsg,
      });
      return {
        success: false,
        instanceId: targetId,
        verifiedClean: false,
        error: `Tenant purge and reset failed: ${errMsg}`,
      };
    }
  }
}
