// Shared client behaviour (test-vectors/client.json): the Python SDK runs the same vectors.
import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import { Atrapa, AtrapaError, ValidationError, VERSION } from '../src/index.js';
import {
  DEFAULT_BASE_URL,
  DEFAULT_MAX_RETRIES,
  DEFAULT_MAX_RETRY_TIME_MS,
  DEFAULT_TIMEOUT_MS,
  IDEMPOTENT_METHODS,
  INITIAL_RETRY_DELAY_MS,
  MAX_ID_LENGTH,
  MAX_JITTER_FRACTION,
  MAX_RETRY_DELAY_MS,
  MIN_IN_PROGRESS_WAIT_MS,
  POST_RETRY_STATUSES,
  READ_RETRY_4XX,
  formatWaitedSeconds,
  inProgressError,
} from '../src/core.js';
import { errorFromResponse, parseRetryAfter } from '../src/errors.js';
import { DEFAULT_TOLERANCE_SECONDS } from '../src/webhooks.js';
import { apiError, client, clientVectors, json, mockFetch, requestVectors, TEST_KEY, type RecordedCall, type Reply } from './helpers.js';

const POST_VECTOR = requestVectors.operations.find((v: any) => v.operation_id === 'createConnectSession');
const CONN = 'con_00000000000000000000000000002222';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** Run the vector's call kind against a client. */
function run(c: Atrapa, call: string, options: Record<string, unknown> = {}): Promise<unknown> {
  if (call === 'get') return c.platforms.list(options);
  if (call === 'post') return c.connectSessions.create(POST_VECTOR.call.body, options);
  if (call === 'delete') return c.connections.delete(CONN, {}, options);
  throw new Error(`unknown call ${call}`);
}

function okReply(call: string): Response {
  if (call === 'post') return json(201, POST_VECTOR.response.body);
  return json(200, { object: 'list', data: [], has_more: false, next_cursor: null });
}

/** No response at all: settles only when the SDK aborts the request (timeout before the headers). */
function headersNeverCome(call: RecordedCall): Promise<Response> {
  return new Promise((_resolve, reject) => {
    call.signal?.addEventListener('abort', () => {
      reject(new DOMException('aborted', 'AbortError'));
    });
  });
}

/** Headers and the first bytes arrive, then the body stalls for ever (and ignores the abort signal). */
function bodyStalls(): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"object":"list","data":['));
    },
  });
  return new Response(stream, { status: 200, headers: { 'content-type': 'application/json' } });
}

describe('path ids', () => {
  const cases = clientVectors.path_ids as { id: string; valid: boolean; encoded?: string; why?: string }[];
  it.each(cases.filter((c) => c.valid).map((c) => [c.id.slice(0, 40), c] as const))('accepts %j', async (_n, v) => {
    const { fetch, calls } = mockFetch(json(200, {}));
    await client(fetch).users.get(v.id);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`https://vualapp.test/atrapapp/api/v1/users/${v.encoded!}`);
  });
  it.each(cases.filter((c) => !c.valid).map((c) => [c.why!, c] as const))('refuses %s before any request', async (_n, v) => {
    const { fetch, calls } = mockFetch(json(200, {}));
    const c = client(fetch);
    for (const attempt of [
      () => c.users.get(v.id),
      () => c.connections.delete(v.id, { purge: true }),
      () => c.invoices.file(v.id),
      () => c.events.resend(v.id),
      () => c.users.destinations.delete('usr_00000000000000000000000000001111', v.id),
    ]) {
      const err = (await attempt().catch((e: unknown) => e)) as ValidationError;
      expect(err).toBeInstanceOf(ValidationError);
      expect(err.code).toBe('invalid_id');
    }
    expect(() => c.users.destinations.list(v.id)).toThrow(ValidationError);
    expect(calls).toHaveLength(0);
  });
  it('refuses non-string ids', async () => {
    const { fetch, calls } = mockFetch(json(200, {}));
    const err = (await client(fetch)
      .users.get(42 as unknown as string)
      .catch((e: unknown) => e)) as ValidationError;
    expect(err).toBeInstanceOf(ValidationError);
    expect(calls).toHaveLength(0);
  });
});

