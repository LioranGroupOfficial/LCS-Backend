/**
 * LioranDB Authoritative Provisioning Service & Provider
 *
 * Implements real, end-to-end integration with the LioranDB Rust Server control plane:
 *   - Atomic node reservation and conflict prevention
 *   - Live server health and identity verification
 *   - Automatic root/admin credential rotation on allocation
 *   - Customer database user provisioning
 *   - Native LioranDB connection URI generation (liorandb://...)
 *   - Server-side AES-256-GCM encryption of credentials
 *   - Activation and billing interval synchronization
 *   - Zero simulated responses in production
 */

import { Injectable } from '@nestjs/common';
import {
  connectToDatabase,
  ManagedDatabase,
  HostingNode,
  BillingInterval,
} from '../../database';
import {
  encrypt,
  generateSecureToken,
  generateDatabasePassword,
} from '../../common/crypto';
import { BACKUP_MONTHLY_PAISE, getPlan } from '../billing/plans';
import type { IManagedDatabase } from '../../database/models/ManagedDatabase';
import type { IHostingNode } from '../../database/models/HostingNode';
import { LioranDBAdminClient } from '../../integrations/liorandb-admin/client';
import { buildLioranDBConnectionUri } from '../../integrations/liorandb-admin/uri';
import { resolveControlPlaneEndpoint } from '../../integrations/liorandb-admin/url';
import {
  LioranDBAdminError,
  LioranDBUnreachableError,
} from '../../integrations/liorandb-admin/errors';
import { reconcileHostingNodes } from '../hosting/reconciliation.service';
import {
  bindHostingReservationToInstance,
  clearHostingNodeAssignment,
  finalizeHostingNodeSlot,
  getNodeMaxCapacity,
  releaseHostingNodeAssignment,
  releaseHostingNodeReservation,
  reserveHostingNodeSlot,
} from '../hosting/allocation.service';
import {
  getManagedSharedTenantId,
  provisionFreeSharedTenant,
} from '../shared-hosting/shared-hosting.service';

function provisioningLog(
  operationId: string,
  stage: string,
  fields: Record<string, unknown> = {},
): void {
  const sanitize = (key: string, value: unknown): unknown => {
    if (/password|token|secret|credential|uri/i.test(key)) return '[REDACTED]';
    if (Array.isArray(value)) return value.map((item) => sanitize(key, item));
    if (value && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>).map(
          ([childKey, childValue]) => [
            childKey,
            sanitize(childKey, childValue),
          ],
        ),
      );
    }
    return value;
  };
  const safe = Object.fromEntries(
    Object.entries(fields).map(([key, value]) => [key, sanitize(key, value)]),
  );
  console.info(
    JSON.stringify({
      event: 'provisioning',
      operationId,
      stage,
      ...safe,
      timestamp: new Date().toISOString(),
    }),
  );
}

export interface DeploymentParams {
  customerId: string;
  customerEmail: string;
  deploymentName: string;
  username: string;
  password?: string;
  host: string;
  port: number;
  databaseName: string;
  planId: string;
  nodeId?: string;
  skipCleanVerification?: boolean;
  idempotencyKey?: string;
}

export interface DeploymentResult {
  success: boolean;
  providerDeploymentId?: string;
  serverVersion?: string;
  nativeConnectionUri?: string;
  generatedPassword?: string;
  providerDatabaseId?: string;
  providerUserId?: string;
  providerRoles?: string[];
  effectiveUsername?: string;
  connectionHost?: string;
  connectionPort?: number;
  httpEndpoint?: string;
  grpcEndpoint?: string;
  transport?: 'grpc' | 'http';
  connectionReady?: boolean;
  lifecycleState?: string;
  databaseName?: string;
  tlsMode?: string;
  tls?: boolean;
  error?: string;
}

type DataTransport = 'grpc' | 'http';

interface ProvisioningConnectionMetadata {
  http_endpoint?: string;
  grpc_endpoint?: string;
  tls_mode?: string;
}

function parseAdvertisedEndpoint(value: string | undefined): { host: string; port: number } | undefined {
  if (!value?.trim()) return undefined;
  try {
    const url = new URL(value.includes('://') ? value : `https://${value}`);
    const port = url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80;
    if (!url.hostname || !Number.isInteger(port) || port < 1 || port > 65535) return undefined;
    return { host: url.hostname, port };
  } catch {
    return undefined;
  }
}

export function selectProvisioningDataEndpoint(
  connection?: ProvisioningConnectionMetadata,
): {
  transport: DataTransport;
  endpoint: string;
  tls: boolean;
} {
  const grpcEndpoint = connection?.grpc_endpoint?.trim();
  const httpEndpoint = connection?.http_endpoint?.trim();
  const endpoint = grpcEndpoint || httpEndpoint;
  if (!endpoint) {
    throw new Error(
      'Provisioning response did not include a supported HTTP or gRPC endpoint.',
    );
  }

  const transport: DataTransport = grpcEndpoint ? 'grpc' : 'http';
  const tlsMode = connection?.tls_mode?.trim().toLowerCase() || '';
  const tls = tlsMode
    ? !/(^|[^a-z])(disabled|plain|plaintext|insecure|false)([^a-z]|$)/i.test(
        tlsMode,
      )
    : endpoint.startsWith('https://');

  return { transport, endpoint, tls };
}

interface ReadinessResponseDiagnostics {
  transport: 'http' | 'grpc' | 'lwp';
  operation: string;
  ok: boolean;
  httpStatus?: number;
  requestId?: string;
  contentType?: string;
  contentLength?: string;
}

function logReadinessFailureDiagnostics(params: {
  endpoint: string;
  database: string;
  selectedTransport: DataTransport;
  tls: boolean;
  error: unknown;
  response?: ReadinessResponseDiagnostics;
}): void {
  const error =
    params.error && typeof params.error === 'object'
      ? (params.error as Record<string, unknown>)
      : {};
  const response = params.response;
  const contentType = response?.contentType || 'missing';
  const contentLength =
    response?.contentLength && /^\d+$/.test(response.contentLength)
      ? Number(response.contentLength)
      : undefined;
  const actualResponseFormat =
    params.selectedTransport === 'grpc'
      ? 'binary gRPC response'
      : contentLength === 0
        ? 'empty body'
        : /html/i.test(contentType)
          ? 'HTML/proxy response'
          : /json/i.test(contentType)
            ? error.detail === 'LioranDB returned malformed JSON.'
              ? 'incompatible or malformed JSON'
              : 'JSON'
            : /text/i.test(contentType)
              ? 'plain text'
              : contentType === 'missing'
                ? 'unknown body format'
                : 'binary data';

  console.warn(
    '[Provisioning] Readiness request diagnostics',
    JSON.stringify({
      method: 'GET',
      endpointPath: `/v1/databases/${encodeURIComponent(params.database)}/collections`,
      endpointHost: (() => {
        try {
          return new URL(
            params.endpoint.includes('://')
              ? params.endpoint
              : `http://${params.endpoint}`,
          ).host;
        } catch {
          return '[invalid-endpoint]';
        }
      })(),
      httpStatus: response?.httpStatus ?? error.httpStatus ?? 'unavailable',
      contentType,
      responseBodyLength: contentLength ?? 'unavailable',
      expectedResponseFormat:
        params.selectedTransport === 'grpc'
          ? 'binary gRPC data response'
          : 'JSON API envelope',
      actualResponseFormat,
      selectedTransport: params.selectedTransport,
      tls: params.tls,
      authentication: 'Bearer [REDACTED] / credential login handled by driver',
      requestPayload: 'none for collection-list request',
      requestId: response?.requestId || error.requestId || 'unavailable',
      errorCode: typeof error.code === 'string' ? error.code : 'unknown',
      errorDetail:
        typeof error.detail === 'string' ? error.detail : 'unavailable',
    }),
  );
}

export interface CredentialResult {
  success: boolean;
  temporaryPassword?: string;
  error?: string;
}

export type DeploymentStatusResult =
  | {
      status:
        | 'ACTIVE'
        | 'PROVISIONING'
        | 'SUSPENDED'
        | 'FAILED'
        | 'READY'
        | 'MAINTENANCE';
      version?: string;
      uptimeSeconds?: number;
    }
  | { status: 'UNKNOWN'; error: string };

export interface LioranProvisioningProvider {
  createDeployment(params: DeploymentParams): Promise<DeploymentResult>;
  suspendDeployment(
    providerDeploymentId: string,
    reason?: string,
  ): Promise<{ success: boolean; error?: string }>;
  resumeDeployment(
    providerDeploymentId: string,
  ): Promise<{ success: boolean; error?: string }>;
  rotateCredentials(instanceId: string): Promise<CredentialResult>;
  resetDeployment(
    instanceId: string,
    confirmation: string,
  ): Promise<{ success: boolean; error?: string }>;
  terminateDeployment(
    instanceId: string,
  ): Promise<{ success: boolean; error?: string }>;
  getDeploymentStatus(instanceId: string): Promise<DeploymentStatusResult>;
}

