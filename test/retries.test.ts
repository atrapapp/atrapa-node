import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { APIConnectionError, APITimeoutError, ConflictError, IdempotencyError, NotFoundError, RateLimitError, ServiceUnavailableError, APIError } from '../src/index.js';
import { inspect } from 'node:util';
import { apiError, client, json, mockFetch, TEST_KEY, type RecordedCall } from './helpers.js';

const USR = 'usr_00000000000000000000000000001111';
const CONN = 'conn_00000000000000000000000000002222';
const user = { id: USR };

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

/** Settle a promise without an unhandled rejection while timers are advanced. */
function settle<T>(p: Promise<T>): Promise<{ ok: true; value: T } | { ok: false; error: unknown }> {
  return p.then((value) => ({ ok: true as const, value }), (error: unknown) => ({ ok: false as const, error }));
}

/** A fetch that only settles when its signal aborts. */
function hangingReply(call: RecordedCall): Promise<Response> {
  return new Promise((_resolve, reject) => {
    call.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
  });
}

describe('retries with exponential backoff', () => {
  it('retries a GET on 5xx with 0.5 s then 1 s backoff, then succeeds', async () => {
    const { fetch, calls } = mockFetch(apiError(500, 'api_error', 'internal_error'), apiError(502, 'api_error', 'internal_error'), json(200, user));
    const p = settle(client(fetch).users.get(USR));
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(499);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(999);
    expect(calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(3);
    expect(await p).toEqual({ ok: true, value: user });
  });

  it('gives up after maxRetries (default 2) and throws the last error', async () => {
    const { fetch, calls } = mockFetch(apiError(503, 'service_unavailable', 'atrapa_disabled'));
    const p = settle(client(fetch).users.get(USR));
    await vi.advanceTimersByTimeAsync(10_000);
    const r = await p;
    expect(calls).toHaveLength(3);
    expect(r.ok).toBe(false);
    expect((r as { error: unknown }).error).toBeInstanceOf(ServiceUnavailableError);
  });

  it('applies jitter (up to 25 % shorter) and caps the delay at 8 s', async () => {
    const { fetch, calls } = mockFetch(apiError(500, 'api_error', 'internal_error'));
    const c = client(fetch, { maxRetries: 6 });
    c._http.random = () => 1;
    const p = settle(c.users.get(USR));
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(374); // 0.75 × 500 = 375
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(2);
    // 750, 1500, 3000, 6000 (0.75 × 8000 cap) ...
    await vi.advanceTimersByTimeAsync(750 + 1500 + 3000 + 6000);
    expect(calls).toHaveLength(6);
    await vi.advanceTimersByTimeAsync(5999);
    expect(calls).toHaveLength(6);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(7);
    expect((await p).ok).toBe(false);
  });

  it('honours Retry-After on 429', async () => {
    const { fetch, calls } = mockFetch(apiError(429, 'rate_limit_error', 'rate_limited', {}, { 'retry-after': '2' }), json(200, user));
    const p = settle(client(fetch).users.get(USR));
    await vi.advanceTimersByTimeAsync(1999);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(2);
    expect((await p).ok).toBe(true);
  });

  it('clamps a long Retry-After to the total retry budget (default 60 s), then throws the last error', async () => {
    const { fetch, calls } = mockFetch(apiError(429, 'rate_limit_error', 'rate_limited', {}, { 'retry-after': '3600' }));
    const p = settle(client(fetch).users.get(USR));
    await vi.advanceTimersByTimeAsync(59_999);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(2); // the budget is spent: no third attempt
    const r = await p;
    expect((r as { error: RateLimitError }).error).toBeInstanceOf(RateLimitError);
    expect((r as { error: RateLimitError }).error.retryAfter).toBe(3600);
  });

  it('uses backoff for a 429 without Retry-After', async () => {
    const { fetch, calls } = mockFetch(apiError(429, 'rate_limit_error', 'rate_limited'), json(200, user));
    const p = settle(client(fetch).users.get(USR));
    await vi.advanceTimersByTimeAsync(500);
    expect(calls).toHaveLength(2);
    expect((await p).ok).toBe(true);
  });

  it('retries a POST with the SAME Idempotency-Key (network error, then 502)', async () => {
    const { fetch, calls } = mockFetch(new TypeError('socket hang up'), apiError(502, 'api_error', 'upstream_unavailable'), json(202, { id: CONN }));
    const p = settle(client(fetch).connections.sync(CONN));
    await vi.advanceTimersByTimeAsync(2000);
    expect(calls).toHaveLength(3);
    expect((await p).ok).toBe(true);
    const keys = calls.map((c) => c.headers['idempotency-key']);
    expect(keys[0]).toBeTruthy();
    expect(new Set(keys).size).toBe(1);
  });

  it('does not retry a POST after a plain 500, even with a key (the API stores it for the key)', async () => {
    const { fetch, calls } = mockFetch(apiError(500, 'api_error', 'internal_error'), json(202, { id: CONN }));
    const p = settle(client(fetch).connections.sync(CONN));
    await vi.advanceTimersByTimeAsync(2000);
    expect(calls).toHaveLength(1);
    expect((await p).ok).toBe(false);
  });

  it('keeps a caller-supplied Idempotency-Key across retries', async () => {
    const { fetch, calls } = mockFetch(apiError(504, 'api_error', 'upstream_timeout'), json(200, user));
    const p = settle(client(fetch).users.disable(USR, { idempotencyKey: 'order-42-disable' }));
    await vi.advanceTimersByTimeAsync(500);
    expect((await p).ok).toBe(true);
    expect(calls.map((c) => c.headers['idempotency-key'])).toEqual(['order-42-disable', 'order-42-disable']);
  });

  it('retries 409 idempotency_error/request_in_progress but not other 409s', async () => {
    const a = mockFetch(apiError(409, 'idempotency_error', 'request_in_progress'), json(200, user));
    const p = settle(client(a.fetch).users.disable(USR));
    await vi.advanceTimersByTimeAsync(999); // an in-progress wait is at least 1 s (the backoff says 0.5 s)
    expect(a.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(a.calls).toHaveLength(2);
    expect((await p).ok).toBe(true);

    const b = mockFetch(apiError(409, 'conflict_error', 'user_disabled'));
    const r = await settle(client(b.fetch).users.disable(USR));
    expect(b.calls).toHaveLength(1);
    expect((r as { error: unknown }).error).toBeInstanceOf(ConflictError);

    const c = mockFetch(apiError(422, 'idempotency_error', 'key_reuse_mismatch'));
    const r2 = await settle(client(c.fetch).users.disable(USR));
    expect(c.calls).toHaveLength(1);
    expect((r2 as { error: unknown }).error).toBeInstanceOf(IdempotencyError);
  });

  it('never retries 4xx (other than 429) nor 501', async () => {
    const a = mockFetch(apiError(404, 'not_found_error', 'resource_missing'));
    expect((await settle(client(a.fetch).users.get(USR))) as unknown).toMatchObject({ ok: false });
    expect(a.calls).toHaveLength(1);
    const b = mockFetch(apiError(501, 'api_error', 'not_implemented'));
    const r = await settle(client(b.fetch).users.get(USR));
    expect(b.calls).toHaveLength(1);
    expect((r as { error: unknown }).error).toBeInstanceOf(APIError);
    expect((await settle(client(mockFetch(apiError(404, 'not_found_error', 'resource_missing')).fetch).users.get(USR))) as { error: unknown }).toMatchObject({ error: expect.any(NotFoundError) });
  });

  it('maxRetries 0 (client or per request) disables retries', async () => {
    const a = mockFetch(apiError(500, 'api_error', 'internal_error'));
    await settle(client(a.fetch, { maxRetries: 0 }).users.get(USR));
    expect(a.calls).toHaveLength(1);
    const b = mockFetch(apiError(500, 'api_error', 'internal_error'));
    await settle(client(b.fetch).users.get(USR, { maxRetries: 0 }));
    expect(b.calls).toHaveLength(1);
  });

  it('network errors on GET are retried and surface as APIConnectionError', async () => {
    const { fetch, calls } = mockFetch(new TypeError('ECONNRESET'));
    const p = settle(client(fetch).users.get(USR));
    await vi.advanceTimersByTimeAsync(5000);
    const r = await p;
    expect(calls).toHaveLength(3);
    expect((r as { error: unknown }).error).toBeInstanceOf(APIConnectionError);
  });
});

describe('timeouts and cancellation', () => {
  it('aborts an attempt after timeoutMs, retries, then throws APITimeoutError', async () => {
    const { fetch, calls } = mockFetch(hangingReply);
    const p = settle(client(fetch, { timeoutMs: 1000, maxRetries: 1 }).users.get(USR));
    await vi.advanceTimersByTimeAsync(999);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls[0]!.signal?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(500);
    expect(calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1000);
    const r = await p;
    expect((r as { error: unknown }).error).toBeInstanceOf(APITimeoutError);
    expect(((r as { error: Error }).error).message).toMatch(/timed out after 1000 ms/);
  });

  it('per-request timeoutMs overrides the client default', async () => {
    const { fetch } = mockFetch(hangingReply);
    const p = settle(client(fetch, { maxRetries: 0 }).users.get(USR, { timeoutMs: 50 }));
    await vi.advanceTimersByTimeAsync(50);
    expect((await p) as unknown).toMatchObject({ ok: false, error: expect.any(APITimeoutError) });
  });

  it('a caller AbortSignal cancels the request and is not retried', async () => {
    const { fetch, calls } = mockFetch(hangingReply);
    const controller = new AbortController();
    const p = settle(client(fetch).users.get(USR, { signal: controller.signal }));
    await vi.advanceTimersByTimeAsync(10);
    controller.abort(new Error('caller gave up'));
    await vi.advanceTimersByTimeAsync(5000);
    const r = await p;
    expect(calls).toHaveLength(1);
    expect(r.ok).toBe(false);
  });

  it('an already-aborted signal never reaches the network', async () => {
    const { fetch, calls } = mockFetch(hangingReply);
    const controller = new AbortController();
    controller.abort(new Error('before'));
    const r = await settle(client(fetch).users.get(USR, { signal: controller.signal }));
    expect(r).toMatchObject({ ok: false, error: { message: 'before' } });
    expect(calls).toHaveLength(0);
  });

  // The timer and the caller's signal stay armed until the body has been read.
  /** Headers arrive at once, then the body stalls for ever (the stream ignores any abort signal). */
  function stalledBody(): { reply: () => Response } {
    const reply = (): Response => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"id":"usr_'));
        },
      });
      return new Response(stream, { status: 200, headers: { 'content-type': 'application/json' } });
    };
    return { reply };
  }

  it('a body that stalls after the headers times out after timeoutMs and is retried like any timeout', async () => {
    const { reply } = stalledBody();
    const { fetch, calls } = mockFetch(reply);
    let settled = false;
    const p = settle(client(fetch, { timeoutMs: 1000, maxRetries: 1 }).users.get(USR)).finally(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(999);
    expect(calls).toHaveLength(1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1); // first attempt times out while reading the body
    expect(calls[0]!.signal?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(500); // backoff, then the second attempt
    expect(calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(settled).toBe(true);
    const r = await p;
    expect((r as { error: unknown }).error).toBeInstanceOf(APITimeoutError);
    expect(((r as { error: Error }).error).message).toMatch(/timed out after 1000 ms/);
  });

  it('a POST without an Idempotency-Key whose body stalls is not retried', async () => {
    const { reply } = stalledBody();
    const { fetch, calls } = mockFetch(reply);
    const p = settle(client(fetch, { timeoutMs: 100, autoIdempotencyKey: false }).users.disable(USR));
    await vi.advanceTimersByTimeAsync(5000);
    const r = await p;
    expect(calls).toHaveLength(1);
    expect((r as { error: unknown }).error).toBeInstanceOf(APITimeoutError);
  });

  it('the caller signal cancels a body that is still arriving (not retried, reason kept)', async () => {
    const { reply } = stalledBody();
    const { fetch, calls } = mockFetch(reply);
    const controller = new AbortController();
    const p = settle(client(fetch, { timeoutMs: 60_000 }).users.get(USR, { signal: controller.signal }));
    await vi.advanceTimersByTimeAsync(10);
    expect(calls).toHaveLength(1);
    controller.abort(new Error('caller gave up'));
    await vi.advanceTimersByTimeAsync(0);
    const r = await p;
    expect(r.ok).toBe(false);
    expect(((r as { error: Error }).error).message).toBe('caller gave up');
    expect(calls).toHaveLength(1);
  });

  it('a body that completes within timeoutMs is returned and the timer is cleared', async () => {
    const { fetch } = mockFetch(json(200, user));
    const r = await settle(client(fetch, { timeoutMs: 1000 }).users.get(USR));
    expect(r).toEqual({ ok: true, value: user });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a body stream that errors is an APIConnectionError, retried for a GET', async () => {
    const broken = (): Response =>
      new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            controller.error(new TypeError('terminated'));
          },
        }),
        { status: 200 },
      );
    const { fetch, calls } = mockFetch(broken, json(200, user));
    const p = settle(client(fetch).users.get(USR));
    await vi.advanceTimersByTimeAsync(1000);
    expect(await p).toEqual({ ok: true, value: user });
    expect(calls).toHaveLength(2);
  });

  it('aborting during the backoff sleep stops the retries', async () => {
    const { fetch, calls } = mockFetch(apiError(500, 'api_error', 'internal_error'));
    const controller = new AbortController();
    const p = settle(client(fetch).users.get(USR, { signal: controller.signal }));
    await vi.advanceTimersByTimeAsync(100);
    controller.abort(new Error('stop'));
    await vi.advanceTimersByTimeAsync(5000);
    const r = await p;
    expect(calls).toHaveLength(1);
    expect(((r as { error: Error }).error).message).toBe('stop');
  });

  // A 409 request_in_progress is waited for with the same key, beyond maxRetries, within maxRetryTimeMs.
  const inProgress = (): Response => apiError(409, 'idempotency_error', 'request_in_progress', {}, { 'retry-after': '2' });

  it('waits for request_in_progress beyond maxRetries with the same key, honouring Retry-After', async () => {
    const { fetch, calls } = mockFetch(inProgress(), inProgress(), inProgress(), inProgress(), json(200, user));
    const p = settle(client(fetch).users.disable(USR));
    await vi.advanceTimersByTimeAsync(7999);
    expect(calls).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(1);
    expect(await p).toEqual({ ok: true, value: user });
    expect(calls).toHaveLength(5);
    expect(new Set(calls.map((c) => c.headers['idempotency-key'])).size).toBe(1);
  });

  it('ends with IdempotencyError request_in_progress when the budget is spent; the caller can pass the same key again', async () => {
    const { fetch, calls } = mockFetch(inProgress());
    const c = client(fetch, { maxRetryTimeMs: 6000 });
    const p = settle(c.users.disable(USR, { idempotencyKey: 'key-1' }));
    await vi.advanceTimersByTimeAsync(6000);
    const r = (await p) as { ok: false; error: IdempotencyError };
    expect(r.ok).toBe(false);
    expect(r.error).toBeInstanceOf(IdempotencyError);
    expect(r.error.code).toBe('request_in_progress');
    expect(r.error.status).toBe(409);
    expect(r.error.message).toContain('may still complete');
    expect(r.error.message).toContain('gave up after using 6 s of its retry budget');
    expect(r.error.requestId).toBe('req_err000000001');
    expect(calls).toHaveLength(4); // maxRetries is 2: the waits for request_in_progress are not counted
    // Later: the same key gets the first request's stored answer.
    const again = mockFetch(json(200, user));
    const c2 = client(again.fetch);
    expect(await c2.users.disable(USR, { idempotencyKey: 'key-1' })).toEqual(user);
    expect([...calls, ...again.calls].every((x) => x.headers['idempotency-key'] === 'key-1')).toBe(true);
  });

  it('maxRetries 0 on the request: request_in_progress is thrown at once', async () => {
    const { fetch, calls } = mockFetch(inProgress(), json(200, user));
    const r = (await settle(client(fetch).users.disable(USR, { maxRetries: 0 }))) as { error: IdempotencyError };
    expect(r.error).toBeInstanceOf(IdempotencyError);
    expect(r.error.message).toContain('did not wait');
    expect(calls).toHaveLength(1);
  });

  it('the caller signal stops a request_in_progress wait (also past maxRetries)', async () => {
    const { fetch, calls } = mockFetch(inProgress());
    const controller = new AbortController();
    const p = settle(client(fetch).users.disable(USR, { signal: controller.signal }));
    await vi.advanceTimersByTimeAsync(7000);
    expect(calls).toHaveLength(4);
    controller.abort(new Error('caller gave up'));
    await vi.advanceTimersByTimeAsync(10_000);
    const r = (await p) as { ok: false; error: Error };
    expect(r.error.message).toBe('caller gave up');
    expect(calls).toHaveLength(4);
  });

  it('the per-attempt timeout still applies while waiting for request_in_progress', async () => {
    const { fetch, calls } = mockFetch(inProgress(), hangingReply);
    const p = settle(client(fetch, { timeoutMs: 1000, maxRetries: 0 }).users.disable(USR, { maxRetries: 1 }));
    // 2 s wait (request_in_progress), 1 s timeout, 1 s backoff (the one retry maxRetries allows), 1 s timeout.
    await vi.advanceTimersByTimeAsync(2000 + 1000 + 1000 + 1000);
    const r = (await p) as { ok: false; error: unknown };
    expect(r.error).toBeInstanceOf(APITimeoutError);
    expect(calls).toHaveLength(3);
    expect(calls[1]!.signal?.aborted).toBe(true);
    expect(calls[2]!.signal?.aborted).toBe(true);
  });

  // More than 1024 request_in_progress answers (Retry-After 0, a 1 s floor each), then a 503 without
  // Retry-After: the backoff exponent is capped, the delay is the 8 s cap (no Infinity, no overflow).
  it('more than 1024 request_in_progress answers then a 503 without Retry-After', async () => {
    const replies = [
      ...Array.from({ length: 1100 }, () => apiError(409, 'idempotency_error', 'request_in_progress', {}, { 'retry-after': '0' })),
      apiError(503, 'service_unavailable', 'service_unavailable'),
      json(200, user),
    ];
    const { fetch, calls } = mockFetch(...replies);
    const c = client(fetch, { maxRetryTimeMs: 2_000_000 });
    const sleeps: number[] = [];
    c._http.sleep = async (ms: number) => {
      sleeps.push(ms);
    };
    expect(await c.users.disable(USR)).toEqual(user);
    expect(calls).toHaveLength(1102);
    expect(sleeps).toHaveLength(1101);
    expect(sleeps.slice(0, 1100).every((ms) => ms === 1000)).toBe(true);
    expect(sleeps[1100]).toBe(8000);
  });

  it('a cancelled call never throws the transport error itself (it may quote the Authorization header)', async () => {
    const controller = new AbortController();
    const leaky = async (_url: string, init: RequestInit): Promise<Response> => {
      const auth = new Headers(init.headers).get('authorization') ?? '';
      controller.abort();
      throw new TypeError(`fetch failed for ${auth}`, { cause: new Error(`header ${auth}`) });
    };
    const r = (await settle(client(leaky).users.get(USR, { signal: controller.signal }))) as { ok: false; error: unknown };
    expect(r.ok).toBe(false);
    const err = r.error as Error;
    expect(err).toBe(controller.signal.reason);
    const shown = [inspect(err, { depth: 5, showHidden: true }), String(err), err.message, err.stack ?? '', JSON.stringify(err)];
    let cause: unknown = (err as { cause?: unknown }).cause;
    while (cause !== undefined && cause !== null) {
      shown.push(inspect(cause, { depth: 5, showHidden: true }));
      cause = cause instanceof Error ? (cause as { cause?: unknown }).cause : undefined;
    }
    expect(shown.join('\n')).not.toContain(TEST_KEY);
  });
});

