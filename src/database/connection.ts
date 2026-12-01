import {
  LioranDBClient,
  Db,
  parseConnectionString,
  ConfigurationError,
  ConnectionError,
  DRIVER_ERROR_CODES,
} from '@liorandb/driver';

const MAX_DATABASE_CONNECTION_ATTEMPTS = 3;
const DATABASE_RETRY_BASE_DELAY_MS = 250;
const DATABASE_RETRY_MAX_DELAY_MS = 2_000;

type DatabaseInitializationStatus = 'not_started' | 'initializing' | 'ready' | 'failed';
export type DatabaseFailureStage =
  | 'connectivity'
  | 'schema_compatibility'
  | 'index_initialization';

export interface DatabaseInitializationSnapshot {
  status: DatabaseInitializationStatus;
  dependencyAvailable: boolean;
  lastFailure?: {
    failureStage: DatabaseFailureStage;
    errorType: string;
    errorCode: string;
    failedInitializationOperation: string;
    dependencyAvailable: boolean;
  };
}

interface DatabaseErrorLike {
  name?: unknown;
  code?: unknown;
  category?: unknown;
  retryable?: unknown;
}

export class DatabaseInitializationError extends Error {
  public readonly operation: string;
  public override readonly cause: unknown;

  constructor(operation: string, cause: unknown) {
    super('Required database initialization failed.', { cause });
    this.name = 'DatabaseInitializationError';
    this.operation = operation;
    this.cause = cause;
  }
}

class DatabaseAttemptError extends Error {
  public readonly operation: string;
  public readonly dependencyAvailable: boolean;
  public override readonly cause: unknown;

  constructor(operation: string, dependencyAvailable: boolean, cause: unknown) {
    super('Database connection attempt failed.', { cause });
    this.name = 'DatabaseAttemptError';
    this.operation = operation;
    this.dependencyAvailable = dependencyAvailable;
    this.cause = cause;
  }
}

declare global {
  var __liorandbClient: LioranDBClient | null;
  var __liorandbPromise: Promise<LioranDBClient> | null;
  var __liorandbDb: Db | null;
  var __liorandbInitialization: DatabaseInitializationSnapshot;
}

global.__liorandbClient ??= null;
global.__liorandbPromise ??= null;
global.__liorandbDb ??= null;
global.__liorandbInitialization ??= {
  status: 'not_started',
  dependencyAvailable: false,
};

const TRANSIENT_CONNECTION_CODES = new Set<string>([
  DRIVER_ERROR_CODES.CONNECTION_REFUSED,
  DRIVER_ERROR_CODES.CONNECTION_RESET,
  DRIVER_ERROR_CODES.CONNECTION_CLOSED,
  DRIVER_ERROR_CODES.DNS_RESOLUTION_FAILED,
  DRIVER_ERROR_CODES.REQUEST_TIMEOUT,
  DRIVER_ERROR_CODES.SERVER_UNAVAILABLE,
  DRIVER_ERROR_CODES.SERVER_OVERLOADED,
  DRIVER_ERROR_CODES.SERVER_NOT_READY,
  DRIVER_ERROR_CODES.RATE_LIMITED,
]);

function errorLike(error: unknown): DatabaseErrorLike {
  return error && typeof error === 'object' ? (error as DatabaseErrorLike) : {};
}

function errorType(error: unknown): string {
  if (error instanceof Error && error.name) return error.name;
  if (error && typeof error === 'object' && 'constructor' in error) {
    const constructorName = (error as { constructor?: { name?: unknown } }).constructor?.name;
    if (typeof constructorName === 'string' && constructorName) return constructorName;
  }
  return typeof error;
}

function errorCode(error: unknown): string {
  const code = errorLike(error).code;
  return typeof code === 'string' && code ? code : DRIVER_ERROR_CODES.UNKNOWN;
}

function unwrapDatabaseError(error: unknown): unknown {
  let current = error;
  for (let depth = 0; depth < 4; depth += 1) {
    if (!(current instanceof DatabaseInitializationError) || !current.cause) return current;
    current = current.cause;
  }
  return current;
}