/**
 * Real production provider communicating with the LioranDB Rust Server Control Plane.
 */
export class RealLioranDBProvisioningProvider implements LioranProvisioningProvider {
  async createDeployment(params: DeploymentParams): Promise<DeploymentResult> {
    await connectToDatabase();

    let node: IHostingNode | null = null;

    if (params.nodeId) {
      const explicitNode = await HostingNode.findById(params.nodeId);
      if (explicitNode) {
        if (explicitNode.status === 'QUARANTINED') {
          return {
            success: false,
            error: `${explicitNode.name} unavailable: reset required.`,
          };
        }
        if (explicitNode.status === 'RESETTING') {
          return {
            success: false,
            error: `${explicitNode.name} unavailable: reset in progress.`,
          };
        }
        if (explicitNode.status === 'DISABLED') {
          return {
            success: false,
            error: `${explicitNode.name} is disabled.`,
          };
        }
        node = explicitNode;
      }
    }

    if (!node) {
      return {
        success: false,
        error: params.nodeId
          ? `Requested hosting node '${params.nodeId}' was not found or is ineligible for allocation.`
          : 'Dedicated hosting node must be allocated via the authoritative allocation service.',
      };
    }

    // Connect to the Rust server control plane
    const client = LioranDBAdminClient.forNode(node);

    try {
      // 1. Live server health and identity check
      const status = await client.getServerStatus();
      if (status.status !== 'HEALTHY' && status.state !== 'Ready') {
        return {
          success: false,
          error: `Target hosting node '${node.name}' is not in Ready state (current state: ${status.state || status.status}).`,
        };
      }

      // Rust owns the provisioning transaction. The older sequence of root
      // rotation, user creation, and driver-side database creation could leave
      // partial resources and is not the control-plane contract.
      // Rust protects the platform bootstrap namespace. It returns the
      // effective tenant username when `admin` is only an alias.
      const activeUsername = 'admin';
      const activePassword = params.password || generateDatabasePassword(24);
      console.info('[Provisioning] customer username request', JSON.stringify({ allocationType: 'dedicated', requestedUsername: activeUsername }));
      const provisioned = await client.provisionInstance({
        instanceId: status.instanceId || node.serverIdentity || 'primary',
        database: params.databaseName || 'default',
        username: activeUsername,
        password: activePassword,
        roles: ['database_admin'],
        idempotencyKey: params.idempotencyKey,
      });
      const customerPassword = provisioned.generated_password || activePassword;
      const effectiveUsername =
        provisioned.username ||
        provisioned.connection?.username ||
        activeUsername;
      console.info('[Provisioning] customer username resolved', JSON.stringify({ allocationType: 'dedicated', requestedUsername: activeUsername, effectiveUsername }));
      const databaseName =
        provisioned.database_name ||
        provisioned.database ||
        params.databaseName ||
        'default';
      // The Rust contract advertises the usable endpoints explicitly. A bare
      // liorandb:// URI is LWP in driver v2, so the chosen transport must be
      // carried alongside the URI and passed explicitly at every connect call.
      const selectedEndpoint = selectProvisioningDataEndpoint(
        provisioned.connection,
      );
      const transport = selectedEndpoint.transport;
      const httpAddress = parseAdvertisedEndpoint(provisioned.connection?.http_endpoint);
      const customerAddress = httpAddress || parseAdvertisedEndpoint(node.dbUrl) || {
        host: node.dbUrl,
        port: node.port || 27018,
      };

      // 4. Construct canonical native LioranDB connection URI
      const isTls = selectedEndpoint.tls;
      const nativeUri = buildLioranDBConnectionUri({
        username: effectiveUsername,
        password: customerPassword,
        host: customerAddress.host,
        port: customerAddress.port,
        database: databaseName,
        scheme: isTls ? 'liorandb+https' : 'liorandb',
        tls: isTls,
      });

      return {
        success: true,
        providerDeploymentId: provisioned.instance_id,
        providerDatabaseId: provisioned.database_id,
        providerUserId: provisioned.user_id || provisioned.user_record?.user_id,
        providerRoles: provisioned.roles,
        effectiveUsername,
        connectionHost: customerAddress.host,
        connectionPort: customerAddress.port,
        httpEndpoint: provisioned.connection?.http_endpoint,
        grpcEndpoint: provisioned.connection?.grpc_endpoint,
        transport,
        connectionReady: provisioned.connection_ready,
        lifecycleState: provisioned.lifecycle_state,
        databaseName,
        tlsMode: provisioned.connection?.tls_mode,
        tls: selectedEndpoint.tls,
        serverVersion: status.version,
        nativeConnectionUri: nativeUri,
        generatedPassword: customerPassword,
      };
    } catch (err: unknown) {
      const errMsg =
        err instanceof Error ? err.message : 'Unknown provisioning error';
      return {
        success: false,
        error: `Failed to provision on LioranDB Rust server: ${errMsg}`,
      };
    }
  }

  async rotateCredentials(instanceId: string): Promise<CredentialResult> {
    await connectToDatabase();
    const instance =
      await ManagedDatabase.findById(instanceId).populate('hostingNodeId');
    if (!instance) return { success: false, error: 'Instance not found' };

    const client = await LioranDBAdminClient.forInstanceAsync(instance);
    try {
      const result = await client.rotateRootCredential();

      // Update encrypted connection URI with new credential
      const isTls = instance.port === 443 || instance.port === 8443;
      const newUri = buildLioranDBConnectionUri({
        username: result.rootUsername,
        password: result.newGeneratedPassword,
        host: instance.host,
        port: instance.port || 27018,
        database: instance.databaseName || 'default',
        scheme: isTls ? 'liorandb+https' : 'liorandb',
        tls: isTls,
        transport: 'grpc',
        allowHttpFallback: false,
      });

      instance.encryptedConnectionUri = encrypt(newUri);
      instance.lastCredentialRotationAt = new Date();
      instance.rootRotatedAt = new Date();
      instance.credentialVersion = (instance.credentialVersion || 1) + 1;
      await instance.save();

      return {
        success: true,
        temporaryPassword: result.newGeneratedPassword,
      };
    } catch (err: unknown) {
      return {
        success: false,
        error:
          err instanceof Error ? err.message : 'Credential rotation failed',
      };
    }
  }

  async suspendDeployment(
    instanceId: string,
    reason?: string,
  ): Promise<{ success: boolean; error?: string }> {
    await connectToDatabase();
    const instance = await ManagedDatabase.findById(instanceId);
    if (!instance) return { success: false, error: 'Instance not found' };

    const now = new Date();
    instance.status = 'SUSPENDED';
    instance.suspendedAt = now;
    if (reason) instance.suspensionReason = reason;
    await instance.save();

    await BillingInterval.updateMany(
      { instanceId: instance._id, stoppedAt: { $exists: false } },
      { $set: { stoppedAt: now } },
    );

    return { success: true };
  }

  async resumeDeployment(
    instanceId: string,
  ): Promise<{ success: boolean; error?: string }> {
    await connectToDatabase();
    const instance = await ManagedDatabase.findById(instanceId);
    if (!instance) return { success: false, error: 'Instance not found' };

    const now = new Date();
    instance.status = 'ACTIVE';
    instance.suspendedAt = undefined;
    instance.suspensionReason = undefined;
    await instance.save();

    await BillingInterval.create({
      instanceId: instance._id,
      customerId: instance.customerId,
      startedAt: now,
      hourlyRatePaise: instance.hourlyRatePaise || 100,
      backupMonthlyPaise: instance.backupEnabled
        ? instance.backupMonthlyPaise || 20000
        : 0,
      planId: instance.planId || 'dedicated',
    });

    return { success: true };
  }

  async resetDeployment(
    instanceId: string,
    confirmation: string,
  ): Promise<{ success: boolean; error?: string }> {
    await connectToDatabase();
    const instance =
      await ManagedDatabase.findById(instanceId).populate('hostingNodeId');
    if (!instance) return { success: false, error: 'Instance not found' };
    if (instance.type === 'shared' || instance.planId === 'free') {
      return {
        success: false,
        error: 'Whole-server reset is disabled for shared hosting allocations.',
      };
    }

    const client = await LioranDBAdminClient.forInstanceAsync(instance);
    try {
      const serverStatus = await client.getServerStatus();
      const targetInstanceId =
        serverStatus.instanceId || `node-${instance._id}`;
      const result = await client.resetInstance({
        instanceId: targetInstanceId,
      });

      // Re-key native URI with new bootstrap root password
      const isTls = instance.port === 443 || instance.port === 8443;
      const newUri = buildLioranDBConnectionUri({
        username: result.rootUsername,
        password: result.newGeneratedRootPassword,
        host: instance.host,
        port: instance.port || 27018,
        database: instance.databaseName || 'default',
        scheme: isTls ? 'liorandb+https' : 'liorandb',
        tls: isTls,
        transport: 'grpc',
        allowHttpFallback: false,
      });

      instance.encryptedConnectionUri = encrypt(newUri);
      instance.status = 'ACTIVE';
      instance.databaseUsers = [];
      instance.rootRotatedAt = new Date();
      instance.lastCredentialRotationAt = new Date();
      await instance.save();

      return { success: true };
    } catch (err: unknown) {
      return {
        success: false,
        error: err instanceof Error ? err.message : 'Server reset failed',
      };
    }
  }