describe('a replayed answer (Idempotent-Replayed: true) is final', () => {
  it('isReplayed reads the header case-insensitively; absent or another value is not a replay', async () => {
    const { isReplayed } = await import('../src/core.js');
    expect(isReplayed(new Headers({ 'Idempotent-Replayed': 'true' }))).toBe(true);
    expect(isReplayed(new Headers({ 'idempotent-replayed': ' TRUE ' }))).toBe(true);
    expect(isReplayed(new Headers({ 'idempotent-replayed': 'false' }))).toBe(false);
    expect(isReplayed(new Headers())).toBe(false);
  });

  it('shouldRetryResponse never retries a replayed answer, whatever its status', async () => {
    const { shouldRetryResponse } = await import('../src/core.js');
    for (const [status, code, retryAfter] of [[504, 'upstream_timeout', false], [503, 'x', true], [500, 'x', true], [429, 'x', true], [502, 'x', false]] as const) {
      expect(shouldRetryResponse('POST', true, status, code, retryAfter, true)).toBe(false);
      expect(shouldRetryResponse('GET', false, status, code, retryAfter, true)).toBe(false);
    }
    expect(shouldRetryResponse('POST', true, 504, 'upstream_timeout', false)).toBe(true);
  });

  it('a POST that gets a replayed 504 surfaces it after one attempt, with the flag in error.headers', async () => {
    const { fetch, calls } = mockFetch(apiError(504, 'api_error', 'upstream_timeout', {}, { 'idempotent-replayed': 'true' }), json(202, { id: CONN }));
    const err = await client(fetch).connections.sync(CONN, { idempotencyKey: 'k-1' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(APIError);
    expect((err as APIError).status).toBe(504);
    expect((err as APIError).headers?.get('idempotent-replayed')).toBe('true');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.headers['idempotency-key']).toBe('k-1');
  });
});