function isTransientConnectionError(error: unknown): boolean {
  const details = errorLike(unwrapDatabaseError(error));
  const code = typeof details.code === 'string' ? details.code : '';
  const category = typeof details.category === 'string' ? details.category : '';
  return (
    details.retryable === true ||
    TRANSIENT_CONNECTION_CODES.has(code) ||
    category === 'network' ||
    category === 'timeout' ||
    category === 'server-unavailable' ||
    category === 'server-overloaded'
  );
}

function retryDelayMs(attempt: number): number {
  const exponential = DATABASE_RETRY_BASE_DELAY_MS * 2 ** Math.max(0, attempt - 1);
  const jitter = Math.floor(Math.random() * 100);
  return Math.min(DATABASE_RETRY_MAX_DELAY_MS, exponential + jitter);
}

function failureStageForOperation(operation: string): DatabaseFailureStage {
  if (operation === 'application_database_creation') return 'schema_compatibility';
  if (
    operation === 'application_collections_and_indexes' ||
    operation.startsWith('collection_and_indexes:')
  ) {
    return 'index_initialization';
  }
  return 'connectivity';
}

function setInitializationState(
  status: DatabaseInitializationStatus,
  dependencyAvailable: boolean,
  lastFailure?: DatabaseInitializationSnapshot['lastFailure']
): void {
  global.__liorandbInitialization = {
    status,
    dependencyAvailable,
    ...(lastFailure ? { lastFailure } : {}),
  };
}

function logDatabaseInitializationFailure(input: {
  error: unknown;
  operation: string;
  failureStage: DatabaseFailureStage;
  attempt: number;
  maxAttempts: number;
  retrying: boolean;
  dependencyAvailable: boolean;
}): void {
  const rootError = unwrapDatabaseError(input.error);
  console.warn(
    JSON.stringify({
      event: 'database_initialization_failed',
      level: 'warn',
      errorType: errorType(rootError),
      errorCode: errorCode(rootError),
      failureStage: input.failureStage,
      failedInitializationOperation: input.operation,
      retryStatus: {
        attempt: input.attempt,
        maxAttempts: input.maxAttempts,
        retrying: input.retrying,
      },
      dependencyAvailable: input.dependencyAvailable,
    })
  );
}

async function delayForRetry(attempt: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, retryDelayMs(attempt)));
}

export function getDatabaseInitializationStatus(): DatabaseInitializationSnapshot {
  const state = global.__liorandbInitialization;
  return {
    status: state.status,
    dependencyAvailable: state.dependencyAvailable,
    ...(state.lastFailure ? { lastFailure: { ...state.lastFailure } } : {}),
  };
}

/**
 * Safely redacts credentials from a database connection URI for logging.
 */
