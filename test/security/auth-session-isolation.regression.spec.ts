import { SessionService } from '../../src/modules/auth/session.service';
import { pageResult, parsePageParams } from '../../src/common/http/pagination';

describe('authentication isolation regression contracts', () => {
  it('clears both new host-only cookies and the legacy cookie during account switching', () => {
    const response = { clearCookie: jest.fn() } as any;
    new SessionService().clearSessionCookieVariants(response);
    expect(response.clearCookie).toHaveBeenCalledWith('liorandb_access', { path: '/' });
    expect(response.clearCookie).toHaveBeenCalledWith('liorandb_refresh', { path: '/api/auth' });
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
