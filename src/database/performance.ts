import { AsyncLocalStorage } from 'node:async_hooks';

export interface RequestPerformanceContext {
  databaseOperationCount: number;
  databaseDurationMs: number;
  databaseOperation?: string;
  slowQueryCategories: Set<string>;
}

const requestPerformance = new AsyncLocalStorage<RequestPerformanceContext>();

export interface RequestPerformanceSnapshot {
  databaseOperationCount: number;
  databaseDurationMs: number;
  databaseOperation?: string;
  slowQueryCategories: string[];
}

export function createRequestPerformanceContext(): RequestPerformanceContext {
  return { databaseOperationCount: 0, databaseDurationMs: 0, slowQueryCategories: new Set<string>() };
}

export function runWithRequestPerformanceContext<T>(
  context: RequestPerformanceContext,
  callback: () => T,
): T {
  return requestPerformance.run(context, callback);
}

export function getRequestPerformanceSnapshot(): RequestPerformanceSnapshot {
  const context = requestPerformance.getStore();
  return {
    databaseOperationCount: context?.databaseOperationCount || 0,
    databaseDurationMs: context?.databaseDurationMs || 0,
    ...(context?.databaseOperation ? { databaseOperation: context.databaseOperation } : {}),
    slowQueryCategories: context ? Array.from(context.slowQueryCategories).slice(0, 10) : [],
  };
}

export function recordDatabaseOperation(operation: string, durationMs: number): void {
  const context = requestPerformance.getStore();
  if (!context) return;
  context.databaseOperationCount += 1;
  context.databaseOperation = operation;
  context.databaseDurationMs += durationMs;
  if (durationMs >= 250) context.slowQueryCategories.add(operation);
}

export async function measureDatabaseOperation<T>(
  operation: string,
  callback: () => Promise<T>,
): Promise<T> {
  const startedAt = Date.now();
  try {
    return await callback();
  } catch (error) {
    // A document-plane auth failure proves that the singleton may no longer
    // carry usable credentials. Discard it once; the next request performs a
    // bounded, shared reconnect instead of replaying this failed operation.
    const { isDatabaseAuthenticationError, invalidateDatabaseConnection } = await import('./connection');
    if (isDatabaseAuthenticationError(error)) {
      await invalidateDatabaseConnection(error);
    }
    throw error;
  } finally {
    recordDatabaseOperation(operation, Date.now() - startedAt);
  }
}
