import fs from 'node:fs';
import path from 'node:path';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'OPTIONS' | 'HEAD';

export interface DiscoveredRoute {
  controllerFile: string;
  controllerPrefix: string;
  method: HttpMethod;
  route: string;
  path: string;
}

const ROUTE_DECORATOR = /@(Get|Post|Put|Patch|Delete|Options|Head)\s*(?:\(\s*(?:'([^']*)'|"([^"]*)")?\s*\))?/g;
const CONTROLLER_BLOCK = /@Controller\s*(?:\(\s*(?:'([^']*)'|"([^"]*)")?\s*\))?([\s\S]*?)(?=@Controller|$)/g;

function normalize(value: string): string {
  const clean = value.replace(/^\/+|\/+$/g, '');
  return clean ? `/${clean}` : '/';
}

export function discoverRoutes(root = path.resolve(process.cwd(), 'src')): DiscoveredRoute[] {
  const files: string[] = [];
  const visit = (directory: string) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(absolute);
      else if (entry.isFile() && entry.name.endsWith('.controller.ts')) files.push(absolute);
    }
  };
  visit(root);

  const routes: DiscoveredRoute[] = [];
  for (const file of files.sort()) {
    const source = fs.readFileSync(file, 'utf8');
    CONTROLLER_BLOCK.lastIndex = 0;
    for (const controllerMatch of source.matchAll(CONTROLLER_BLOCK)) {
      const controllerPrefix = controllerMatch[1] ?? controllerMatch[2] ?? '';
      const controllerSource = controllerMatch[3] ?? '';
      ROUTE_DECORATOR.lastIndex = 0;
      for (const match of controllerSource.matchAll(ROUTE_DECORATOR)) {
        const route = match[2] ?? match[3] ?? '';
        const method = match[1].toUpperCase() as HttpMethod;
        const controllerPath = normalize(controllerPrefix);
        const routePath = normalize(route);
        const fullPath = controllerPath === '/' ? routePath : routePath === '/' ? controllerPath : `${controllerPath}${routePath}`;
        routes.push({
          controllerFile: path.relative(process.cwd(), file).replaceAll('\\', '/'),
          controllerPrefix,
          method,
          route,
          path: fullPath,
        });
      }
    }
  }
  return routes;
}

export function routeKey(route: Pick<DiscoveredRoute, 'method' | 'path'>): string {
  return `${route.method} ${route.path}`;
}

export function samplePath(pathname: string): string {
  return pathname.replace(/:([A-Za-z0-9_]+)/g, (_match, name: string) => name.toLowerCase().includes('username') ? 'synthetic_user' : '0123456789abcdef01234567');
}
