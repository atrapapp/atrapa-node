import { describe, expect, it } from 'vitest';
import { createValidator } from '../scripts/openapi-ajv.mjs';
import { loadSpec } from '../scripts/public-spec.mjs';
import { VERSION } from '../src/index.js';
import { client, mockFetch, requestVectors, resolveMethod, SERVER_URL, TEST_KEY } from './helpers.js';

interface Vector {
  operation_id: string;
  method: string;
  path: string;
  sdk: { js: string; python: string };
  call: { path_params: Record<string, string>; query: Record<string, unknown> | null; body: unknown; idempotency_key: string | null };
  expected_request: { method: string; path: string; query: Record<string, string>; body: unknown; headers: Record<string, string> };
  response: { status: number; headers: Record<string, string>; body: unknown; schema: string | Record<string, unknown> };
  expected_result: unknown;
}

const spec = loadSpec();
const validator = createValidator(spec);
const vectors = requestVectors.operations as Vector[];

/** Positional SDK arguments for a vector: path params, then the body or query object, then options. */
export function sdkArgs(v: Vector): unknown[] {
  const args: unknown[] = Object.values(v.call.path_params);
  if (v.call.body !== null) args.push(v.call.body);
  else if (v.call.query !== null) args.push(v.call.query);
  args.push(v.call.idempotency_key ? { idempotencyKey: v.call.idempotency_key } : {});
  return args;
}

function templateParams(template: string, actualPath: string): Record<string, string> | null {
  const names: string[] = [];
  const re = new RegExp(`^${template.replace(/\{([a-z_]+)\}/g, (_m, n: string) => (names.push(n), '([^/]+)'))}$`);
  const m = re.exec(actualPath);
  if (!m) return null;
  return Object.fromEntries(names.map((n, i) => [n, decodeURIComponent(m[i + 1]!)]));
}

describe.each(vectors.map((v) => [v.sdk.js, v] as const))('%s', (_name, v) => {
  it(`builds the documented ${v.method} ${v.path} request and returns the documented result`, async () => {
    const { fetch, calls } = mockFetch(
      new Response(v.response.body === null ? null : JSON.stringify(v.response.body), {
        status: v.response.status,
        headers: v.response.headers,
      }),
    );
    const c = client(fetch);
    const result = await resolveMethod(c, v.sdk.js)(...sdkArgs(v));

    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    const url = new URL(call.url);
    expect(`${url.origin}${url.pathname}`).toBe(`${SERVER_URL}${v.expected_request.path}`);
    expect(Object.fromEntries(url.searchParams)).toEqual(v.expected_request.query);
    expect(call.method).toBe(v.expected_request.method);
    expect(call.headers.authorization).toBe(`Bearer ${TEST_KEY}`);
    expect(call.headers.accept).toBe('application/json');
    expect(call.headers['user-agent']).toBe(`atrapa-node/${VERSION}`);
    for (const [k, val] of Object.entries(v.expected_request.headers)) expect(call.headers[k.toLowerCase()]).toBe(val);
    if (v.method !== 'POST') expect(call.headers['idempotency-key']).toBeUndefined();
    if (v.expected_request.body === null) {
      expect(call.body).toBeUndefined();
      expect(call.headers['content-type']).toBeUndefined();
    } else {
      expect(JSON.parse(call.body!)).toEqual(v.expected_request.body);
      expect(call.headers['content-type']).toBe('application/json');
    }
    // Redirects are never followed (the API key must not reach another host).
    expect(call.redirect).toBe('manual');

    // What actually went on the wire is valid for openapi.json.
    const path = `/v1${url.pathname.slice(new URL(SERVER_URL).pathname.length + '/v1'.length)}`;
    const pathParams = templateParams(v.path, path);
    expect(pathParams).not.toBeNull();
    validator.validateRequest({
      operationId: v.operation_id,
      method: call.method,
      path: v.path,
      op: spec.paths[v.path][call.method.toLowerCase()],
      pathParams,
      query: Object.fromEntries(url.searchParams),
      body: call.body === undefined ? null : JSON.parse(call.body),
      idempotencyKey: call.headers['idempotency-key'] ?? null,
    });

    // The documented response is valid and is what the SDK returns.
    if (typeof v.response.schema === 'string') validator.validateRef(v.response.schema, v.response.body, `${v.operation_id} response`);
    else validator.validateSchema(v.response.schema, v.response.body, `${v.operation_id} response`);
    expect(result).toEqual(v.expected_result);
  });
});

describe('request validation catches drift', () => {
  it('rejects an unknown query parameter, a bad id and an invalid body', () => {
    const op = spec.paths['/v1/users'].get;
    expect(() => validator.validateRequest({ operationId: 'listUsers', method: 'GET', path: '/v1/users', op, query: { nope: '1' } })).toThrow(/unknown query parameter nope/);
    expect(() => validator.validateRequest({ operationId: 'listUsers', method: 'GET', path: '/v1/users', op, query: { limit: '101' } })).toThrow(/limit/);
    const getUser = spec.paths['/v1/users/{user_id}'].get;
    expect(() => validator.validateRequest({ operationId: 'getUser', method: 'GET', path: '/v1/users/{user_id}', op: getUser, pathParams: { user_id: 'usr_nothex' } })).toThrow(/user_id/);
    const create = spec.paths['/v1/connect/sessions'].post;
    expect(() => validator.validateRequest({ operationId: 'createConnectSession', method: 'POST', path: '/v1/connect/sessions', op: create, body: { external_user_id: 'x' } })).toThrow(/return_url/);
    expect(() => validator.validateRef('#/components/schemas/User', { id: 'usr_1' })).toThrow(/does not match/);
  });
});