describe('base URLs', () => {
  const cases = clientVectors.base_urls as { input: string; valid: boolean; normalized?: string; why?: string }[];
  it.each(cases.map((c) => [c.input, c] as const))('%j', (_n, v) => {
    const make = () => new Atrapa({ apiKey: TEST_KEY, baseUrl: v.input, fetch: async () => json(200, {}) });
    if (v.valid) {
      expect(make().baseUrl).toBe(v.normalized);
    } else {
      let err: unknown;
      try {
        make();
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(ValidationError);
      expect((err as ValidationError).code).toBe('invalid_base_url');
      expect((err as ValidationError).param).toBe('baseUrl');
    }
  });
  it('refuses a non-string base URL', () => {
    expect(() => new Atrapa({ apiKey: TEST_KEY, baseUrl: 42 as unknown as string, fetch: async () => json(200, {}) })).toThrow(ValidationError);
  });
});

describe('header precedence', () => {
  interface HeaderCase {
    name: string;
    call: string;
    default_headers?: Record<string, string>;
    request_headers?: Record<string, string>;
    idempotency_key?: string;
    auto_idempotency_key?: boolean;
    expect: Record<string, string>;
    absent: string[];
  }
  const sdkValue: Record<string, string> = {
    authorization: `Bearer ${TEST_KEY}`,
    'user-agent': `atrapa-node/${VERSION}`,
    accept: 'application/json',
  };
  it.each((clientVectors.headers as HeaderCase[]).map((c) => [c.name, c] as const))('%s', async (_n, v) => {
    const { fetch, calls } = mockFetch(okReply(v.call));
    const opts: Record<string, unknown> = {};
    if (v.default_headers) opts.defaultHeaders = v.default_headers;
    if (v.auto_idempotency_key !== undefined) opts.autoIdempotencyKey = v.auto_idempotency_key;
    const c = client(fetch, opts);
    const reqOpts: Record<string, unknown> = {};
    if (v.request_headers) reqOpts.headers = v.request_headers;
    if (v.idempotency_key) reqOpts.idempotencyKey = v.idempotency_key;
    await run(c, v.call, reqOpts);
    const sent = calls[0]!.headers;
    for (const [name, value] of Object.entries(v.expect)) {
      if (value === '<sdk>') expect(sent[name]).toBe(sdkValue[name]);
      else if (value === '<auto>') {
        expect(sent[name]).toMatch(UUID);
        expect(Object.values(v.default_headers ?? {})).not.toContain(sent[name]);
      } else expect(sent[name]).toBe(value);
    }
    for (const name of v.absent) expect(sent[name]).toBeUndefined();
  });
});

describe('API keys', () => {
  const cases = clientVectors.api_keys as { key: string; valid: boolean; why?: string }[];
  /** Every text an error exposes: String(), inspect, message, stack, own properties, and the same for its causes. */
  function exposed(err: unknown): string {
    const parts: string[] = [];
    let e: unknown = err;
    for (let depth = 0; e !== undefined && e !== null && depth < 5; depth += 1) {
      parts.push(inspect(e, { depth: 5, showHidden: true }));
      if (e instanceof Error) parts.push(e.toString(), e.message, e.stack ?? '', JSON.stringify(Object.entries(e)));
      e = e instanceof Error ? (e as { cause?: unknown }).cause : undefined;
    }
    return parts.join('\n');
  }
  it.each(cases.map((c) => [c.why ?? c.key, c] as const))('%s', async (_n, c) => {
    const { fetch, calls } = mockFetch(json(200, { object: 'list', data: [], has_more: false, next_cursor: null }));
    let err: unknown;
    let built: Atrapa | undefined;
    try {
      built = new Atrapa({ apiKey: c.key, fetch });
    } catch (e) {
      err = e;
    }
    if (c.valid) {
      expect(err).toBeUndefined();
      await built!.platforms.list();
      expect(calls[0]!.headers.authorization).toBe('Bearer ' + c.key);
      return;
    }
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as ValidationError).code).toBe('invalid_api_key');
    expect((err as ValidationError).param).toBe('apiKey');
    expect((err as ValidationError).cause).toBeUndefined();
    const text = exposed(err);
    expect(text.includes(c.key)).toBe(false);
    expect(text).not.toContain('SECRET');
    expect(text).not.toContain('PART123');
    expect(calls).toHaveLength(0);
  });
  it('refuses an invalid key from ATRAPA_API_KEY the same way', () => {
    const saved = process.env.ATRAPA_API_KEY;
    process.env.ATRAPA_API_KEY = 'atr_live_SECRETPART123\n';
    try {
      expect(() => new Atrapa({ fetch: async () => json(200, {}) })).toThrow(ValidationError);
    } finally {
      if (saved === undefined) delete process.env.ATRAPA_API_KEY;
      else process.env.ATRAPA_API_KEY = saved;
    }
  });
  it('refuses a key that is not a string', () => {
    expect(() => new Atrapa({ apiKey: 123 as unknown as string, fetch: async () => json(200, {}) })).toThrow(ValidationError);
  });
});

