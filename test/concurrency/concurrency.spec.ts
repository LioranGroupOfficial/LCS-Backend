import { RateLimitService } from '../../src/common/guards/rate-limit.service';
import { clearMemoryStore } from '../../src/database/adapter';
import { Wallet, User } from '../../src/database';

describe('bounded concurrency behavior', () => {
  beforeEach(() => clearMemoryStore());

  it.each([1, 10, 25, 50, 100])('keeps %i independent synthetic users isolated', async (count) => {
    const users = await Promise.all(Array.from({ length: count }, (_, i) => User.create({ email: `u${i}@example.invalid`, passwordHash: 'hash' })));
    const results = await Promise.all(users.map((user) => User.findById(user._id).lean()));
    expect(results).toHaveLength(count);
    expect(new Set(results.map((user) => user?.email)).size).toBe(count);
  });

  it.each([1, 10, 25, 50, 100])('keeps wallet writes scoped at concurrency %i', async (count) => {
    const users = await Promise.all(Array.from({ length: count }, (_, i) => User.create({ email: `w${i}@example.invalid`, passwordHash: 'hash' })));
    await Promise.all(users.map((user, i) => Wallet.create({ userId: user._id, balancePaise: i }))); 
    const wallets = await Wallet.find().lean();
    expect(wallets).toHaveLength(count);
    expect(wallets.every((wallet) => typeof wallet.balancePaise === 'number')).toBe(true);
  });

  it.each([1, 10, 25, 50, 100])('bounds rate-limit decisions for %i concurrent calls', async (count) => {
    const limiter = new RateLimitService();
    const results = await Promise.all(Array.from({ length: count }, () => Promise.resolve(limiter.check('login', 'same-client'))));
    expect(results.filter((result) => result.allowed)).toHaveLength(Math.min(count, 10));
    expect(results.every((result) => result.remaining >= 0)).toBe(true);
  });
});