  async terminateDeployment(
    instanceId: string,
  ): Promise<{ success: boolean; error?: string }> {
    await connectToDatabase();
    const now = new Date();

    // 1. Atomically lock and claim the instance for termination (prevents concurrent duplicate cleanups)
    let instance = await ManagedDatabase.findOneAndUpdate(
      {
        _id: instanceId,
        status: {
          $nin: ['TERMINATING', 'VERIFYING', 'DELETING', 'TERMINATED'],
        },
      },
      {
        $set: {
          status: 'TERMINATING',
          billingStoppedAt: now,
          ...{ backupStoppedAt: now },
        },
      },
      { returnDocument: 'after' },
    );

    if (!instance) {
      const existing =
        (await ManagedDatabase.findById(instanceId)) ||
        (await ManagedDatabase.findOne({ providerDeploymentId: instanceId }));
      if (!existing) return { success: false, error: 'Instance not found' };
      if (existing.status === 'TERMINATED') return { success: true };
      if (['TERMINATING', 'VERIFYING', 'DELETING'].includes(existing.status)) {
        return {
          success: false,
          error: 'Instance termination is already in progress',
        };
      }
      instance = existing;
    }

    const { logCleanupStage } =
      await import('../../integrations/liorandb-admin/client');

    logCleanupStage({
      stage: 'ACCESS_REVOCATION',
      instanceId: instance._id.toString(),
      nodeId: instance.hostingNodeId?.toString(),
    });

    // 2. Stop active billing intervals
    await BillingInterval.updateMany(
      { instanceId: instance._id, endedAt: { $exists: false } },
      { $set: { endedAt: now, stoppedAt: now } },
    );

    // 3. Shared allocations are tenant resources, never whole-server resources.
    // Resolve the node from Mongo instead of treating an unpopulated ObjectId as
    // a node document. This prevents a shared allocation from entering the
    // dedicated purge/reset path.
    const assignedNode = instance.hostingNodeId
      ? await HostingNode.findById(instance.hostingNodeId).lean<IHostingNode>()
      : null;
    const isSharedAllocation =
      instance.type === 'shared' || instance.planId === 'free';
    if (isSharedAllocation && assignedNode?.allocationMode !== 'SHARED') {
      instance.status = 'FAILED';
      instance.adminNotes =
        'Shared allocation mapping is incomplete; refusing deletion without a verified shared hosting node.';
      await instance.save();
      return {
        success: false,
        error:
          'Shared allocation mapping is incomplete; deletion was stopped without touching the server.',
      };
    }

    if (assignedNode?.allocationMode === 'SHARED') {
      const sharedTenantId = getManagedSharedTenantId(instance);
      if (!sharedTenantId) {
        instance.status = 'FAILED';
        instance.adminNotes =
          'Shared tenant identity is missing; refusing deletion of the shared server.';
        await instance.save();
        return {
          success: false,
          error:
            'Shared tenant identity is missing; deletion was stopped without touching the server.',
        };
      }
      try {
        const sharedClient = LioranDBAdminClient.forNode(assignedNode);
        const result = await sharedClient.deleteSharedTenant(sharedTenantId);
        if (!result.deleted && !result.slot_released) {
          throw new Error(
            'Shared control plane did not confirm tenant deletion.',
          );
        }
        instance.status = 'VERIFYING';
        await instance.save();
        instance.status = 'TERMINATED';
        instance.terminatedAt = now;
        await instance.save();
        await releaseHostingNodeAssignment(
          String(assignedNode._id),
          instance._id.toString(),
        );
        return { success: true };
      } catch (error) {
        instance.status = 'FAILED';
        instance.adminNotes =
          error instanceof Error
            ? error.message
            : 'Shared tenant deletion failed';
        await instance.save();
        return { success: false, error: instance.adminNotes };
      }
    }

    // 4. Dedicated allocations may use the existing whole-node cleanup path.
    if (assignedNode?.allocationMode === 'DEDICATED') {
      // Concurrency protection: atomically claim and lock the node to RESETTING
      const node = await HostingNode.findOneAndUpdate(
        {
          _id: instance.hostingNodeId,
          status: { $ne: 'RESETTING' },
        },
        {
          $set: {
            status: 'RESETTING',
            lastCleanupAttemptAt: now,
          },
        },
        { returnDocument: 'after' },
      );

      if (node) {
        logCleanupStage({
          stage: 'LOCK_NODE',
          instanceId: node.serverIdentity || instance._id.toString(),
          nodeId: node._id.toString(),
          endpoint: node.controlPlaneEndpoint || node.dbUrl,
        });

        try {
          const client = LioranDBAdminClient.forNode(node);
          // Pass the verified cloud instance identity (e.g. "cx01"), NOT the MongoDB ObjectID
          const targetCloudInstanceId = node.serverIdentity || 'primary';
          const purgeResult = await client.purgeAndResetTenant({
            instanceId: targetCloudInstanceId,
            expectedInstanceName: node.name,
            nodeId: node._id.toString(),
          });

          if (!purgeResult.success || !purgeResult.verifiedClean) {
            throw new Error(
              `Server reset failed on termination: ${purgeResult.error || 'Check failed'}`,
            );
          }

          // Successful cleanup: clear the allocation reservation and reset the
          // dedicated node counters atomically before marking it available.
          await clearHostingNodeAssignment(
            node._id.toString(),
            instance._id.toString(),
          );
          await HostingNode.findByIdAndUpdate(node._id, {
            $set: {
              status: 'AVAILABLE',
              healthStatus: 'HEALTHY',
              cleanStatus: 'CLEAN',
              capacityRemaining: getNodeMaxCapacity(node),
              pendingReservations: 0,
              lastResetAt: now,
              lastCleanCheckAt: now,
              ...(purgeResult.resetCompletedAt
                ? { lastCredentialRotationAt: now }
                : {}),
              adminNotes: `Purged and reset on ${now.toISOString()}. Pre-mem: ${purgeResult.preResetMemoryBytes || 'N/A'}, Post-mem: ${purgeResult.postResetMemoryBytes || 'N/A'}`,
            },
            $unset: {
              currentAllocationId: 1,
              allocationExpiresAt: 1,
              assignedInstanceId: 1,
              quarantineReason: 1,
              quarantineCode: 1,
              cleanupFailureReason: 1,
            },
            $pull: {
              allocationReservations: { instanceId: instance._id.toString() },
            },
          });

          instance.status = 'VERIFYING';
          await instance.save();
          instance.status = 'TERMINATED';
          instance.terminatedAt = now;
          await instance.save();

          logCleanupStage({
            stage: 'NODE_RELEASE',
            instanceId: targetCloudInstanceId,
            nodeId: node._id.toString(),
            endpoint: client.endpoint,
            isClean: true,
          });

          return { success: true };
        } catch (err: unknown) {
          const errMsg =
            err instanceof Error ? err.message : 'Unknown termination error';
          console.error(
            `[Provisioning] CRITICAL: Failed to clean and verify node ${node.name || node._id} on termination: ${errMsg}`,
          );

          // Quarantine dirty node to prevent other customers from receiving it
          node.status = 'QUARANTINED';
          node.healthStatus = 'DEGRADED';
          node.cleanStatus = 'DIRTY';
          node.cleanupFailureReason = errMsg;
          node.quarantineReason = `${node.name} unavailable: reset required.`;
          node.quarantineCode = 'RESET_FAILED';
          node.adminNotes = `QUARANTINED: Cleanup failed during termination: ${errMsg}`;
          await node.save();

          instance.status = 'FAILED';
          instance.adminNotes = `Cleanup failed during deletion: ${errMsg}. Node quarantined.`;
          await instance.save();

          logCleanupStage({
            stage: 'NODE_QUARANTINE',
            instanceId: node.serverIdentity || instance._id.toString(),
            nodeId: node._id.toString(),
            isClean: false,
            failureReason: errMsg,
          });

          return {
            success: false,
            error: `Failed to safely clean database engine on node ${node.name}. The node has been quarantined: ${errMsg}`,
          };
        }
      }
    }

    instance.status = 'TERMINATED';
    instance.terminatedAt = now;
    await instance.save();

    return { success: true };
  }

