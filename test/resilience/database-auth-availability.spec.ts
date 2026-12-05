import {
  databaseErrorCode,
  invalidateDatabaseConnection,
  isDatabaseAuthenticationError,
  isDatabaseStoragePressureError,
} from '../../src/database/connection';
import { clearMemoryStore, isTransientError, withRetry } from '../../src/database/adapter';
import { measureDatabaseOperation } from '../../src/database/performance';
import { User } from '../../src/database';
import { AdminSharedHostingController } from '../../src/modules/admin/admin-shared-hosting.controller';
import { LioranDBNotFoundError } from '../../src/integrations/liorandb-admin/errors';
import { AuthExceptionFilter } from '../../src/common/filters/auth-exception.filter';

describe('database authentication availability boundaries', () => {
  beforeEach(() => clearMemoryStore());

  afterEach(() => {
    global.__liorandbClient = null;
    global.__liorandbDb = null;
    global.__liorandbPromise = null;
    global.__liorandbInvalidationPromise = null;
    global.__liorandbPermanentFailure = null;
    global.__liorandbInitialization = { status: 'not_started', dependencyAvailable: false };
  });

  it('keeps database authentication failures distinct from customer password failures', () => {
    expect(isDatabaseAuthenticationError({ code: 'LDB_AUTH_REQUIRED', category: 'authentication' })).toBe(true);
    expect(isDatabaseAuthenticationError({ code: 'LDB_AUTH_INVALID_CREDENTIALS', category: 'authentication' })).toBe(true);
    expect(isDatabaseAuthenticationError(new Error('Invalid email or password.'))).toBe(false);
  });

  it('does not retry authentication or storage-pressure failures', async () => {
    expect(isTransientError({ code: 'LDB_AUTH_REQUIRED', category: 'authentication' })).toBe(false);
    expect(isTransientError({ code: 'LDB_STORAGE_PRESSURE', serverCode: 'STORAGE_PRESSURE' })).toBe(false);

    let attempts = 0;
    await expect(withRetry(async () => {
      attempts += 1;
      throw { code: 'LDB_STORAGE_PRESSURE', serverCode: 'STORAGE_PRESSURE' };
    }, 3, 0)).rejects.toMatchObject({ code: 'LDB_STORAGE_PRESSURE' });
    expect(attempts).toBe(1);
  });

  it('invalidates an unusable client once when concurrent requests observe auth failure', async () => {
    const close = jest.fn().mockResolvedValue(undefined);
    global.__liorandbClient = { close, isConnected: () => true } as any;

    const authFailure = { code: 'LDB_AUTH_REQUIRED', category: 'authentication' };
    await Promise.all([
      invalidateDatabaseConnection(authFailure),
      invalidateDatabaseConnection(authFailure),
      invalidateDatabaseConnection(authFailure),
    ]);

    expect(close).toHaveBeenCalledTimes(1);
    expect(global.__liorandbClient).toBeNull();
    expect(global.__liorandbDb).toBeNull();
    expect(global.__liorandbInitialization.status).toBe('failed');
  });

  it('invalidates the singleton after a failed authenticated FindOne without replaying it', async () => {
    const close = jest.fn().mockResolvedValue(undefined);
    global.__liorandbClient = { close, isConnected: () => true } as any;
    const failure = { code: 'LDB_AUTH_REQUIRED', category: 'authentication' };

    await expect(measureDatabaseOperation('users:findOne', async () => { throw failure; })).rejects.toBe(failure);

    expect(close).toHaveBeenCalledTimes(1);
    expect(global.__liorandbClient).toBeNull();
    expect(databaseErrorCode(failure)).toBe('LDB_AUTH_REQUIRED');
  });

  it('maps database failure during login to availability, never invalid customer credentials', () => {
    const response = {
      headersSent: false,
      locals: { requestStartedAt: Date.now() },
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    } as any;
    const host = {
      switchToHttp: () => ({ getResponse: () => response, getRequest: () => ({ correlationId: 'synthetic-request' }) }),
    } as any;
    const logger = { error: jest.fn() } as any;
    const wrapped = new Error('Authentication login operation failed.', {
      cause: { code: 'LDB_AUTH_REQUIRED', category: 'authentication' },
    });

    new AuthExceptionFilter(logger).catch(wrapped, host);

    expect(response.status).toHaveBeenCalledWith(503);
    expect(response.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'DATABASE_AUTHENTICATION_UNAVAILABLE' }));
  });

  it('classifies storage pressure separately from authentication', () => {
    expect(isDatabaseStoragePressureError({ serverCode: 'STORAGE_PRESSURE' })).toBe(true);
    expect(isDatabaseStoragePressureError({ code: 'LDB_AUTH_REQUIRED' })).toBe(false);
  });

  it('does not let an authenticated projection mutate the stored credential', async () => {
    const user = await User.create({ email: 'projection@example.invalid', passwordHash: 'hash-value' });
    const projected = await User.findById(user._id).select('_id email role').lean();
    const full = await User.findById(user._id).lean();

    expect(projected).not.toHaveProperty('passwordHash');
    expect(full).toHaveProperty('passwordHash', 'hash-value');
  });

  it('returns an explicit unconfigured state for shared hosting', async () => {
    const service = {
      getSnapshot: jest.fn().mockRejectedValue(new LioranDBNotFoundError('No shared hosting node is configured.', { requestId: 'shared-hosting-node' })),
      listTenants: jest.fn(),
    };
    const response = { setHeader: jest.fn() } as any;
    const result = await new AdminSharedHostingController(service as any).list(response);

    expect(result).toEqual({ success: true, configured: false, snapshot: null, tenants: [] });
    expect(service.listTenants).not.toHaveBeenCalled();
    expect(response.setHeader).toHaveBeenCalledWith('Cache-Control', 'private, no-store');
  });
});
