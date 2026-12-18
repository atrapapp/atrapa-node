import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  APIConnectionError,
  APIError,
  APITimeoutError,
  AtrapaError,
  AuthenticationError,
  ConflictError,
  IdempotencyError,
  InvalidRequestError,
  NotFoundError,
  PermissionDeniedError,
  RateLimitError,
  ServiceUnavailableError,
} from '../src/index.js';
import { parseRetryAfter, scrubSecrets } from '../src/errors.js';
import { apiError, client, json, mockFetch, TEST_KEY } from './helpers.js';
import { createValidator } from '../scripts/openapi-ajv.mjs';
import { loadSpec } from '../scripts/public-spec.mjs';

const validator = createValidator(loadSpec());
const USR = 'usr_00000000000000000000000000001111';

const cases: [number, string, string, new (...a: any[]) => AtrapaError][] = [
  [400, 'invalid_request_error', 'validation_failed', InvalidRequestError],
  [400, 'invalid_request_error', 'invalid_cursor', InvalidRequestError],
  [401, 'authentication_error', 'invalid_api_key', AuthenticationError],
  [401, 'authentication_error', 'revoked_api_key', AuthenticationError],
  [403, 'permission_error', 'email_not_confirmed', PermissionDeniedError],
  [404, 'not_found_error', 'resource_missing', NotFoundError],
  [409, 'conflict_error', 'user_disabled', ConflictError],
  [409, 'conflict_error', 'sync_in_progress', ConflictError],
  [409, 'idempotency_error', 'request_in_progress', IdempotencyError],
  [422, 'idempotency_error', 'key_reuse_mismatch', IdempotencyError],
  [429, 'rate_limit_error', 'rate_limited', RateLimitError],
  [500, 'api_error', 'internal_error', APIError],
  [501, 'api_error', 'not_implemented', APIError],
  [503, 'service_unavailable', 'atrapa_disabled', ServiceUnavailableError],
];