  async getDeploymentStatus(
    instanceId: string,
  ): Promise<DeploymentStatusResult> {
    await connectToDatabase();
    const instance =
      await ManagedDatabase.findById(instanceId).populate('hostingNodeId');
    if (!instance) return { status: 'UNKNOWN', error: 'Instance not found' };

    try {
      const client = await LioranDBAdminClient.forInstanceAsync(instance);
      const status = await client.getServerStatus();
      return {
        status:
          status.status === 'HEALTHY'
            ? 'ACTIVE'
            : status.status === 'MAINTENANCE'
              ? 'SUSPENDED'
              : 'FAILED',
        version: status.version,
        uptimeSeconds: status.uptimeSeconds,
      };
    } catch (err: unknown) {
      return {
        status: 'UNKNOWN',
        error: err instanceof Error ? err.message : 'Server unreachable',
      };
    }
  }
}

/**
 * Mock Provider for testing environments only
 */
export class MockProvisioningProvider implements LioranProvisioningProvider {
  public instances = new Map<
    string,
    {
      databaseCount: number;
      collectionCount: number;
      documentCount: number;
      userCount: number;
      memoryBytesUsed: number;
      isQuarantined?: boolean;
      status: 'ACTIVE' | 'SUSPENDED' | 'DELETING' | 'TERMINATED' | 'FAILED';
    }
  >();

  async createDeployment(params: DeploymentParams): Promise<DeploymentResult> {
    const password = params.password || generateDatabasePassword(24);
    const nativeUri = buildLioranDBConnectionUri({
      username: params.username,
      password,
      host: params.host,
      port: params.port || 27018,
      database: params.databaseName || 'default',
    });

    const deploymentId = `mock-dep-${Date.now()}`;
    this.instances.set(deploymentId, {
      databaseCount: 0,
      collectionCount: 0,
      documentCount: 0,
      userCount: 1,
      memoryBytesUsed: 52428800, // 50 MB baseline
      status: 'ACTIVE',
    });

    return {
      success: true,
      providerDeploymentId: deploymentId,
      serverVersion: '2.4.1-mock',
      nativeConnectionUri: nativeUri,
      generatedPassword: password,
    };
  }

  async suspendDeployment(
    providerDeploymentId: string,
    _reason?: string,
  ): Promise<{ success: boolean }> {
    const inst = this.instances.get(providerDeploymentId);
    if (inst) inst.status = 'SUSPENDED';
    return { success: true };
  }

  async resumeDeployment(
    providerDeploymentId: string,
  ): Promise<{ success: boolean }> {
    const inst = this.instances.get(providerDeploymentId);
    if (inst) inst.status = 'ACTIVE';
    return { success: true };
  }

  async rotateCredentials(_instanceId?: string): Promise<CredentialResult> {
    return { success: true, temporaryPassword: 'mock_new_password_456' };
  }

  async resetDeployment(
    instanceId: string,
    _confirmation?: string,
  ): Promise<{ success: boolean }> {
    const inst = this.instances.get(instanceId);
    if (inst) {
      inst.databaseCount = 0;
      inst.collectionCount = 0;
      inst.documentCount = 0;
      inst.userCount = 0;
      inst.memoryBytesUsed = 52428800; // Reset to 50 MB baseline
    }
    return { success: true };
  }

  async terminateDeployment(
    instanceId: string,
  ): Promise<{ success: boolean; error?: string }> {
    const inst = this.instances.get(instanceId);
    if (inst) {
      if (inst.isQuarantined) {
        return {
          success: false,
          error: 'Instance failed cleanup and has been quarantined',
        };
      }
      inst.status = 'TERMINATED';
      inst.databaseCount = 0;
      inst.collectionCount = 0;
      inst.documentCount = 0;
      inst.userCount = 0;
      inst.memoryBytesUsed = 52428800; // Flushed memory baseline
    }
    return { success: true };
  }

  async getDeploymentStatus(
    instanceId: string,
  ): Promise<DeploymentStatusResult> {
    const inst = this.instances.get(instanceId);
    return {
      status:
        inst?.status === 'SUSPENDED'
          ? 'SUSPENDED'
          : inst?.status === 'FAILED'
            ? 'FAILED'
            : 'ACTIVE',
      version: '2.4.1-mock',
      uptimeSeconds: 3600,
    };
  }
}

// Select active provider: Real Rust provider by default, mock only if explicitly enabled
export function getProvisioningProvider(): LioranProvisioningProvider {
  if (process.env.LIORANDB_MOCK_DRIVER === 'true') {
    return new MockProvisioningProvider();
  }
  return new RealLioranDBProvisioningProvider();
}

export const provisioningProvider: LioranProvisioningProvider = new Proxy(
  {} as LioranProvisioningProvider,
  {
    get(_target, prop: keyof LioranProvisioningProvider) {
      const provider = getProvisioningProvider();
      const val = provider[prop];
      return typeof val === 'function' ? val.bind(provider) : val;
    },
  },
);

export interface AllocateAndProvisionParams {
  customerId: string | any;
  customerEmail: string;
  name: string;
  planId: string;
  databaseName?: string;
  username?: string;
  initialPassword?: string;
  backupEnabled?: boolean;
  couponCode?: string;
  couponDiscountPercentage?: number;
  nodeId?: string;
  idempotencyKey?: string;
}

export interface AllocateAndProvisionResult {
  instance: IManagedDatabase;
  node: IHostingNode;
  masterPassword: string;
  nativeConnectionUri: string;
}

const AUTO_RECOVERY_BLOCKING_STATUSES = [
  'PENDING',
  'PROVISIONING',
  'ACTIVE',
  'RUNNING',
  'SUSPENDED',
  'STOPPED',
  'RESETTING',
  'DELETING',
] as const;

/** Recover a quarantined dedicated node only when no live allocation remains. */
async function autoRecoverQuarantinedDedicatedNode(): Promise<boolean> {
  const candidates = await HostingNode.find({
    status: 'QUARANTINED',
    allocationMode: { $ne: 'SHARED' },
  })
    .sort({ isDefault: -1, createdAt: 1 })
    .lean<IHostingNode[]>();

  for (const candidate of candidates) {
    const blockingInstance = await ManagedDatabase.findOne({
      hostingNodeId: candidate._id,
      status: { $in: AUTO_RECOVERY_BLOCKING_STATUSES },
    })
      .select('_id status')
      .lean();
    if (blockingInstance) continue;

    const lockedNode = await HostingNode.findOneAndUpdate(
      { _id: candidate._id, status: 'QUARANTINED' },
      { $set: { status: 'RESETTING', lastCleanupAttemptAt: new Date() } },
      { returnDocument: 'after' },
    );
    if (!lockedNode) continue;

    const client = LioranDBAdminClient.forNode(lockedNode);
    const purgeResult = await client.purgeAndResetTenant({
      instanceId: lockedNode.serverIdentity || 'primary',
      expectedInstanceName: lockedNode.name,
      nodeId: lockedNode._id.toString(),
    });
    const now = new Date();

    if (!purgeResult.success) {
      await HostingNode.findOneAndUpdate(
        { _id: lockedNode._id, status: 'RESETTING' },
        {
          $set: {
            status: 'QUARANTINED',
            healthStatus: 'DEGRADED',
            currentAssignedCount: 0,
            pendingReservations: 0,
            capacityRemaining: getNodeMaxCapacity(lockedNode),
            allocationReservations: [],
            quarantineCode: 'RESET_FAILED',
            quarantineReason: `${lockedNode.name} unavailable: reset required.`,
            cleanupFailureReason:
              purgeResult.error || 'Automatic reset failed.',
          },
          $unset: {
            currentAllocationId: 1,
            allocationExpiresAt: 1,
            assignedInstanceId: 1,
          },
          $inc: { allocationRevision: 1 },
        },
      );
      continue;
    }

    await HostingNode.findOneAndUpdate(
      { _id: lockedNode._id, status: 'RESETTING' },
      {
        $set: {
          status: 'AVAILABLE',
          healthStatus: 'HEALTHY',
          cleanStatus: 'CLEAN',
          currentAssignedCount: 0,
          pendingReservations: 0,
          capacityRemaining: getNodeMaxCapacity(lockedNode),
          allocationReservations: [],
          lastResetAt: now,
          lastHealthCheckAt: now,
          ...(purgeResult.resetCompletedAt
            ? { lastCredentialRotationAt: now }
            : {}),
        },
        $unset: {
          currentAllocationId: 1,
          allocationExpiresAt: 1,
          assignedInstanceId: 1,
          quarantineReason: 1,
          quarantineCode: 1,
          cleanupFailureReason: 1,
        },
        $inc: { allocationRevision: 1 },
      },
    );

    await ManagedDatabase.updateMany(
      { hostingNodeId: lockedNode._id, status: 'FAILED' },
      {
        $set: {
          status: 'TERMINATED',
          terminatedAt: now,
          terminationReason:
            'Automatically cleaned before retrying node allocation',
        },
        $unset: { hostingNodeId: 1 },
      },
    );

    return true;
  }

  return false;
}