describe('Retry-After', () => {
  const cases = clientVectors.retry_after as { value: string; now: number; expected: number | null }[];
  it.each(cases.map((c) => [c.value, c] as const))('%j', (_n, v) => {
    expect(parseRetryAfter(v.value, v.now * 1000) ?? null).toBe(v.expected);
  });
});

describe('retry scenarios (502/504)', () => {
  interface RetryCase {
    name: string;
    call: string;
    idempotency_key?: string;
    auto_idempotency_key?: boolean;
    max_retries?: number;
    max_retry_time_ms?: number;
    timeout_ms?: number;
    client_follows_redirects?: boolean;
    responses: {
      status?: number;
      type?: string;
      code?: string;
      retry_after?: string;
      /** The answer carries `Idempotent-Replayed: true`. */
      replayed?: boolean;
      location?: string;
      network_error?: boolean;
      timeout?: 'headers' | 'body';
      /** How long this attempt takes on the client's fake clock; default 0. */
      attempt_ms?: number;
    }[];
    expect: {
      attempts: number;
      sleeps_ms: number[];
      outcome: 'ok' | { error: string; status?: number; code?: string; replayed?: boolean; message_includes?: string[] };
      /** 'same' (one generated key on every attempt), 'absent', or the exact key. */
      idempotency_key?: string;
    };
  }
  it.each((clientVectors.retries as RetryCase[]).map((c) => [c.name, c] as const))('%s', async (_n, v) => {
    const replies: Reply[] = v.responses.map((r) => {
      if (r.network_error) return new TypeError('fetch failed');
      if (r.timeout === 'headers') return headersNeverCome;
      if (r.timeout === 'body') return bodyStalls;
      if (r.status! < 300) return () => okReply(v.call);
      if (r.status! < 400) return new Response(null, { status: r.status!, headers: { location: r.location! } });
      return apiError(r.status!, r.type!, r.code!, {}, {
        ...(r.retry_after ? { 'retry-after': r.retry_after } : {}),
        ...(r.replayed ? { 'idempotent-replayed': 'true' } : {}),
      });
    });
    const mock = mockFetch(...replies);
    const { calls } = mock;
    // A fake monotonic clock: each attempt advances it by its response's attempt_ms; the sleeps do not.
    let clock = 0;
    // Like a real fetch: follows a redirect unless the SDK asks for redirect 'manual' (or 'error').
    const fetch = async (url: string, init: RequestInit): Promise<Response> => {
      clock += v.responses[Math.min(calls.length, v.responses.length - 1)]!.attempt_ms ?? 0;
      let res = await mock.fetch(url, init);
      while (v.client_follows_redirects && res.status >= 300 && res.status < 400 && (init.redirect ?? 'follow') === 'follow') {
        res = await mock.fetch(res.headers.get('location')!, init);
      }
      return res;
    };
    const opts: Record<string, unknown> = {};
    if (v.max_retries !== undefined) opts.maxRetries = v.max_retries;
    if (v.max_retry_time_ms !== undefined) opts.maxRetryTimeMs = v.max_retry_time_ms;
    if (v.auto_idempotency_key !== undefined) opts.autoIdempotencyKey = v.auto_idempotency_key;
    if (v.timeout_ms !== undefined) opts.timeoutMs = v.timeout_ms;
    const c = client(fetch, opts);
    c._http.now = () => clock;
    const sleeps: number[] = [];
    c._http.sleep = async (ms: number) => {
      sleeps.push(ms);
    };
    const result = await run(c, v.call, v.idempotency_key ? { idempotencyKey: v.idempotency_key } : {}).then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error: error as AtrapaError }),
    );
    expect(calls).toHaveLength(v.expect.attempts);
    expect(sleeps).toEqual(v.expect.sleeps_ms);
    if (v.expect.outcome === 'ok') {
      expect(result.ok).toBe(true);
    } else {
      expect(result.ok).toBe(false);
      const err = (result as { error: AtrapaError }).error;
      expect(err.constructor.name).toBe(v.expect.outcome.error);
      if (v.expect.outcome.status !== undefined) expect(err.status).toBe(v.expect.outcome.status);
      if (v.expect.outcome.code !== undefined) expect(err.code).toBe(v.expect.outcome.code);
      if (v.expect.outcome.replayed) expect(err.headers?.get('idempotent-replayed')).toBe('true');
      for (const part of v.expect.outcome.message_includes ?? []) expect(err.message).toContain(part);
    }
    const keys = calls.map((x) => x.headers['idempotency-key']);
    if (v.expect.idempotency_key === 'absent') expect(keys.every((k) => k === undefined)).toBe(true);
    else if (v.expect.idempotency_key === 'same') {
      expect(keys[0]).toMatch(UUID);
      expect(new Set(keys).size).toBe(1);
    } else if (v.expect.idempotency_key !== undefined) expect(keys.every((k) => k === v.expect.idempotency_key)).toBe(true);
  });
});

