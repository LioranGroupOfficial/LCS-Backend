import { SessionService } from '../../src/modules/auth/session.service';
import { pageResult, parsePageParams } from '../../src/common/http/pagination';

jest.mock('iron-session', () => ({ getIronSession: jest.fn() }));

describe('authentication isolation regression contracts', () => {
  it('starts account switching from an empty session payload', async () => {
    const destroy = jest.fn();
    const fakeSession = { userId: 'account-a', role: 'customer', destroy };
    const getIronSession = jest.requireMock('iron-session').getIronSession as jest.Mock;
    getIronSession.mockResolvedValueOnce(fakeSession);
    process.env.AUTH_SECRET = 'test-secret-test-secret-test-secret-test-secret';

    const response = { clearCookie: jest.fn() } as any;
    await new SessionService().createFreshSession({ headers: {} } as any, response);

    expect(destroy).toHaveBeenCalledTimes(1);
    expect(response.clearCookie).toHaveBeenCalledWith('liorandb_session', { path: '/' });
    expect(response.clearCookie).toHaveBeenCalledWith('liorandb_session', { domain: '.liorandb.com', path: '/api' });
  });

  it('keeps list pages bounded and reports a deterministic continuation', () => {
    const params = parsePageParams({ page: '2', limit: '10' });
    const result = pageResult(Array.from({ length: 11 }, (_, index) => index), params);
    expect(params.skip).toBe(10);
    expect(result.items).toHaveLength(10);
    expect(result.pagination).toMatchObject({ page: 2, limit: 10, hasMore: true, nextPage: 3, previousPage: 1 });
  });
});