/**
 * Authoritative Centralized 1:1 Hosting Node Allocation & Provisioning Service (Phase 2 & 4).
 *
 * Implements an explicit, durable, concurrency-safe saga:
 *   1. Atomic CAS reservation claim with fencing token (currentAllocationId) and lease.
 *   2. Link ManagedDatabase record as PROVISIONING with allocation token.
 *   3. Authoritative pre-mutation clean verification (verifyCleanState) before ANY tenant changes.
 *   4. Conditional transition to PROVISIONING upon passing clean verification.
 *   5. Real Rust server mutation (root rotation + customer user creation) with skipCleanVerification.
 *   6. Driver connectivity verification (without false clean-reassignment checks).
 *   7. Atomic commit of customer allocation: instance -> ACTIVE, node -> ASSIGNED.
 *   8. Start billing intervals ONLY after successful ACTIVE transition.
 *   9. Concurrency-safe compensation on failure (release clean nodes, quarantine mutated nodes).
 */
export async function allocateAndProvisionInstance(
  params: AllocateAndProvisionParams,
): Promise<AllocateAndProvisionResult> {
  await connectToDatabase();

  const operationId = `prov_${Date.now()}_${generateSecureToken(6)}`;
  provisioningLog(operationId, 'REQUESTED', {
    instanceId: params.name,
    customerId: String(params.customerId),
    planId: params.planId,
  });

  const now = new Date();

  const plan = getPlan(params.planId);
  if (!plan) {
    throw new Error('Invalid database plan selected.');
  }
  // The paid Shared plan currently uses the regular available-host pipeline.
  // The Free plan is handled separately by the shared-tenant control-plane
  // flow in the instances route, so it never reaches this path.

  const cleanName = params.name.trim().toLowerCase();
  const targetDbName = (params.databaseName || cleanName).replace(/-/g, '_');
  // Use a stable key for the logical create request. This prevents duplicate
  // POSTs (double-clicks, browser retries, or gateway retries) from creating
  // a second reservation for the same customer/name pair.
  const allocationRequestKey =
    params.idempotencyKey?.trim() ||
    `database:${params.customerId.toString()}:${cleanName}:${plan.id}`;

  // Step 1: Atomic conditional claim (CAS) on an allocatable node
  let reservedNode: IHostingNode | null = null;

  let reservation = await reserveHostingNodeSlot({
    nodeId: params.nodeId,
    allocationMode: 'DEDICATED',
    customerId: params.customerId.toString(),
    idempotencyKey: allocationRequestKey,
  });

  if (
    !reservation &&
    !params.nodeId &&
    (await autoRecoverQuarantinedDedicatedNode())
  ) {
    reservation = await reserveHostingNodeSlot({
      allocationMode: 'DEDICATED',
      customerId: params.customerId.toString(),
      idempotencyKey: allocationRequestKey,
    });
  }

  if (reservation) reservedNode = reservation.node;

  if (!reservation || !reservedNode) {
    throw new Error(
      'No dedicated database hosting servers are currently available. Please email support@liorandb.com for this query.',
    );
  }

  const allocationToken = reservation.reservation.token;
  provisioningLog(operationId, 'RESERVED', {
    nodeId: reservedNode._id.toString(),
    nodeName: reservedNode.name,
  });

  // A reused reservation belongs to another request already provisioning this
  // logical database. Never create a second ManagedDatabase against it.
  if (reservation.reused) {
    const existingInstance = await ManagedDatabase.findOne({
      allocationToken,
      customerId: params.customerId,
      name: cleanName,
    })
      .select('_id status')
      .lean();
    if (existingInstance) {
      throw new Error(
        existingInstance.status === 'PROVISIONING' ||
          existingInstance.status === 'PENDING'
          ? 'Database provisioning is already in progress for this name. Please refresh shortly.'
          : 'A database with this name is already being fulfilled. Please refresh your database list.',
      );
    }
    throw new Error(
      'Database provisioning is already in progress for this name. Please refresh shortly.',
    );
  }

  // Step 2: Create ManagedDatabase record linked to this allocation
  const masterUsername = 'admin';
  let masterPassword = params.initialPassword || generateDatabasePassword(24);
  const controlPlaneEndpoint = resolveControlPlaneEndpoint(reservedNode);
  const hourlyRatePaise =
    plan.hourlyRatePaise || (params.planId === 'shared' ? 100 : 800);
  const backupMonthlyPaise = params.backupEnabled ? BACKUP_MONTHLY_PAISE : 0;

  let instance: IManagedDatabase;
  try {
    instance = await ManagedDatabase.create({
      customerId: params.customerId,
      userId: params.customerId,
      hostingNodeId: reservedNode._id,
      name: cleanName,
      planId: plan.id,
      planName: plan.name,
      hourlyRatePaise,
      backupEnabled: Boolean(params.backupEnabled),
      backupMonthlyPaise,
      couponCode: params.couponCode,
      couponDiscountPercentage: params.couponDiscountPercentage || 0,
      status: 'PROVISIONING',
      allocationToken,
      provisioningStage: 'PROVISIONING',
      host: reservedNode.dbUrl,
      port: reservedNode.port || 27018,
      grpcUrl: reservedNode.grpcUrl,
      grpcPort: reservedNode.grpcPort || 27019,
      controlPlaneEndpoint,
      databaseName: targetDbName,
      username: masterUsername,
      rootUsername: masterUsername,
      databaseUsers: [
        {
          username: masterUsername,
          role: 'database_admin',
          status: 'ACTIVE',
          encryptedPassword: encrypt(masterPassword),
          createdAt: now,
        },
      ],
    });

    // Link the durable reservation to the ManagedDatabase without replacing
    // the shared allocation registry.
    await bindHostingReservationToInstance(
      reservedNode._id.toString(),
      allocationToken,
      instance._id.toString(),
    );
  } catch (dbErr: unknown) {
    // Release node reservation back to AVAILABLE if instance creation failed before any Rust call
    await releaseHostingNodeReservation(
      reservedNode._id.toString(),
      allocationToken,
    );
    await HostingNode.findOneAndUpdate(
      { _id: reservedNode._id },
      {
        $set: {
          status: 'AVAILABLE',
          currentAssignedCount: 0,
        },
        $unset: {
          currentAllocationId: 1,
          allocationExpiresAt: 1,
          assignedInstanceId: 1,
        },
      },
    );
    throw dbErr;
  }

  // Step 3: Pre-allocation health and readiness probe (strictly BEFORE any customer mutations begin)
  const client = LioranDBAdminClient.forNode(reservedNode);
  let serverStatus;

  try {
    serverStatus = await client.getServerStatus();
    if (serverStatus.status !== 'HEALTHY' && serverStatus.state !== 'Ready') {
      const statusFailReason = `${reservedNode.name} unavailable: server is not in Ready state (current state: ${serverStatus.state || serverStatus.status})`;

      await HostingNode.findOneAndUpdate(
        { _id: reservedNode._id },
        {
          $set: {
            status: 'AVAILABLE',
            healthStatus: 'DEGRADED',
            currentAssignedCount: 0,
          },
          $unset: {
            currentAllocationId: 1,
            allocationExpiresAt: 1,
            assignedInstanceId: 1,
            quarantineReason: 1,
            quarantineCode: 1,
            cleanupFailureReason: 1,
          },
        },
      );

      instance.status = 'FAILED';
      instance.provisioningStage = 'HEALTH_CHECK_FAILED';
      instance.lastProvisioningError = statusFailReason;
      instance.hostingNodeId = undefined;
      await instance.save();

      throw new Error(statusFailReason);
    }

    if (
      reservedNode.serverIdentity &&
      serverStatus.instanceId &&
      reservedNode.serverIdentity.toLowerCase() !==
        serverStatus.instanceId.toLowerCase()
    ) {
      const identityMismatchReason = `${reservedNode.name} unavailable: server identity mismatch (expected '${reservedNode.serverIdentity}', received '${serverStatus.instanceId}')`;

      await HostingNode.findOneAndUpdate(
        { _id: reservedNode._id },
        {
          $set: {
            status: 'AVAILABLE',
            currentAssignedCount: 0,
          },
          $unset: {
            currentAllocationId: 1,
            allocationExpiresAt: 1,
            assignedInstanceId: 1,
            quarantineReason: 1,
            quarantineCode: 1,
            cleanupFailureReason: 1,
          },
        },
      );

      instance.status = 'FAILED';
      instance.provisioningStage = 'IDENTITY_MISMATCH';
      instance.lastProvisioningError = identityMismatchReason;
      instance.hostingNodeId = undefined;
      await instance.save();

      throw new Error(identityMismatchReason);
    }

    // The live control-plane response is authoritative for legacy nodes that
    // were registered before serverIdentity was persisted in the dashboard.
    // Persist it before reset so the reset request targets the actual Rust
    // instance rather than the placeholder "primary" identifier.
    await HostingNode.findByIdAndUpdate(reservedNode._id, {
      $set: {
        healthStatus: 'HEALTHY',
        lastHealthCheckAt: new Date(),
        ...(serverStatus.instanceId
          ? { serverIdentity: serverStatus.instanceId }
          : {}),
      },
    });
  } catch (preCheckErr: unknown) {
    const preCheckMsg =
      preCheckErr instanceof Error ? preCheckErr.message : String(preCheckErr);
    await releaseHostingNodeReservation(
      reservedNode._id.toString(),
      allocationToken,
    );
    await HostingNode.findOneAndUpdate(
      { _id: reservedNode._id },
      {
        $set: {
          status: 'AVAILABLE',
          currentAssignedCount: 0,
        },
        $unset: {
          currentAllocationId: 1,
          allocationExpiresAt: 1,
          assignedInstanceId: 1,
          quarantineReason: 1,
          quarantineCode: 1,
          cleanupFailureReason: 1,
        },
      },
    );
    instance.status = 'FAILED';
    instance.provisioningStage = 'PRE_CHECK_FAILED';
    instance.lastProvisioningError = preCheckMsg;
    instance.hostingNodeId = undefined;
    await instance.save();
    throw preCheckErr;
  }

  // Step 4: Always perform an authoritative Rust reset before allocation.
  // This protects against stale data even when dashboard allocation metadata
  // says the node is clean or a prior termination was interrupted.
  try {
    const resetResult = await client.resetInstance({
      instanceId:
        serverStatus.instanceId || reservedNode.serverIdentity || 'primary',
      confirmation: 'RESET_INSTANCE',
    });

    const isResetConfirmed = [resetResult.state, resetResult.status].some(
      (value) =>
        ['READY', 'ACTIVE', 'OK', 'HEALTHY', 'RESET', 'RESTARTED'].includes(
          String(value).toUpperCase(),
        ),
    );

    if (!isResetConfirmed) {
      throw new Error(`${reservedNode.name} unavailable: reset required.`);
    }

    if (resetResult.newGeneratedRootPassword) {
      masterPassword = resetResult.newGeneratedRootPassword;
    }

    await client.waitForReady({ attempts: 8, delayMs: 1000 });

    await HostingNode.findByIdAndUpdate(reservedNode._id, {
      $set: {
        lastResetAt: new Date(),
        encryptedDefaultRootPassword: resetResult.newGeneratedRootPassword
          ? encrypt(resetResult.newGeneratedRootPassword)
          : reservedNode.encryptedDefaultRootPassword,
      },
      $unset: {
        requiresReset: 1,
        quarantineReason: 1,
        quarantineCode: 1,
        cleanupFailureReason: 1,
      },
    });
  } catch (resetErr: unknown) {
    const resetMsg =
      resetErr instanceof Error ? resetErr.message : String(resetErr);
    const conciseQuarantineMsg = `${reservedNode.name} unavailable: reset required.`;
    await releaseHostingNodeReservation(
      reservedNode._id.toString(),
      allocationToken,
    );
    await HostingNode.findOneAndUpdate(
      { _id: reservedNode._id },
      {
        $set: {
          status: 'QUARANTINED',
          quarantineCode: 'RESET_FAILED',
          quarantineReason: conciseQuarantineMsg,
          cleanupFailureReason: resetMsg,
          currentAssignedCount: 0,
        },
        $unset: {
          currentAllocationId: 1,
          allocationExpiresAt: 1,
          assignedInstanceId: 1,
        },
      },
    );
    instance.status = 'FAILED';
    instance.provisioningStage = 'RESET_FAILED';
    instance.lastProvisioningError = conciseQuarantineMsg;
    await instance.save();
    throw new Error(conciseQuarantineMsg);
  }

  instance.provisioningStage = 'MUTATING_RUST';
  await instance.save();
  provisioningLog(operationId, 'MUTATING_RUST', {
    instanceId: instance._id.toString(),
    nodeId: reservedNode._id.toString(),
  });

  // Step 5: Execute Rust Control Plane Mutations
  let deploymentResult: DeploymentResult;
  try {
    deploymentResult = await provisioningProvider.createDeployment({
      customerId: params.customerId.toString(),
      customerEmail: params.customerEmail,
      deploymentName: cleanName,
      username: masterUsername,
      password: masterPassword,
      host: reservedNode.dbUrl,
      port: reservedNode.port || 27018,
      databaseName: targetDbName,
      planId: plan.id,
      nodeId: reservedNode._id.toString(),
      skipCleanVerification: true,
      idempotencyKey: allocationRequestKey,
    });

    if (!deploymentResult.success || !deploymentResult.nativeConnectionUri) {
      throw new Error(
        deploymentResult.error ||
          'Failed to complete deployment on Rust control plane',
      );
    }
  } catch (mutationErr: unknown) {
    const mutMsg =
      mutationErr instanceof Error ? mutationErr.message : String(mutationErr);
    provisioningLog(operationId, 'MUTATION_FAILED', {
      instanceId: instance._id.toString(),
      nodeId: reservedNode._id.toString(),
      failureReason: mutMsg,
    });

    const conciseQuarantineMsg = `${reservedNode.name} unavailable: reset required.`;

    const rollback = await client
      .purgeAndResetTenant({
        instanceId: reservedNode.serverIdentity || 'primary',
        expectedInstanceName: reservedNode.name,
        nodeId: reservedNode._id.toString(),
      })
      .catch((error) => ({
        success: false,
        error: error instanceof Error ? error.message : String(error),
      }));
    provisioningLog(operationId, 'ROLLBACK', {
      instanceId: instance._id.toString(),
      nodeId: reservedNode._id.toString(),
      rollbackResult: rollback,
    });

    await releaseHostingNodeReservation(
      reservedNode._id.toString(),
      allocationToken,
    );
    await HostingNode.findOneAndUpdate(
      { _id: reservedNode._id },
      {
        $set: {
          status: 'QUARANTINED',
          quarantineCode: 'MUTATION_FAILED',
          cleanStatus: 'DIRTY',
          currentAssignedCount: 0,
          quarantineReason: conciseQuarantineMsg,
          cleanupFailureReason: mutMsg,
        },
        $unset: {
          currentAllocationId: 1,
          allocationExpiresAt: 1,
          assignedInstanceId: 1,
        },
      },
    );
    if (rollback.success) {
      await HostingNode.findOneAndUpdate(
        { _id: reservedNode._id },
        {
          $set: {
            status: 'AVAILABLE',
            healthStatus: 'HEALTHY',
            cleanStatus: 'CLEAN',
            currentAssignedCount: 0,
            pendingReservations: 0,
            capacityRemaining: getNodeMaxCapacity(reservedNode),
          },
          $unset: {
            quarantineReason: 1,
            quarantineCode: 1,
            cleanupFailureReason: 1,
            currentAllocationId: 1,
            allocationExpiresAt: 1,
            assignedInstanceId: 1,
          },
        },
      );
    }

    instance.status = 'FAILED';
    instance.provisioningStage = 'MUTATION_FAILED';
    instance.lastProvisioningError = rollback.success
      ? mutMsg
      : conciseQuarantineMsg;
    instance.adminNotes = `Provisioning mutation failed: ${mutMsg}`;
    await instance.save();

    throw new Error(
      rollback.success
        ? 'Database provisioning failed and was safely rolled back. Please try again.'
        : conciseQuarantineMsg,
    );
  }

  // Step 6: Verify client connectivity and logical database accessibility
  const isMockProvider = process.env.LIORANDB_MOCK_DRIVER === 'true';
  if (!isMockProvider) {
    try {
      await LioranDBAdminClient.forNode(reservedNode).verifyCustomerReadiness({
        database: targetDbName,
        username: deploymentResult.effectiveUsername || masterUsername,
        password:
          deploymentResult.generatedPassword || params.initialPassword || '',
      });
    } catch (readinessErr: unknown) {
      const readMsg =
        readinessErr instanceof Error
          ? readinessErr.message
          : String(readinessErr);
      logReadinessFailureDiagnostics({
        endpoint: resolveControlPlaneEndpoint(reservedNode),
        database: targetDbName,
        selectedTransport: 'http',
        tls: true,
        error: readinessErr,
      });
      const failReason = `${reservedNode.name} unavailable: reset required.`;
      provisioningLog(operationId, 'READINESS_FAILED', {
        instanceId: instance._id.toString(),
        nodeId: reservedNode._id.toString(),
        failureReason: readMsg,
      });
      const rollback = await client
        .purgeAndResetTenant({
          instanceId: reservedNode.serverIdentity || 'primary',
          expectedInstanceName: reservedNode.name,
          nodeId: reservedNode._id.toString(),
        })
        .catch((error) => ({
          success: false,
          error: error instanceof Error ? error.message : String(error),
        }));
      provisioningLog(operationId, 'ROLLBACK', {
        instanceId: instance._id.toString(),
        nodeId: reservedNode._id.toString(),
        rollbackResult: rollback,
      });

      await releaseHostingNodeReservation(
        reservedNode._id.toString(),
        allocationToken,
      );
      await HostingNode.findOneAndUpdate(
        { _id: reservedNode._id },
        {
          $set: {
            status: 'QUARANTINED',
            quarantineCode: 'READINESS_FAILED',
            cleanStatus: 'DIRTY',
            currentAssignedCount: 0,
            quarantineReason: failReason,
            cleanupFailureReason: readMsg,
          },
          $unset: {
            currentAllocationId: 1,
            allocationExpiresAt: 1,
            assignedInstanceId: 1,
          },
        },
      );
      if (rollback.success) {
        await HostingNode.findOneAndUpdate(
          { _id: reservedNode._id },
          {
            $set: {
              status: 'AVAILABLE',
              healthStatus: 'HEALTHY',
              cleanStatus: 'CLEAN',
              currentAssignedCount: 0,
              pendingReservations: 0,
              capacityRemaining: getNodeMaxCapacity(reservedNode),
            },
            $unset: {
              quarantineReason: 1,
              quarantineCode: 1,
              cleanupFailureReason: 1,
              currentAllocationId: 1,
              allocationExpiresAt: 1,
              assignedInstanceId: 1,
            },
          },
        );
      }

      instance.status = 'FAILED';
      instance.provisioningStage = 'READINESS_FAILED';
      instance.lastProvisioningError = rollback.success ? readMsg : failReason;
      instance.adminNotes = failReason;
      await instance.save();

      throw new Error(
        rollback.success
          ? 'Database connectivity verification failed and was safely rolled back. Please try again.'
          : failReason,
      );
    }
  }

  // Step 7: Atomically commit customer allocation (ACTIVE & ASSIGNED)
  const finalNow = new Date();
  const effectivePassword =
    deploymentResult.generatedPassword || masterPassword;

  instance.encryptedConnectionUri = encrypt(
    deploymentResult.nativeConnectionUri,
  );
  instance.encryptedControlPlaneCredential = encrypt(effectivePassword);
  instance.username = deploymentResult.effectiveUsername || instance.username;
  instance.rootUsername =
    deploymentResult.effectiveUsername || instance.rootUsername;
  instance.providerDatabaseId = deploymentResult.providerDatabaseId;
  instance.host = deploymentResult.connectionHost || instance.host;
  instance.port = deploymentResult.connectionPort || instance.port;
  instance.grpcUrl = deploymentResult.grpcEndpoint || instance.grpcUrl;
  instance.grpcPort = deploymentResult.grpcEndpoint
    ? Number(
        new URL(`http://${deploymentResult.grpcEndpoint}`).port ||
          instance.grpcPort ||
          27019,
      )
    : instance.grpcPort;
  instance.status = 'ACTIVE';
  instance.provisioningStage = 'COMPLETED';
  instance.provisionedAt = finalNow;
  instance.billingStartedAt = finalNow;
  instance.serverVersion = deploymentResult.serverVersion || '2.4.1';
  instance.serverHealth = 'HEALTHY';
  instance.providerDeploymentId = deploymentResult.providerDeploymentId;
  instance.opsPerSecondLimit = plan.opsPerSecondLimit || 3000;
  instance.documentLimit = plan.documentLimit || 1000;
  // Keep lifecycle operations aligned with the physical allocation mode. A
  // paid Shared plan provisioned on the available dedicated-host pipeline
  // must use dedicated cleanup/user-management behavior until paid shared
  // tenant creation is exposed by the Rust control plane.
  instance.type =
    reservedNode.allocationMode === 'SHARED' ? 'shared' : 'dedicated';
  instance.lastCredentialRotationAt = finalNow;
  instance.rootRotatedAt = finalNow;
  if (instance.backupEnabled) {
    instance.backupStartedAt = finalNow;
  }

  const updatedAdminPasswordEncrypted = encrypt(effectivePassword);
  const effectiveUsername = deploymentResult.effectiveUsername || masterUsername;
  const customerUser = (instance.databaseUsers || []).find(
    (u) => u.username.toLowerCase() === effectiveUsername.toLowerCase(),
  );
  if (customerUser) {
    customerUser.userId = deploymentResult.providerUserId;
    customerUser.encryptedPassword = updatedAdminPasswordEncrypted;
    customerUser.role = deploymentResult.providerRoles?.[0] || customerUser.role || 'database_admin';
    customerUser.status = 'ACTIVE';
    customerUser.updatedAt = finalNow;
  } else {
    instance.databaseUsers = [
      ...(instance.databaseUsers || []).filter(
        (u) => u.username.toLowerCase() !== masterUsername.toLowerCase(),
      ),
      {
        userId: deploymentResult.providerUserId,
        username: effectiveUsername,
        role: deploymentResult.providerRoles?.[0] || 'database_admin',
        status: 'ACTIVE',
        encryptedPassword: updatedAdminPasswordEncrypted,
        createdAt: finalNow,
      },
    ];
  }

  await instance.save();
  provisioningLog(operationId, 'ACTIVE', {
    instanceId: instance._id.toString(),
    nodeId: reservedNode._id.toString(),
    deploymentType: instance.type,
  });

  await finalizeHostingNodeSlot({
    nodeId: reservedNode._id.toString(),
    token: allocationToken,
    instanceId: instance._id.toString(),
    serverVersion: deploymentResult.serverVersion || '2.4.1',
  });
  await HostingNode.updateOne(
    { _id: reservedNode._id },
    { $set: { healthStatus: 'HEALTHY', lastCredentialRotationAt: finalNow } },
  );
  const updatedNode = await HostingNode.findById(reservedNode._id);

  // Step 8: Create initial billing interval record strictly AFTER active transition
  await BillingInterval.create({
    instanceId: instance._id,
    customerId: instance.customerId,
    startedAt: finalNow,
    hourlyRatePaise,
    backupMonthlyPaise,
    backupEnabled: instance.backupEnabled,
    planId: instance.planId,
    planName: instance.planName,
    couponCode: instance.couponCode,
    couponDiscountPercentage: instance.couponDiscountPercentage,
  });

  return {
    instance,
    node: (updatedNode || reservedNode) as IHostingNode,
    masterPassword: effectivePassword,
    nativeConnectionUri: deploymentResult.nativeConnectionUri,
  };
}