describe('request_in_progress waited text', () => {
  const cases = clientVectors.in_progress_waited as { waited_ms: number; text: string }[];
  it.each(cases.map((c) => [c.waited_ms, c] as const))('%s ms', (_n, v) => {
    expect(formatWaitedSeconds(v.waited_ms)).toBe(v.text);
    const err = inProgressError(new AtrapaError('m', { status: 409, code: 'request_in_progress' }), v.waited_ms, false);
    expect(err.message).toContain(`; the SDK gave up after using ${v.text} s of its retry budget. `);
  });
});

describe('auto-pagination', () => {
  interface PageCase {
    name: string;
    start_cursor?: string;
    pages: { items: number; has_more: boolean; next_cursor: string | null }[];
    expect: { items: number; requests: number; error: string | null };
  }
  it.each((clientVectors.pagination as PageCase[]).map((c) => [c.name, c] as const))('%s', async (_n, v) => {
    let n = 0;
    const replies = v.pages.map((p) =>
      json(200, {
        object: 'list',
        data: Array.from({ length: p.items }, () => ({ id: `usr_${String((n += 1)).padStart(32, '0')}` })),
        has_more: p.has_more,
        next_cursor: p.next_cursor,
      }),
    );
    const { fetch, calls } = mockFetch(...replies);
    const items: unknown[] = [];
    let error: unknown = null;
    try {
      for await (const u of client(fetch).users.list(v.start_cursor ? { cursor: v.start_cursor } : {})) items.push(u);
    } catch (e) {
      error = e;
    }
    expect(items).toHaveLength(v.expect.items);
    expect(calls).toHaveLength(v.expect.requests);
    if (v.expect.error === null) expect(error).toBeNull();
    else {
      expect(error).toBeInstanceOf(AtrapaError);
      expect((error as AtrapaError).code).toBe(v.expect.error);
    }
  });
});

describe('error classes', () => {
  interface MappingCase {
    status: number;
    body: { type?: string; code?: string } | 'text' | null;
    expect: string;
  }
  const cases = clientVectors.error_mapping as MappingCase[];
  it.each(cases.map((c) => [`${c.status} ${JSON.stringify(c.body)}`, c] as const))('%s', async (_n, v) => {
    const headers = new Headers({ 'x-request-id': 'req_map000000001' });
    const body = v.body === null ? undefined : v.body === 'text' ? '<html>error</html>' : { error: { message: 'm', ...v.body } };
    const direct = errorFromResponse(v.status, headers, body);
    expect(direct).toBeInstanceOf(AtrapaError);
    expect(direct.constructor.name).toBe(v.expect);
    expect(direct.status).toBe(v.status);
    // The same class through a real call (no retries).
    const reply =
      v.body === null
        ? new Response(null, { status: v.status })
        : v.body === 'text'
          ? new Response('<html>error</html>', { status: v.status, headers: { 'content-type': 'text/html' } })
          : json(v.status, body);
    const { fetch } = mockFetch(reply);
    const err = await client(fetch, { maxRetries: 0 }).platforms.list().catch((e: unknown) => e);
    expect((err as Error).constructor.name).toBe(v.expect);
  });
});

