import { LioranDBAdminClient } from '../../src/integrations/liorandb-admin/client';
import { normalizeControlPlaneUrl } from '../../src/integrations/liorandb-admin/url';

describe('management transport boundary', () => {
  it('maps a dynamic cxNN gRPC hostname to its management subdomain', () => {
    expect(normalizeControlPlaneUrl('https://cx17.grpc.liorandb.com')).toBe(
      'https://cx17.manage.db.liorandb.com',
    );
  });

  it('rejects LWP as a management transport', () => {
    expect(() => normalizeControlPlaneUrl('lwp://cx17.liorandb.com')).toThrow(
      'Only',
    );
  });

  it('verifies customer authentication, visibility, and collection permissions over REST', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const originalFetch = global.fetch;
    global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });
      const body = url.endsWith('/auth/login')
        ? {
            request_id: '1',
            data: { access_token: 'customer-session-token' },
            error: null,
          }
        : url.endsWith('/auth/me')
          ? { request_id: '2', data: { username: 'customer' }, error: null }
          : url.endsWith('/databases')
            ? { request_id: '3', data: ['customer_db'], error: null }
            : { request_id: '4', data: [], error: null };
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;

    try {
      const result = await new LioranDBAdminClient({
        endpoint: 'https://cx17.manage.db.liorandb.com',
        controlPlaneToken: 'admin-token',
      }).verifyCustomerReadiness({
        database: 'customer_db',
        username: 'customer',
        password: 'password',
      });
      expect(result.ready).toBe(true);
      expect(calls.map((call) => new URL(call.url).pathname)).toEqual([
        '/v1/auth/login',
        '/v1/auth/me',
        '/v1/databases',
        '/v1/databases/customer_db/collections',
      ]);
      expect(
        calls.every((call) =>
          new URL(call.url).hostname.endsWith('.manage.db.liorandb.com'),
        ),
      ).toBe(true);
      expect(calls[1].init?.headers).toMatchObject({
        Authorization: 'Bearer customer-session-token',
      });
      expect(calls[0].init?.headers).not.toMatchObject({
        Authorization: 'Bearer admin-token',
      });
    } finally {
      global.fetch = originalFetch;
    }
  });
});
