import { isTransientError, withRetry } from '../../src/database/adapter';
import { RateLimitService } from '../../src/common/guards/rate-limit.service';

describe('fault and recovery primitives', () => {
  it.each([
    [{ status: 429 }, true],
    [{ status: 503 }, true],
    [{ status: 504 }, true],
    [{ retryable: true }, true],
    [{ code: 'LDB_REQUEST_TIMEOUT' }, true],
    [{ status: 400 }, false],
    [{ code: 'VALIDATION_FAILED' }, false],
  ])('classifies transient error %j', (error, expected) => {
    expect(isTransientError(error)).toBe(expected);
  });

  it.each([1, 2, 3, 5])('recovers after %i transient failures', async (failures) => {
    let attempts = 0;
    const value = await withRetry(async () => {
      attempts++;
      if (attempts <= failures) throw { status: 503, retryable: true };
      return 'recovered';
    }, failures + 1, 0);
    expect(value).toBe('recovered');
    expect(attempts).toBe(failures + 1);
  });

  it('does not retry permanent failures', async () => {
    let attempts = 0;
    await expect(withRetry(async () => { attempts++; throw { status: 400 }; }, 5, 0)).rejects.toEqual({ status: 400 });
    expect(attempts).toBe(1);
  });

  it('stops after the configured retry budget', async () => {
    let attempts = 0;
    await expect(withRetry(async () => { attempts++; throw { status: 503 }; }, 2, 0)).rejects.toEqual({ status: 503 });
    expect(attempts).toBe(3);
  });

  it('keeps limiter state bounded for a repeated identity', () => {
    const limiter = new RateLimitService() as RateLimitService & { store: Map<string, unknown> };
    for (let i = 0; i < 500; i++) limiter.check('login', 'bounded-client');
    expect(limiter.store.size).toBe(1);
  });
});
