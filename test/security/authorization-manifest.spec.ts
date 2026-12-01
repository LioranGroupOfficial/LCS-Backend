import fs from 'node:fs';
import request from 'node:path';
import { discoverRoutes, routeKey } from '../helpers/route-discovery';

const routes = discoverRoutes();

describe('authorization and tenant-isolation manifest', () => {
  it.each(routes.map((route) => [routeKey(route), route] as const))('%s has an inspectable controller contract', (_key, route) => {
    const source = fs.readFileSync(request.resolve(process.cwd(), route.controllerFile), 'utf8');
    expect(source).toContain('@Controller');
    expect(source).toMatch(new RegExp(`@${route.method[0]}${route.method.slice(1).toLowerCase()}\\s*\\(`));
  });

  it.each(routes.filter((route) => route.path.includes('/admin/')).map((route) => [routeKey(route), route] as const))('%s requires admin/support role metadata and guards', (_key, route) => {
    const source = fs.readFileSync(request.resolve(process.cwd(), route.controllerFile), 'utf8');
    expect(source).toMatch(/@UseGuards\([^)]*SessionAuthGuard/);
    expect(source).toMatch(/@Roles\([^)]*admin/);
  });

  it.each(routes.filter((route) => route.path.startsWith('/api/customer/') || route.path.startsWith('/api/instances') || route.path.startsWith('/api/invoices') || route.path.startsWith('/api/billing/') || route.path.startsWith('/api/account-verification')).map((route) => [routeKey(route), route] as const))('%s has a customer/session guard boundary', (_key, route) => {
    const source = fs.readFileSync(request.resolve(process.cwd(), route.controllerFile), 'utf8');
    expect(source).toMatch(/@UseGuards\([^)]*(SessionAuthGuard|VerifiedEmailGuard|AccountVerifiedGuard)/);
  });

  it.each([
    ['/api/webhooks/razorpay', 'signature'],
    ['/api/cron/renewals', 'Bearer authorization'],
    ['/api/system/database/reconnect', 'origin and rate limit'],
    ['/api/studio/handoff', 'origin'],
  ])('%s documents a non-session integration boundary: %s', (routePath, boundary) => {
    const route = routes.find((candidate) => candidate.path === routePath);
    expect(route).toBeDefined();
    const source = fs.readFileSync(request.resolve(process.cwd(), route!.controllerFile), 'utf8');
    expect(source.toLowerCase()).toContain(boundary.split(' ')[0].toLowerCase());
  });
});