describe('error mapping (uniform error body)', () => {
  it.each(cases)('%i %s/%s → %o', async (status, type, code, Cls) => {
    const res = apiError(status, type, code, { param: 'user_id' }, status === 429 ? { 'retry-after': '120' } : {});
    validator.validateRef('#/components/schemas/Error', await res.clone().json(), 'error body');
    const { fetch, calls } = mockFetch(res);
    const err = await client(fetch, { maxRetries: 0 }).users.get(USR).then(() => null, (e: unknown) => e);
    expect(calls).toHaveLength(1);
    expect(err).toBeInstanceOf(Cls);
    expect(err).toBeInstanceOf(AtrapaError);
    const e = err as AtrapaError;
    expect(e.status).toBe(status);
    expect(e.type).toBe(type);
    expect(e.code).toBe(code);
    expect(e.message).toBe(`${code} message`);
    expect(e.requestId).toBe('req_err000000001');
    expect(e.param).toBe('user_id');
    expect(e.name).toBe(Cls.name);
    expect(e.headers?.get('content-type')).toBe('application/json');
    if (e instanceof RateLimitError) expect(e.retryAfter).toBe(120);
  });

  it('falls back to the HTTP status when the body is not the uniform error (e.g. a proxy page)', async () => {
    const html = (status: number) => new Response('<html>Bad gateway</html>', { status, headers: { 'content-type': 'text/html', 'x-request-id': 'req_proxy0000001' } });
    for (const [status, Cls] of [[502, APIError], [404, NotFoundError], [418, AtrapaError], [401, AuthenticationError]] as const) {
      const { fetch } = mockFetch(html(status));
      const err = (await client(fetch, { maxRetries: 0 }).users.get(USR).catch((e: unknown) => e)) as AtrapaError;
      expect(err.constructor).toBe(Cls);
      expect(err.status).toBe(status);
      expect(err.code).toBeUndefined();
      expect(err.requestId).toBe('req_proxy0000001');
      expect(err.raw).toBe('<html>Bad gateway</html>');
      expect(err.message).toBe(`HTTP ${status} from the Atrapa API`);
    }
  });

  it('an unknown error.type with a known status maps by status', async () => {
    const { fetch } = mockFetch(json(409, { error: { type: 'future_error', code: 'x', message: 'm', request_id: 'req_abcdefgh' } }));
    const err = (await client(fetch, { maxRetries: 0 }).users.get(USR).catch((e: unknown) => e)) as AtrapaError;
    expect(err).toBeInstanceOf(ConflictError);
    expect(err.type).toBe('future_error');
  });

  it('empty 2xx bodies resolve to undefined; invalid JSON on 2xx throws', async () => {
    const { fetch } = mockFetch(new Response('', { status: 200 }));
    await expect(client(fetch).users.get(USR)).resolves.toBeUndefined();
    const bad = mockFetch(new Response('{not json', { status: 200, headers: { 'content-type': 'application/json', 'x-request-id': 'req_badjson0001' } }));
    const err = (await client(bad.fetch).users.get(USR).catch((e: unknown) => e)) as AtrapaError;
    expect(err).toBeInstanceOf(AtrapaError);
    expect(err.message).toMatch(/invalid JSON/);
    expect(err.requestId).toBe('req_badjson0001');
  });

  it('invalid JSON on an error response keeps the raw text', async () => {
    const { fetch } = mockFetch(new Response('{oops', { status: 400, headers: { 'content-type': 'application/json' } }));
    const err = (await client(fetch).users.get(USR).catch((e: unknown) => e)) as AtrapaError;
    expect(err).toBeInstanceOf(InvalidRequestError);
    expect(err.raw).toBe('{oops');
  });

  it('network failures are APIConnectionError, timeouts APITimeoutError (a subclass)', async () => {
    const { fetch } = mockFetch(new TypeError('fetch failed'));
    const err = (await client(fetch, { maxRetries: 0 }).users.get(USR).catch((e: unknown) => e)) as AtrapaError;
    expect(err).toBeInstanceOf(APIConnectionError);
    expect(err.message).toMatch(/TypeError: fetch failed/);
    // The original error is not kept (it may carry request details); only its class and message.
    expect((err as Error).cause).toBeUndefined();
    expect(new APITimeoutError('t')).toBeInstanceOf(APIConnectionError);
  });

  it('parseRetryAfter handles seconds, HTTP dates and garbage', () => {
    expect(parseRetryAfter('3')).toBe(3);
    expect(parseRetryAfter('1.5')).toBe(1.5);
    expect(parseRetryAfter(null)).toBeUndefined();
    expect(parseRetryAfter(' ')).toBeUndefined();
    expect(parseRetryAfter('soon')).toBeUndefined();
    const now = Date.parse('2026-12-15T10:00:00Z');
    expect(parseRetryAfter('Tue, 15 Dec 2026 10:00:05 GMT', now)).toBe(5);
    expect(parseRetryAfter('Tue, 15 Dec 2026 09:00:00 GMT', now)).toBe(0);
    expect(parseRetryAfter(undefined)).toBeUndefined();
    expect(parseRetryAfter('Tue, 15 Dec 2026 10:00:05 GMT')).toBe(0); // default now: long past
  });
});