/**
 * Backward-compatible provisioning service method
 * Transitions an instance record through the state machine to ACTIVE with verified credentials.
 * Billing starts ONLY upon successful transition to ACTIVE.
 */
export async function provisionInstance(
  instanceOrId: string | IManagedDatabase,
  optionsOrEmail?:
    string | { customerEmail?: string; initialPassword?: string },
): Promise<IManagedDatabase> {
  const customerEmail =
    typeof optionsOrEmail === 'string'
      ? optionsOrEmail
      : optionsOrEmail?.customerEmail;
  const initialPassword =
    typeof optionsOrEmail === 'object'
      ? optionsOrEmail?.initialPassword
      : undefined;
  await connectToDatabase();

  const instance =
    typeof instanceOrId === 'string'
      ? await ManagedDatabase.findById(instanceOrId)
      : instanceOrId;

  if (!instance) {
    throw new Error('Database instance not found');
  }

  if (instance.planId === 'free') {
    const shared = await provisionFreeSharedTenant({
      ownerId: instance.customerId.toString(),
      ownerEmail: customerEmail,
      idempotencyKey: `retry-${instance._id.toString()}`,
    });
    const refreshed = await ManagedDatabase.findById(instance._id);
    if (!refreshed)
      throw new Error(
        'Shared database record was not synchronized after provisioning.',
      );
    return refreshed;
  }

  // 1. Atomically reserve an available hosting node if not already assigned
  let node: IHostingNode | null = null;
  const retryAllocationKey =
    instance.allocationToken || `retry-${instance._id.toString()}`;
  const reservation = await reserveHostingNodeSlot({
    nodeId: instance.hostingNodeId?.toString(),
    allocationMode: 'DEDICATED',
    customerId: instance.customerId.toString(),
    instanceId: instance._id.toString(),
    idempotencyKey: retryAllocationKey,
  });
  if (reservation) {
    node = reservation.node;
    instance.allocationToken = reservation.reservation.token;
  }

  if (!node) {
    instance.status = 'FAILED';
    instance.adminNotes =
      'No dedicated database hosting servers available for assignment';
    await instance.save();
    throw new Error(
      'No dedicated database hosting servers are currently available. Please email support@liorandb.com for this query.',
    );
  }

  const plan = getPlan(instance.planId);
  const region = node.region || 'Asia (Mumbai)';
  const host = node.dbUrl;
  const port = node.port || 27018;
  const grpcUrl = node.grpcUrl;
  const grpcPort = node.grpcPort || 27019;
  const databaseName = instance.databaseName || 'default';
  const username = 'admin';

  instance.hostingNodeId = node._id;
  instance.host = host;
  instance.port = port;
  instance.grpcUrl = grpcUrl;
  instance.grpcPort = grpcPort;
  instance.region = region;
  instance.status = 'PROVISIONING';
  await instance.save();

  // 2. Call the provisioning provider to interact with the real Rust control plane
  const deploymentResult = await provisioningProvider.createDeployment({
    customerId: instance.customerId.toString(),
    customerEmail: customerEmail || 'customer@liorandb.com',
    deploymentName: instance.name,
    username,
    password: initialPassword,
    host,
    port,
    databaseName,
    planId: instance.planId,
    nodeId: node._id.toString(),
    skipCleanVerification: true,
  });

  if (!deploymentResult.success || !deploymentResult.nativeConnectionUri) {
    instance.status = 'FAILED';
    instance.adminNotes =
      deploymentResult.error || 'Failed to provision on Rust server';
    await instance.save();

    if (instance.allocationToken) {
      await releaseHostingNodeReservation(
        node._id.toString(),
        instance.allocationToken,
      );
    }
    await HostingNode.findByIdAndUpdate(node._id, {
      $set: {
        status: 'QUARANTINED',
        quarantineCode: 'MUTATION_FAILED',
        cleanStatus: 'DIRTY',
        currentAssignedCount: 0,
        quarantineReason: `${node.name} unavailable: reset required.`,
        cleanupFailureReason: deploymentResult.error,
      },
      $unset: {
        currentAllocationId: 1,
        allocationExpiresAt: 1,
        assignedInstanceId: 1,
      },
    });

    throw new Error(`${node.name} unavailable: reset required.`);
  }

  // 3. Authoritatively verify physical server reachability and customer database accessibility
  const isMockProvider = process.env.LIORANDB_MOCK_DRIVER === 'true';
  if (!isMockProvider) {
    try {
      const readinessClient = LioranDBAdminClient.forNode(node);
      await readinessClient.verifyCustomerReadiness({
        database: databaseName,
        username: deploymentResult.effectiveUsername || username,
        password: deploymentResult.generatedPassword || initialPassword || '',
      });
    } catch (readinessErr: unknown) {
      const errMessage =
        readinessErr instanceof Error
          ? readinessErr.message
          : String(readinessErr);
      logReadinessFailureDiagnostics({
        endpoint: resolveControlPlaneEndpoint(node),
        database: databaseName,
        selectedTransport: 'http',
        tls: true,
        error: readinessErr,
      });
      const failReason = `${node.name} unavailable: reset required.`;
      instance.status = 'FAILED';
      instance.adminNotes = `Readiness check failed: ${errMessage}`;
      await instance.save();

      await HostingNode.findByIdAndUpdate(node._id, {
        $set: {
          status: 'QUARANTINED',
          quarantineCode: 'READINESS_FAILED',
          currentAssignedCount: 0,
          quarantineReason: failReason,
          cleanupFailureReason: errMessage,
        },
        $unset: {
          currentAllocationId: 1,
          allocationExpiresAt: 1,
          assignedInstanceId: 1,
        },
      });

      throw new Error(failReason);
    }
  }

  const now = new Date();
  const hourlyRatePaise =
    plan?.hourlyRatePaise || (instance.planId === 'shared' ? 100 : 800);
  const backupMonthlyPaise = instance.backupEnabled ? BACKUP_MONTHLY_PAISE : 0;

  // 4. Store encrypted native connection URI and admin password, mark ACTIVE
  instance.encryptedConnectionUri = encrypt(
    deploymentResult.nativeConnectionUri,
  );
  instance.username = deploymentResult.effectiveUsername || instance.username;
  instance.rootUsername =
    deploymentResult.effectiveUsername || instance.rootUsername;
  instance.providerDatabaseId = deploymentResult.providerDatabaseId;
  instance.host = deploymentResult.connectionHost || instance.host;
  instance.port = deploymentResult.connectionPort || instance.port;
  instance.grpcUrl = deploymentResult.grpcEndpoint || instance.grpcUrl;
  instance.grpcPort = deploymentResult.grpcEndpoint
    ? Number(
        new URL(`http://${deploymentResult.grpcEndpoint}`).port ||
          instance.grpcPort ||
          27019,
      )
    : instance.grpcPort;
  if (deploymentResult.generatedPassword) {
    instance.encryptedControlPlaneCredential = encrypt(
      deploymentResult.generatedPassword,
    );
  }
  instance.status = 'ACTIVE';
  instance.planName = plan?.name || 'Dedicated';
  instance.hourlyRatePaise = hourlyRatePaise;
  instance.backupMonthlyPaise = backupMonthlyPaise;
  instance.provisionedAt = now;
  instance.billingStartedAt = now;
  instance.serverVersion = deploymentResult.serverVersion || '2.4.1';
  instance.serverHealth = 'HEALTHY';
  instance.providerDeploymentId = deploymentResult.providerDeploymentId;
  instance.opsPerSecondLimit = plan?.opsPerSecondLimit || 3000;
  instance.documentLimit = plan?.documentLimit || 1000;
  instance.type = node.allocationMode === 'SHARED' ? 'shared' : 'dedicated';
  instance.lastCredentialRotationAt = now;
  instance.rootRotatedAt = now;

  if (instance.backupEnabled) {
    instance.backupStartedAt = now;
  }

  const adminEncryptedPassword = deploymentResult.generatedPassword
    ? encrypt(deploymentResult.generatedPassword)
    : undefined;

  if (!instance.databaseUsers || instance.databaseUsers.length === 0) {
    instance.databaseUsers = [
      {
        username,
        role: deploymentResult.providerRoles?.[0] || 'database_admin',
        status: 'ACTIVE',
        encryptedPassword: adminEncryptedPassword,
        createdAt: now,
      },
    ];
  } else {
    const adminUser = instance.databaseUsers.find(
      (u) => u.username === username,
    );
    if (adminUser && adminEncryptedPassword) {
      adminUser.encryptedPassword = adminEncryptedPassword;
      adminUser.role = deploymentResult.providerRoles?.[0] || adminUser.role || 'database_admin';
      adminUser.userId = deploymentResult.providerUserId || adminUser.userId;
      adminUser.status = 'ACTIVE';
      adminUser.updatedAt = now;
    }
  }

  await instance.save();

  // 4. Commit the fenced dedicated allocation and keep its active registry entry.
  if (instance.allocationToken) {
    await finalizeHostingNodeSlot({
      nodeId: node._id.toString(),
      token: instance.allocationToken,
      instanceId: instance._id.toString(),
      serverVersion: deploymentResult.serverVersion || '2.4.1',
    });
  }
  await HostingNode.updateOne(
    { _id: node._id },
    { $set: { healthStatus: 'HEALTHY', lastCredentialRotationAt: now } },
  );

  // 5. Create initial billing interval record only after active verification
  await BillingInterval.create({
    instanceId: instance._id,
    customerId: instance.customerId,
    startedAt: now,
    hourlyRatePaise,
    backupMonthlyPaise,
    backupEnabled: instance.backupEnabled,
    planId: instance.planId,
    planName: instance.planName,
    couponCode: instance.couponCode,
    couponDiscountPercentage: instance.couponDiscountPercentage,
  });

  return instance;
}

@Injectable()
export class ProvisioningService {
  allocateAndProvision(params: AllocateAndProvisionParams) {
    return allocateAndProvisionInstance(params);
  }
  provision(
    instanceOrId: string | IManagedDatabase,
    optionsOrEmail?:
      string | { customerEmail?: string; initialPassword?: string },
  ) {
    return provisionInstance(instanceOrId, optionsOrEmail);
  }
  createDeployment(params: DeploymentParams) {
    return provisioningProvider.createDeployment(params);
  }
  suspendDeployment(instanceId: string, reason?: string) {
    return provisioningProvider.suspendDeployment(instanceId, reason);
  }
  resumeDeployment(instanceId: string) {
    return provisioningProvider.resumeDeployment(instanceId);
  }
  rotateCredentials(instanceId: string) {
    return provisioningProvider.rotateCredentials(instanceId);
  }
  resetDeployment(instanceId: string, confirmation: string) {
    return provisioningProvider.resetDeployment(instanceId, confirmation);
  }
  terminateDeployment(instanceId: string) {
    return provisioningProvider.terminateDeployment(instanceId);
  }
  getDeploymentStatus(instanceId: string) {
    return provisioningProvider.getDeploymentStatus(instanceId);
  }
}
