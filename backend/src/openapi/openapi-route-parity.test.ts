import { existsSync, readdirSync, readFileSync, statSync } from 'fs';
import { relative, resolve, sep } from 'path';
import { load } from 'js-yaml';
import { describe, expect, it } from 'vitest';

const API_PREFIX = '/api/v1';
// Controllers mounted outside the global prefix (excluded in main.ts).
const UNPREFIXED_CONTROLLER_PREFIXES = ['api/integration/1c-agents/v1', 'api/integration/bazis-agents/v1', 'api/integration/print-agents/v1', 'api/integration/db-reader/v1'];
const ROUTE_DECORATOR_PATTERN = /^\s*@(Get|Post|Put|Patch|Delete)\(\s*(?:(['"`])([^'"`]*)\2)?\s*\)/gm;

describe('OpenAPI static contract route parity', () => {
  it('documents every implemented backend-owned /api/v1 route', () => {
    const contract = readOpenApiContract();
    const implementedRoutes = collectImplementedRoutes().sort();
    const documentedRoutes = collectDocumentedRoutes(contract).sort();

    expect(
      implementedRoutes.length,
      'Expected to discover backend-owned controller routes from source files',
    ).toBeGreaterThan(0);

    expect(
      documentedRoutes.filter((route) => !implementedRoutes.includes(route)),
      formatRouteDiff('Contract routes with no implemented controller route', implementedRoutes, documentedRoutes),
    ).toEqual([]);
    expect(
      implementedRoutes.filter((route) => !documentedRoutes.includes(route)),
      formatRouteDiff('Implemented controller routes missing from static OpenAPI contract', implementedRoutes, documentedRoutes),
    ).toEqual([]);
  });
});

function backendRoot(): string {
  const candidates = [resolve(process.cwd(), 'backend'), process.cwd()];
  const root = candidates.find((candidate) => existsSync(resolve(candidate, 'src/modules')));

  expect(root, 'Expected to find backend root from repo root or backend cwd').toBeDefined();

  return root as string;
}

function collectImplementedRoutes(): string[] {
  return backendControllerFiles().flatMap((file) => routesFromController(file));
}

function backendControllerFiles(): string[] {
  return walk(resolve(backendRoot(), 'src/modules'))
    .filter((file) => file.endsWith('controller.ts'))
    .filter((file) => !normalizePath(relative(backendRoot(), file)).startsWith('src/modules/health/'))
    .sort();
}

function routesFromController(file: string): string[] {
  const source = readFileSync(file, 'utf8');
  const routes: string[] = [];

  for (const match of source.matchAll(ROUTE_DECORATOR_PATTERN)) {
    const method = match[1].toUpperCase();
    const routePath = match[3] ?? '';
    const controllerPrefix = parseControllerPrefix(source, file, match.index ?? 0);
    routes.push(`${method} ${toOpenApiPath(controllerPrefix, routePath)}`);
  }

  return routes;
}

function parseControllerPrefix(source: string, file: string, routeIndex: number): string {
  const controllerPattern = /@Controller\(\s*(?:(['"`])([^'"`]*)\1)?\s*\)/gm;
  let controllerPrefix: string | undefined;

  for (const match of source.matchAll(controllerPattern)) {
    if ((match.index ?? 0) > routeIndex) {
      break;
    }
    controllerPrefix = match[2] ?? '';
  }

  expect(
    controllerPrefix,
    `${normalizePath(relative(backendRoot(), file))} should declare a static @Controller(...) prefix before every route`,
  ).toBeDefined();

  return controllerPrefix ?? '';
}

function toOpenApiPath(controllerPrefix: string, routePath: string): string {
  const prefix = UNPREFIXED_CONTROLLER_PREFIXES.includes(controllerPrefix) ? '/' : API_PREFIX;
  const joinedPath = [prefix, controllerPrefix, routePath]
    .filter((part) => part.length > 0)
    .join('/')
    .replace(/\/+/g, '/')
    .replace(/\/:([^/.]+)(?=\.|\/|$)/g, '/{$1}');

  return canonicalizePathParameters(joinedPath === '' ? '/' : joinedPath);
}

function readOpenApiContract(): string {
  const candidates = [
    resolve(process.cwd(), 'backend/contracts/04-api-contract.openapi.yaml'),
    resolve(process.cwd(), 'contracts/04-api-contract.openapi.yaml'),
  ];
  const contractPath = candidates.find((candidate) => existsSync(candidate));

  expect(contractPath).toBeDefined();

  return readFileSync(contractPath as string, 'utf8');
}

function walk(directory: string): string[] {
  return readdirSync(directory).flatMap((entry) => {
    const fullPath = resolve(directory, entry);
    const stat = statSync(fullPath);

    return stat.isDirectory() ? walk(fullPath) : [fullPath];
  });
}

function collectDocumentedRoutes(contract: string): string[] {
  // Strict parsing rejects duplicate path keys; indentation/text scans hid them.
  const document = load(contract) as { paths: Record<string, Record<string, unknown>> };
  return Object.entries(document.paths)
    .filter(([path]) => path.startsWith('/api/v1/') || UNPREFIXED_CONTROLLER_PREFIXES.some((prefix) => path.startsWith(`/${prefix}/`)))
    .flatMap(([path, item]) => Object.keys(item)
      .filter((method) => /^(get|post|put|patch|delete)$/.test(method))
      .map((method) => `${method.toUpperCase()} ${canonicalizePathParameters(path)}`));
}

function canonicalizePathParameters(path: string): string {
  return path.replace(/\{[^/}]+\}/g, '{param}');
}

function formatRouteDiff(title: string, implementedRoutes: string[], documentedRoutes: string[]): string {
  const implementedOnly = implementedRoutes.filter((route) => !documentedRoutes.includes(route));
  const documentedOnly = documentedRoutes.filter((route) => !implementedRoutes.includes(route));

  return [
    title,
    '',
    `Implemented controller routes (${implementedRoutes.length}):`,
    formatRouteList(implementedRoutes),
    '',
    `Missing from contract (${implementedOnly.length}):`,
    formatRouteList(implementedOnly),
    '',
    `Documented only (${documentedOnly.length}):`,
    formatRouteList(documentedOnly),
  ].join('\n');
}

function formatRouteList(routes: string[]): string {
  return routes.length > 0 ? routes.map((route) => `  - ${route}`).join('\n') : '  - none';
}

function normalizePath(path: string): string {
  return path.split(sep).join('/');
}