describe('errors never carry the API key', () => {
  /** Every way an application might log an error. */
  function serialisations(err: unknown): string[] {
    const e = err as Error & { cause?: unknown };
    return [
      String(e),
      e.message,
      e.stack ?? '',
      JSON.stringify(e),
      inspect(e, { showHidden: true, depth: 10 }),
      inspect(e.cause, { showHidden: true, depth: 10 }),
      JSON.stringify(Object.getOwnPropertyNames(e).map((k) => [k, String((e as unknown as Record<string, unknown>)[k])])),
    ];
  }

  it('a transport error that mentions the key (message and cause) is scrubbed and the original dropped', async () => {
    const leaky = new TypeError(`connect failed for Authorization: Bearer ${TEST_KEY}`, {
      cause: Object.assign(new Error(`socket closed, key ${TEST_KEY}`), { code: 'ECONNRESET', headers: { authorization: `Bearer ${TEST_KEY}` } }),
    });
    const { fetch } = mockFetch(leaky);
    const err = (await client(fetch, { maxRetries: 0 }).users.get(USR).catch((e: unknown) => e)) as AtrapaError;
    expect(err).toBeInstanceOf(APIConnectionError);
    expect(err.message).toMatch(/TypeError: connect failed/);
    expect(err.message).toMatch(/ECONNRESET/);
    expect(err.cause).toBeUndefined();
    for (const text of serialisations(err)) expect(text).not.toContain(TEST_KEY);
    expect(err.message).toContain('[REDACTED]');
  });

  it('a key with another prefix is removed by value', async () => {
    const custom = 'sk_custom_value_without_atr_prefix_1234';
    const { fetch } = mockFetch(new Error(`boom ${custom}`));
    const err = (await client(fetch, { maxRetries: 0, apiKey: custom }).users.get(USR).catch((e: unknown) => e)) as AtrapaError;
    for (const text of serialisations(err)) expect(text).not.toContain(custom);
  });

  it('HTTP errors keep only response data (no request headers, no client)', async () => {
    const { fetch } = mockFetch(apiError(401, 'authentication_error', 'invalid_api_key'));
    const err = (await client(fetch, { maxRetries: 0 }).users.get(USR).catch((e: unknown) => e)) as AtrapaError;
    for (const text of serialisations(err)) expect(text).not.toContain(TEST_KEY);
    expect(Object.keys(err).sort()).toEqual(['code', 'headers', 'name', 'param', 'raw', 'requestId', 'status', 'type'].sort());
  });

  it('timeouts and validation errors carry no key either', async () => {
    const { fetch } = mockFetch(() => new Promise<Response>(() => undefined));
    const c = client(fetch, { maxRetries: 0, timeoutMs: 5 });
    const timeout = await c.users.get(USR).catch((e: unknown) => e);
    expect(timeout).toBeInstanceOf(APITimeoutError);
    for (const text of serialisations(timeout)) expect(text).not.toContain(TEST_KEY);
    const invalid = await c.users.get('..').catch((e: unknown) => e);
    for (const text of serialisations(invalid)) expect(text).not.toContain(TEST_KEY);
  });

  // A failure while reading the body goes through the same scrubbing as a fetch failure.
  it('a body stream that fails with the key in its message (and cause) is scrubbed and dropped', async () => {
    const broken = (): Response =>
      new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            controller.error(
              new TypeError(`terminated: Authorization: Bearer ${TEST_KEY}`, {
                cause: Object.assign(new Error(`gzip failed near ${TEST_KEY}`), { headers: { authorization: `Bearer ${TEST_KEY}` } }),
              }),
            );
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    const { fetch } = mockFetch(broken);
    const err = (await client(fetch, { maxRetries: 0 }).users.get(USR).catch((e: unknown) => e)) as AtrapaError;
    expect(err).toBeInstanceOf(APIConnectionError);
    expect(err.message).toMatch(/TypeError: terminated/);
    expect(err.cause).toBeUndefined();
    expect(err.headers).toBeUndefined();
    expect(err.raw).toBeUndefined();
    for (const text of serialisations(err)) expect(text).not.toContain(TEST_KEY);
    for (const value of Object.values(err)) expect(String(value)).not.toContain(TEST_KEY);
  });

  it('no error ever holds the Authorization request header, whatever the failure', async () => {
    const leaks = (err: unknown): boolean =>
      serialisations(err).some((t) => t.includes(TEST_KEY)) ||
      Object.values(err as object).some((v) => v instanceof Headers && v.has('authorization'));
    const replies = [
      apiError(500, 'api_error', 'internal_error'),
      new Response('{oops', { status: 200, headers: { 'content-type': 'application/json' } }),
      new Response(null, { status: 302, headers: { location: 'https://evil.example/' } }),
      new TypeError('fetch failed'),
    ];
    for (const reply of replies) {
      const { fetch } = mockFetch(reply);
      const err = await client(fetch, { maxRetries: 0 }).users.get(USR).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(AtrapaError);
      expect(leaks(err)).toBe(false);
    }
  });

  it('scrubSecrets removes Atrapa keys and bearer tokens', () => {
    expect(scrubSecrets('x atr_live_abc123 y atr_test_Z9 z Bearer tok.en')).toBe('x [REDACTED] y [REDACTED] z Bearer [REDACTED]');
    expect(scrubSecrets('k=secret!', 'secret!')).toBe('k=[REDACTED]');
  });
});