export function redactUri(uri: string): string {
  if (!uri) return '[EMPTY_URI]';
  try {
    return uri.replace(/\/\/([^:/?#]+):([^@/?#]*)@/u, '//$1:****@');
  } catch {
    return '[REDACTED_URI]';
  }
}

/**
 * Normalizes and validates the connection URI for the LioranDB TypeScript driver.
 * Supports liorandb://, liorandb+https://, https://, and mongodb:// migration schemes.
 * Ensures the target database is explicitly defined (defaults to 'lcs' for Connexus).
 */
export function resolveLioranDBUri(): string {
  let uri = (process.env.MONGODB_URI || process.env.LIORANDB_URI || '').trim();

  if (!uri) {
    if (process.env.NODE_ENV === 'production') {
      throw new ConfigurationError(
        'Production database connection URI is missing. Define MONGODB_URI or LIORANDB_URI in the environment.'
      );
    }
    if (process.env.NODE_ENV === 'test') {
      return 'liorandb://admin:admin@127.0.0.1:27018/lcs';
    }
    throw new ConfigurationError(
      'MONGODB_URI or LIORANDB_URI environment variable is not defined.'
    );
  }

  // Convert legacy MongoDB connection schemes to native LioranDB driver schemes
  if (uri.startsWith('mongodb+srv://')) {
    uri = uri.replace(/^mongodb\+srv:\/\//, 'liorandb+https://');
  } else if (uri.startsWith('mongodb://')) {
    uri = uri.replace(/^mongodb:\/\//, 'liorandb://');
  }

  // Parse and validate using @liorandb/driver connection parser
  try {
    const parsed = parseConnectionString(uri);
    if (!parsed.host) {
      throw new ConfigurationError('LioranDB connection URI must include a valid host.');
    }
  } catch (err) {
    if (err instanceof ConfigurationError) throw err;
    throw new ConfigurationError(
      `Invalid LioranDB connection URI: ${redactUri(uri)} - ${(err as Error).message}`,
      { cause: err }
    );
  }

  return uri;
}

/**
 * Establishes or reuses a singleton connection to the hosted LioranDB database.
 * Failed attempts are discarded so the next request can reconnect.
 * Callers still receive an error when no real connection is available.
 */
export async function connectToDatabase(): Promise<{ client: LioranDBClient; db: Db }> {
  if (
    global.__liorandbClient &&
    global.__liorandbClient.isConnected() &&
    global.__liorandbDb &&
    global.__liorandbInitialization.status === 'ready'
  ) {
    return { client: global.__liorandbClient, db: global.__liorandbDb };
  }

  if (!global.__liorandbPromise) {
    const previousClient = global.__liorandbClient;
    global.__liorandbClient = null;
    global.__liorandbDb = null;
    setInitializationState('initializing', Boolean(previousClient?.isConnected()));
    global.__liorandbPromise = createDatabaseConnection(previousClient);
  }

  // Every concurrent caller waits on the same attempt. An older caller must
  // never clear a newer attempt that started after its own connection failed.
  const attempt = global.__liorandbPromise;
  try {
    const client = await attempt;
    if (
      !client.isConnected() ||
      !global.__liorandbDb ||
      global.__liorandbInitialization.status !== 'ready'
    ) {
      throw new ConnectionError('Database service is temporarily unavailable. Please try again.');
    }
    return { client, db: global.__liorandbDb };
  } finally {
    if (global.__liorandbPromise === attempt) {
      global.__liorandbPromise = null;
    }
  }
}

async function createDatabaseConnection(previousClient: LioranDBClient | null): Promise<LioranDBClient> {
  let staleClient = previousClient;
  for (let attempt = 1; attempt <= MAX_DATABASE_CONNECTION_ATTEMPTS; attempt += 1) {
    try {
      return await createDatabaseConnectionAttempt(staleClient);
    } catch (error) {
      const failure =
        error instanceof DatabaseAttemptError
          ? error
          : new DatabaseAttemptError('database_connection', false, error);
      const rootError = unwrapDatabaseError(failure.cause);
      const retrying =
        attempt < MAX_DATABASE_CONNECTION_ATTEMPTS && isTransientConnectionError(rootError);
      const lastFailure = {
        failureStage: failureStageForOperation(failure.operation),
        errorType: errorType(rootError),
        errorCode: errorCode(rootError),
        failedInitializationOperation: failure.operation,
        dependencyAvailable: failure.dependencyAvailable,
      };
      setInitializationState(retrying ? 'initializing' : 'failed', failure.dependencyAvailable, lastFailure);
      logDatabaseInitializationFailure({
        error: rootError,
        operation: failure.operation,
        failureStage: failureStageForOperation(failure.operation),
        attempt,
        maxAttempts: MAX_DATABASE_CONNECTION_ATTEMPTS,
        retrying,
        dependencyAvailable: failure.dependencyAvailable,
      });

      if (!retrying) throw rootError;
      await delayForRetry(attempt);
      staleClient = null;
    }
  }

  throw new ConnectionError('Database service is temporarily unavailable. Please try again.');
}

async function createDatabaseConnectionAttempt(previousClient: LioranDBClient | null): Promise<LioranDBClient> {
  let client: LioranDBClient | null = null;
  let operation = 'database_connection';
  try {
    if (previousClient) {
      try {
        await previousClient.close();
      } catch {
        // A stale client must not prevent the next connection attempt.
      }
    }

    const uri = resolveLioranDBUri();
    const parsed = parseConnectionString(uri);
    const targetDbName = parsed.database || 'lcs';
    const isTls =
      parsed.scheme === 'liorandb+https' ||
      parsed.scheme === 'https' ||
      parsed.port === 443 ||
      parsed.port === 8443 ||
      (!parsed.isLoopbackHost && !uri.includes('127.0.0.1') && !uri.includes('localhost'));

    const transport = (process.env.LIORANDB_TRANSPORT as 'grpc' | 'http' | 'auto') || 'grpc';
    const allowHttpFallback = process.env.LIORANDB_ALLOW_HTTP_FALLBACK === 'true';

    operation = 'database_connection';
    // Retain the client even if connect() fails, so its resources can close.
    client = new LioranDBClient(uri, {
      tls: isTls,
      transport,
      allowHttpFallback,
      timeoutMS: 15000,
      connectTimeoutMS: 10000,
      requestTimeoutMS: 15000,
      maxRetries: 2,
    });
    await client.connect();

    if (!client.isConnected()) {
      throw new ConnectionError('LioranDBClient.connect() completed but client is not marked connected.');
    }

    // Idempotently ensure the target application logical database exists on the instance.
    operation = 'application_database_creation';
    try {
      await client.createDatabase(targetDbName);
    } catch (dbError: unknown) {
      const dbErrorLike = errorLike(dbError);
      const message = dbError instanceof Error ? dbError.message.toLowerCase() : '';
      const isConflict =
        dbErrorLike.code === DRIVER_ERROR_CODES.CONFLICT ||
        dbErrorLike.name === 'ConflictError' ||
        message.includes('already exists') ||
        message.includes('conflict');
      if (!isConflict) throw dbError;
    }

    const db = client.db(targetDbName);
    global.__liorandbClient = client;
    global.__liorandbDb = db;

    if (targetDbName === 'lcs') {
      operation = 'application_collections_and_indexes';
      const { initConnexusCollectionsAndIndexes } = await import('./index');
      await initConnexusCollectionsAndIndexes(db);
    }

    setInitializationState('ready', true);
    return client;
  } catch (error) {
    const failureOperation =
      error instanceof DatabaseInitializationError ? error.operation : operation;
    const dependencyAvailable = Boolean(client?.isConnected());
    if (client) {
      try {
        await client.close();
      } catch {
        // Closing a failed client must not replace the recoverable connection error.
      }
    }
    global.__liorandbClient = null;
    global.__liorandbDb = null;
    throw new DatabaseAttemptError(failureOperation, dependencyAvailable, error);
  }
}

/**
 * Returns the active Db instance for data operations.
 * Throws if the database connection cannot be established.
 */
export async function getDb(): Promise<Db> {
  const { db } = await connectToDatabase();
  return db;
}

/**
 * Returns the active LioranDB client instance.
 * Throws if the database connection cannot be established.
 */
export async function getLioranDBClient(): Promise<LioranDBClient> {
  const { client } = await connectToDatabase();
  return client;
}

/**
 * Cleanly closes the active database client connection (for scripts and tests).
 */
export async function disconnectFromDatabase(): Promise<void> {
  if (global.__liorandbClient) {
    try {
      await global.__liorandbClient.close();
    } catch {
      // Ignore close errors
    }
  }

  // Clear all references even when the client already died or a connection
  // attempt is still pending. This lets the next request start a fresh login.
  global.__liorandbClient = null;
  global.__liorandbPromise = null;
  global.__liorandbDb = null;
  setInitializationState('not_started', false);
}

/**
 * Forces a fresh LioranDB authentication/connection attempt.
 * Used by the UI recovery flow when a previously connected client has gone stale.
 */
export async function reconnectToDatabase(): Promise<{ client: LioranDBClient; db: Db }> {
  await disconnectFromDatabase();
  return connectToDatabase();
}

export default connectToDatabase;

