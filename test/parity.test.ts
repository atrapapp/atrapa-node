import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { GENERATED_PATH } from '../scripts/gen-types.mjs';
import { hasSourceSpec, loadSpec, publicOperations, publicSpec, SOURCE_SPEC_PATH } from '../scripts/public-spec.mjs';
import { SDK_METHODS } from '../scripts/gen-request-vectors.mjs';
import { Atrapa, OPERATIONS } from '../src/index.js';
import { requestVectors, resolveMethod, TEST_KEY } from './helpers.js';

const specOps: { operationId: string; method: string; path: string }[] = publicOperations();

/** Every public method reachable from the client: `resource.method` and `resource.sub.method`. */
function clientMethods(client: Atrapa): string[] {
  const out: string[] = [];
  const walk = (obj: object, prefix: string, depth: number): void => {
    const proto = Object.getPrototypeOf(obj) as object;
    for (const name of Object.getOwnPropertyNames(proto)) {
      if (name === 'constructor') continue;
      const desc = Object.getOwnPropertyDescriptor(proto, name)!;
      if (typeof desc.value === 'function') out.push(`${prefix}${name}`);
    }
    if (depth > 0) {
      for (const [name, value] of Object.entries(obj)) {
        if (value && typeof value === 'object') walk(value as object, `${prefix}${name}.`, depth - 1);
      }
    }
  };
  for (const [name, value] of Object.entries(client)) {
    if (value && typeof value === 'object') walk(value as object, `${name}.`, 1);
  }
  return out.sort();
}

describe('SDK ↔ openapi.json parity', () => {
  it('openapi.json has public /v1 operations and nothing else', () => {
    expect(specOps.length).toBeGreaterThan(0);
    for (const op of specOps) expect(op.path.startsWith('/v1/')).toBe(true);
  });

  it('OPERATIONS lists exactly the public operations of openapi.json (same method and path)', () => {
    const fromSpec = Object.fromEntries(specOps.map((o) => [o.operationId, `${o.method} ${o.path}`]));
    const fromSdk = Object.fromEntries(Object.entries(OPERATIONS).map(([id, o]) => [id, `${o.method} ${o.path}`]));
    expect(fromSdk).toEqual(fromSpec);
  });

  it('every operation has exactly one client method and the client has no other method', () => {
    const client = new Atrapa({ apiKey: TEST_KEY, fetch: async () => new Response('{}') });
    const methods = clientMethods(client);
    const expected = Object.values(OPERATIONS).map((o) => o.sdk).sort();
    expect(new Set(expected).size).toBe(expected.length);
    expect(methods).toEqual(expected);
  });

  it('OPERATIONS, the vector generator and requests.json agree on method names (JS and Python)', () => {
    for (const [id, op] of Object.entries(OPERATIONS)) expect(SDK_METHODS[id]).toBe(op.sdk);
    const vectorOps = requestVectors.operations as { operation_id: string; method: string; path: string; sdk: { js: string; python: string } }[];
    expect(vectorOps.map((v) => v.operation_id).sort()).toEqual(specOps.map((o) => o.operationId).sort());
    for (const v of vectorOps) {
      const op = OPERATIONS[v.operation_id as keyof typeof OPERATIONS];
      expect(v.sdk.js).toBe(op.sdk);
      expect(v.method).toBe(op.method);
      expect(v.path).toBe(op.path);
      expect(v.sdk.python).toBe(op.sdk.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`));
    }
  });
});

describe('only /v1 routes are part of the SDK', () => {
  it('openapi.json has /v1 paths only and no operation tagged for other clients', () => {
    const spec = loadSpec();
    expect(Object.keys(spec.paths).filter((p) => !p.startsWith('/v1/'))).toEqual([]);
    const tagged = Object.values(spec.paths as Record<string, Record<string, { tags?: string[] }>>)
      .flatMap((item) => Object.values(item))
      .filter((op) => (op.tags ?? []).includes('dashboard'));
    expect(tagged).toEqual([]);
  });

  // The full API description (not part of this repository) has routes outside /v1; none of them may leak in.
  it.skipIf(!hasSourceSpec())('the full description has routes outside /v1, but no generated type, operation or vector exposes them', () => {
    const spec = loadSpec(SOURCE_SPEC_PATH);
    const appPaths = Object.keys(spec.paths).filter((p) => p.startsWith('/app/'));
    expect(appPaths.length).toBeGreaterThan(0);
    expect(Object.keys(publicSpec(spec).paths).filter((p) => !p.startsWith('/v1/'))).toEqual([]);
    expect(specOps.every((o) => o.path.startsWith('/v1/'))).toBe(true);
    expect(Object.values(OPERATIONS).filter((o) => !o.path.startsWith('/v1/'))).toEqual([]);
    const generated = readFileSync(GENERATED_PATH, 'utf8');
    expect(generated).not.toMatch(/^\s+"\/app\//m);
    const dashboardOnly = Object.values(spec.paths as Record<string, Record<string, { operationId?: string }>>)
      .flatMap((item) => Object.values(item))
      .map((op) => op.operationId)
      .filter((id): id is string => typeof id === 'string' && !specOps.some((o) => o.operationId === id));
    expect(dashboardOnly.length).toBeGreaterThan(0);
    for (const id of dashboardOnly) expect(generated).not.toContain(`    ${id}: {`);
    for (const v of requestVectors.operations as { path: string }[]) expect(v.path.startsWith('/v1/')).toBe(true);
  });

  it('no client method can send a request outside the base URL /v1 tree', async () => {
    const calls: string[] = [];
    const c = new Atrapa({
      apiKey: TEST_KEY,
      baseUrl: 'https://vualapp.test/atrapapp/api/v1',
      fetch: async (url: string) => {
        calls.push(url);
        return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
      },
    });
    for (const v of requestVectors.operations as { sdk: { js: string }; call: { path_params: Record<string, string>; body: unknown; query: unknown } }[]) {
      const args: unknown[] = Object.values(v.call.path_params);
      if (v.call.body !== null) args.push(v.call.body);
      else if (v.call.query !== null) args.push(v.call.query);
      await Promise.resolve(resolveMethod(c, v.sdk.js)(...args)).catch(() => undefined);
    }
    expect(calls.length).toBe((requestVectors.operations as unknown[]).length);
    for (const url of calls) expect(url.startsWith('https://vualapp.test/atrapapp/api/v1/')).toBe(true);
    for (const url of calls) expect(url).not.toContain('/app/');
  });
});
