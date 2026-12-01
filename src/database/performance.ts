import { AsyncLocalStorage } from 'node:async_hooks';

export interface RequestPerformanceContext {
  databaseOperationCount: number;
  databaseDurationMs: number;
  slowQueryCategories: Set<string>;
}

const requestPerformance = new AsyncLocalStorage<RequestPerformanceContext>();

export function createRequestPerformanceContext(): RequestPerformanceContext {
  return { databaseOperationCount: 0, databaseDurationMs: 0, slowQueryCategories: new Set<string>() };
}

export function runWithRequestPerformanceContext<T>(
  context: RequestPerformanceContext,
  callback: () => T,
): T {
  return requestPerformance.run(context, callback);
}

export function recordDatabaseOperation(operation: string, durationMs: number): void {
  const context = requestPerformance.getStore();
  if (!context) return;
  context.databaseOperationCount += 1;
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
  } finally {
    recordDatabaseOperation(operation, Date.now() - startedAt);
  }
}