describe('query values', () => {
  interface QueryCase {
    name: string;
    kind: string;
    value: any;
    expected?: string;
    error?: string;
  }
  /** The JS value for a vector, or undefined when JS has no such value (naive datetime, date). */
  function jsValue(v: QueryCase): unknown {
    switch (v.kind) {
      case 'aware_datetime': {
        const d = new Date(0);
        // setUTCFullYear: Date.UTC() would read years 0–99 as 1900–1999.
        d.setUTCFullYear(v.value.year, v.value.month - 1, v.value.day);
        d.setUTCHours(v.value.hour, v.value.minute, v.value.second, Math.floor(v.value.microsecond / 1000));
        return new Date(d.getTime() - v.value.offset_minutes * 60_000);
      }
      case 'invalid_date':
        return new Date(Number.NaN);
      case 'string':
      case 'number':
      case 'boolean':
        return v.value;
      default:
        return undefined;
    }
  }
  const cases = (clientVectors.query_values as QueryCase[]).filter((c) => jsValue(c) !== undefined);
  it('every kind except the Python-only ones runs here', () => {
    const skipped = (clientVectors.query_values as QueryCase[]).filter((c) => jsValue(c) === undefined).map((c) => c.kind);
    expect([...new Set(skipped)].sort()).toEqual(['date', 'naive_datetime']);
  });
  it.each(cases.map((c) => [c.name, c] as const))('%s', async (_n, v) => {
    const { fetch, calls } = mockFetch(json(200, { object: 'list', data: [], has_more: false, next_cursor: null }));
    const c = client(fetch);
    const params = { created_after: jsValue(v) } as { created_after: string };
    if (v.error !== undefined) {
      const err = (await Promise.resolve(c.invoices.list(params)).catch((e: unknown) => e)) as ValidationError;
      expect(err).toBeInstanceOf(ValidationError);
      expect(err.code).toBe(v.error);
      expect(err.param).toBe('created_after');
      expect(calls).toHaveLength(0);
    } else {
      await c.invoices.list(params);
      expect(new URL(calls[0]!.url).search).toBe(`?${v.expected!}`);
    }
  });
});

describe('first-page memo', () => {
  interface MemoCase {
    name: string;
    responses: { status: number; type?: string; code?: string }[];
    expect: { takes: ('ok' | { error: string })[]; requests: number };
  }
  it.each((clientVectors.first_page_memo as MemoCase[]).map((c) => [c.name, c] as const))('%s', async (_n, v) => {
    const page = { object: 'list', data: [], has_more: false, next_cursor: null };
    const { fetch, calls } = mockFetch(...v.responses.map((r) => (r.status < 300 ? json(200, page) : apiError(r.status, r.type!, r.code!))));
    const list = client(fetch, { maxRetries: 0 }).users.list();
    for (const take of v.expect.takes) {
      const got = await list.then(
        () => 'ok' as const,
        (e: unknown) => ({ error: (e as Error).constructor.name }),
      );
      expect(got).toEqual(take);
    }
    expect(calls).toHaveLength(v.expect.requests);
  });
});

describe('shared defaults (parity sweep)', () => {
  const d = clientVectors.defaults;
  it('match the constants of this SDK', () => {
    expect(DEFAULT_BASE_URL).toBe(d.base_url);
    expect(DEFAULT_TIMEOUT_MS).toBe(d.timeout_ms);
    expect(DEFAULT_MAX_RETRIES).toBe(d.max_retries);
    expect(DEFAULT_MAX_RETRY_TIME_MS).toBe(d.max_retry_time_ms);
    expect(INITIAL_RETRY_DELAY_MS).toBe(d.initial_retry_delay_ms);
    expect(MAX_RETRY_DELAY_MS).toBe(d.max_retry_delay_ms);
    expect(MAX_JITTER_FRACTION).toBe(d.max_jitter_fraction);
    expect([...IDEMPOTENT_METHODS].sort()).toEqual(d.idempotent_methods);
    expect([...POST_RETRY_STATUSES].sort((a, b) => a - b)).toEqual(d.post_retry_statuses);
    expect([...READ_RETRY_4XX].sort((a, b) => a - b)).toEqual(d.read_retry_4xx);
    expect(d.in_progress_wait_budget).toBe('max_retry_time_ms');
    expect(MIN_IN_PROGRESS_WAIT_MS).toBe(d.min_in_progress_wait_ms);
    expect(MAX_ID_LENGTH).toBe(d.max_id_length);
    expect(DEFAULT_TOLERANCE_SECONDS).toBe(d.signature_tolerance_seconds);
    expect(d.user_agent.js).toBe('atrapa-node/<version>');
    const c = new Atrapa({ apiKey: TEST_KEY, fetch: async () => json(200, {}) });
    expect(c._http.autoIdempotencyKey).toBe(d.auto_idempotency_key);
    expect(c._http.buildHeaders('GET', false).get('user-agent')).toBe(d.user_agent.js.replace('<version>', VERSION));
  });
});
