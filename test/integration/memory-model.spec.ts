import { clearMemoryStore, matchesFilter, applyUpdate } from '../../src/database/adapter';
import { User, Wallet, Notification, ManagedDatabase } from '../../src/database';

describe('disposable persistence adapter', () => {
  beforeEach(() => clearMemoryStore());

  it.each([
    ['customer-a@example.invalid', 'customer'],
    ['admin-a@example.invalid', 'admin'],
    ['support-a@example.invalid', 'support'],
  ])('creates and reads isolated user %s', async (email, role) => {
    const user = await User.create({ email, passwordHash: 'synthetic-hash', role, emailVerified: true });
    const found = await User.findById(user._id).lean();
    expect(found?.email).toBe(email);
    expect(found?.role).toBe(role);
    expect(found?.passwordHash).toBe('synthetic-hash');
  });

  it('keeps users isolated from notifications', async () => {
    const first = await User.create({ email: 'first@example.invalid', passwordHash: 'hash' });
    const second = await User.create({ email: 'second@example.invalid', passwordHash: 'hash' });
    await Notification.create({ userId: first._id, type: 'SYSTEM', title: 'Only first', body: 'Synthetic' });
    expect((await Notification.find({ userId: first._id }).lean()).length).toBe(1);
    expect((await Notification.find({ userId: second._id }).lean()).length).toBe(0);
  });

  it('supports ownership filters for managed databases', async () => {
    const first = await User.create({ email: 'owner-a@example.invalid', passwordHash: 'hash' });
    const second = await User.create({ email: 'owner-b@example.invalid', passwordHash: 'hash' });
    await ManagedDatabase.create({ customerId: first._id, userId: first._id, name: 'a', planId: 'free', status: 'ACTIVE' });
    await ManagedDatabase.create({ customerId: second._id, userId: second._id, name: 'b', planId: 'free', status: 'ACTIVE' });
    const owned = await ManagedDatabase.find({ $or: [{ customerId: first._id }, { userId: first._id }] }).lean();
    expect(owned).toHaveLength(1);
    expect(owned[0].name).toBe('a');
  });

  it('excludes sensitive fields with negative projections', async () => {
    const user = await User.create({ email: 'projection@example.invalid', passwordHash: 'must-hide', role: 'customer' });
    const safe = await User.findById(user._id).select('-passwordHash').lean();
    expect(safe).not.toHaveProperty('passwordHash');
    expect(safe).toHaveProperty('email');
  });

  it('supports positive projections for public response shaping', async () => {
    const user = await User.create({ email: 'positive@example.invalid', passwordHash: 'secret', role: 'customer' });
    const safe = await User.findById(user._id).select('email role').lean();
    expect(Object.keys(safe ?? {}).sort()).toEqual(['_id', 'email', 'role']);
  });

  it.each([
    [{ status: 'PENDING' }, { $set: { status: 'ACTIVE' } }, 'ACTIVE'],
    [{ balancePaise: 100 }, { $inc: { balancePaise: 25 } }, 125],
    [{ tags: ['a'] }, { $push: { tags: 'b' } }, ['a', 'b']],
    [{ tags: ['a', 'b'] }, { $pull: { tags: 'a' } }, ['b']],
  ])('applies safe update operators %j', (initial, update, expected) => {
    const doc = { ...initial } as Record<string, unknown>;
    applyUpdate(doc, update);
    const key = Object.keys(update.$set ?? update.$inc ?? update.$push ?? update.$pull)[0];
    expect(doc[key]).toEqual(expected);
  });

  it.each([
    [{ status: 'ACTIVE' }, { status: 'ACTIVE' }, true],
    [{ amount: 12 }, { amount: { $gte: 10 } }, true],
    [{ amount: 12 }, { amount: { $lt: 10 } }, false],
    [{ role: 'customer' }, { $or: [{ role: 'admin' }, { role: 'customer' }] }, true],
    [{ name: 'abc' }, { name: { $regex: '^a' } }, true],
  ])('matches filter %j', (doc, filter, expected) => {
    expect(matchesFilter(doc, filter)).toBe(expected);
  });

  it('updates and deletes only the selected wallet', async () => {
    const first = await User.create({ email: 'wallet-a@example.invalid', passwordHash: 'hash' });
    const second = await User.create({ email: 'wallet-b@example.invalid', passwordHash: 'hash' });
    await Wallet.create({ userId: first._id, balancePaise: 100 });
    await Wallet.create({ userId: second._id, balancePaise: 200 });
    await Wallet.updateOne({ userId: first._id }, { $inc: { balancePaise: 50 } });
    expect((await Wallet.findOne({ userId: first._id }).lean())?.balancePaise).toBe(150);
    expect((await Wallet.findOne({ userId: second._id }).lean())?.balancePaise).toBe(200);
    expect((await Wallet.deleteOne({ userId: first._id })).deletedCount).toBe(1);
  });
});
