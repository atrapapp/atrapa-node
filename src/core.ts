import { randomUUID } from 'node:crypto';
import {
  APIConnectionError,
  APITimeoutError,
  AtrapaError,
  errorFromResponse,
  IdempotencyError,
  parseRetryAfter,
  scrubSecrets,
  ValidationError,
} from './errors.js';
import type { HttpMethod } from './operations.js';
import { VERSION } from './version.js';

export const DEFAULT_BASE_URL = 'https://vualapp.com/atrapapp/api/v1';
export const DEFAULT_TIMEOUT_MS = 60_000;
export const DEFAULT_MAX_RETRIES = 2;
/**
 * The retry budget of one call: the sleeps between its attempts and, once the API has answered 409
 * `request_in_progress`, also the time every later attempt takes (see `HttpClient.request`).
 */
export const DEFAULT_MAX_RETRY_TIME_MS = 60_000;
/** Backoff: 0.5 s, 1 s, 2 s, … capped at 8 s, minus up to 25 % jitter. */
export const INITIAL_RETRY_DELAY_MS = 500;
export const MAX_RETRY_DELAY_MS = 8_000;
export const MAX_JITTER_FRACTION = 0.25;
/** Backoff exponent cap (2 ** 10 × 0.5 s is already past MAX_RETRY_DELAY_MS); same as the Python SDK. */
const MAX_BACKOFF_EXPONENT = 10;
/**
 * Shortest wait before asking again about a 409 `request_in_progress`, whatever `Retry-After` says (0, a
 * past date, a fraction): the wait can never become a request flood. With less than this left of the budget the
 * wait ends (IdempotencyError) instead of sleeping less.
 */
export const MIN_IN_PROGRESS_WAIT_MS = 1_000;
/** Longest accepted path id (in characters / code points). */
export const MAX_ID_LENGTH = 256;

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export interface ClientOptions {
  /** Secret API key (`atr_live_…`). Defaults to `process.env.ATRAPA_API_KEY`. */
  apiKey?: string | undefined;
  /**
   * Default `https://vualapp.com/atrapapp/api/v1`. Must be `https:` (plain `http:` only for `localhost`,
   * `127.0.0.1` or `[::1]`), without user info, query or fragment. Trailing slashes are removed.
   */
  baseUrl?: string | undefined;
  /**
   * Per-attempt timeout in milliseconds, default 60 000: a total deadline for one attempt, from sending the request
   * to the last byte of the response body.
   */
  timeoutMs?: number | undefined;
  /**
   * Retries after the first attempt for retryable failures. Default 2. The waits for a 409 `request_in_progress`
   * of a request with an Idempotency-Key are not counted (they are bounded by `maxRetryTimeMs`); `0` turns them off
   * too.
   */
  maxRetries?: number | undefined;
  /**
   * Retry budget of one call, in milliseconds. Default 60 000. It is used by the sleeps between attempts and, once
   * the API has answered 409 `request_in_progress`, also by the time every later attempt takes (so the wait for a
   * request in progress is bounded in wall-clock time; see `request()`). Backoff delays and `Retry-After` are clamped
   * to what is left; at 0 left the last error is thrown. A started attempt can still take up to `timeoutMs`.
   */
  maxRetryTimeMs?: number | undefined;
  /**
   * Send a random `Idempotency-Key` on every POST that has none (default true). With false, a POST without
   * an explicit `idempotencyKey` carries no key and is never retried after it may have reached the API.
   */
  autoIdempotencyKey?: boolean | undefined;
  /** Custom fetch (tests, proxies). Default: the global `fetch`. */
  fetch?: FetchLike | undefined;
  /**
   * Extra headers sent with every request. They cannot replace the headers the SDK owns
   * (`Authorization`, `User-Agent`, `Accept`, `Content-Type`, `Idempotency-Key`), in any letter case.
   */
  defaultHeaders?: Record<string, string> | undefined;
  /**
   * The SDK refuses to run in a browser: an API key in a web page is readable by anyone. Set this
   * only if you know the code runs somewhere the key cannot leak (e.g. an internal Electron tool).
   */
  dangerouslyAllowBrowser?: boolean | undefined;
}

export interface RequestOptions {
  /**
   * `Idempotency-Key` for this POST. Default: a random UUID, reused by the SDK's own retries. An
   * `Idempotency-Key` entry in `headers` (any letter case) is treated as this option; this option wins. Pass the
   * key of an earlier call again (for example after an `IdempotencyError` `request_in_progress`) to get that
   * call's stored answer instead of running the request a second time.
   */
  idempotencyKey?: string | undefined;
  timeoutMs?: number | undefined;
  maxRetries?: number | undefined;
  signal?: AbortSignal | undefined;
  /** Extra headers for this request (same restrictions as `defaultHeaders`). */
  headers?: Record<string, string> | undefined;
}

export type QueryValue = string | number | boolean | Date | null | undefined;

export interface ApiRequest {
  method: HttpMethod;
  /** Path relative to the base URL, already expanded (e.g. `/users/usr_…`). */
  path: string;
  query?: Record<string, QueryValue> | undefined;
  body?: unknown;
  /** Resolve with a 3xx response instead of treating it as an error (invoices.file). Never followed. */
  acceptRedirect?: boolean;
}

export interface ApiResponse<T> {
  status: number;
  headers: Headers;
  data: T;
}

/** Headers the SDK sets itself; `defaultHeaders` / `headers` cannot replace them. */
const SDK_OWNED_HEADERS = new Set(['authorization', 'user-agent', 'accept', 'content-type', 'idempotency-key']);
/** Methods that are safe to repeat without an idempotency key. */
export const IDEMPOTENT_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'DELETE', 'PUT', 'OPTIONS']);
/**
 * Answers that mean "not executed, try again": a POST (any method not in IDEMPOTENT_METHODS) that
 * carries an Idempotency-Key is retried on these, on any 409 or 5xx (except 501) that carries `Retry-After`, on 409
 * `request_in_progress` (waited for within maxRetryTimeMs) and on transport failures. Never on a plain 500: the API stores it for the key (its
 * outcome is unknown), so a retry would only replay it. 502/504 come from the vualapp.com edge (API unreachable /
 * no answer in time); while the first attempt still runs the key is locked, so a retry is replayed or told
 * `request_in_progress`, never run twice. 503 always carries `Retry-After` (API and edge).
 */
export const POST_RETRY_STATUSES: ReadonlySet<number> = new Set([408, 425, 429, 502, 503, 504]);
/** 4xx answers that mean "not executed, try again" for the read-type methods too. */
export const READ_RETRY_4XX: ReadonlySet<number> = new Set([408, 425]);

/**
 * The error thrown when a 409 `request_in_progress` is final for the call: the wait budget is spent, or
 * the caller opted out of retries (`maxRetries: 0`). The first request with the key may still complete.
 * `usedMs` is the part of the call's retry budget that was used: every sleep of the call (also those before
 * the first `request_in_progress` answer) plus the time of the attempts counted from that answer on. It is not the
 * time slept, and it can exceed `maxRetryTimeMs` by the last attempt's time.
 */
export function inProgressError(error: AtrapaError, usedMs: number, optedOut: boolean): IdempotencyError {
  const waited = optedOut
    ? 'the SDK did not wait (maxRetries is 0)'
    : `the SDK gave up after using ${formatWaitedSeconds(usedMs)} s of its retry budget`;
  return new IdempotencyError(
    `The first request with this Idempotency-Key is still running (409 request_in_progress); ${waited}. ` +
      'It may still complete: check its result with a GET before calling again (a new call uses a new ' +
      'Idempotency-Key unless you pass the same idempotencyKey).',
    {
      status: error.status,
      type: error.type,
      code: 'request_in_progress',
      requestId: error.requestId,
      param: error.param,
      headers: error.headers,
      raw: error.raw,
    },
  );
}

/**
 * Milliseconds as seconds for the `request_in_progress` message (pinned by `client.json`
 * `in_progress_waited`): rounded half up to whole milliseconds, then `<seconds>[.<1 to 3 digits>]` without trailing
 * zeros and without an exponent (60000 → "60", 1234567 → "1234.567", 1500.4 → "1.5"). Byte-identical to the
 * Python SDK's `format_waited` for every finite input.
 */
export function formatWaitedSeconds(ms: number): string {
  const total = BigInt(Math.floor(ms + 0.5));
  const whole = total / 1000n;
  const frac = total % 1000n;
  return frac === 0n ? `${whole}` : `${whole}.${String(frac).padStart(3, '0').replace(/0+$/, '')}`;
}

/**
 * Milliseconds rounded half up to whole microseconds: how the time of an attempt is counted against the retry budget.
 * The Python SDK reads a clock in seconds and converts it the same way (`_to_ms`), so a duration counts the same in
 * both SDKs, and the budget arithmetic (in milliseconds in both) agrees at the exact boundaries
 * (pinned by `client.json` `retries` `*_budget_boundary_*`).
 */
export function wholeMicroseconds(ms: number): number {
  return Math.floor(ms * 1000 + 0.5) / 1000;
}

/** An API key is printable ASCII without whitespace (what an HTTP header can carry unchanged). */
const API_KEY_SHAPE = /^[\x21-\x7e]+$/;

function isBrowser(): boolean {
  const g = globalThis as { window?: unknown; document?: unknown };
  return typeof g.window !== 'undefined' && typeof g.document !== 'undefined';
}

function readEnvApiKey(): string | undefined {
  const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
  return proc?.env?.ATRAPA_API_KEY;
}

/** The caller's abort reason as an Error (AbortSignal.reason may be any value). */
function abortReason(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  return reason instanceof Error ? reason : new AtrapaError('The request was aborted.', { cause: reason });
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortReason(signal));
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      if (signal) reject(abortReason(signal));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** Characters never accepted in a path id: controls, whitespace, separators that change the URL. */
// eslint-disable-next-line no-control-regex
const FORBIDDEN_ID_CHARS = /[\u0000-\u0020\u007f-\u00a0\u1680\u2000-\u200b\u2028\u2029\u202f\u205f\u3000\ufeff/\\?#]/;
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

/** Why `value` cannot be a path id, or undefined when it can. Same rules as the Python SDK. */
export function invalidIdReason(value: unknown): string | undefined {
  if (typeof value !== 'string') return 'must be a string';
  if (value.length === 0) return 'must not be empty';
  if (value === '.' || value === '..') return 'must not be "." or ".."';
  // Code points (not UTF-16 units), the same count as Python's len().
  if (Array.from(value).length > MAX_ID_LENGTH) return `must be at most ${MAX_ID_LENGTH} characters`;
  if (FORBIDDEN_ID_CHARS.test(value)) return 'must not contain "/", "\\", "?", "#", whitespace or control characters';
  if (LONE_SURROGATE.test(value)) return 'must be valid Unicode';
  return undefined;
}

/**
 * Validate and encode one path segment. Refuses (before any request) what could change the route:
 * `.` / `..` survive percent-encoding and URL normalisation turns `/users/x/destinations/..` into `/users/x`.
 */
export function seg(value: string, param = 'id'): string {
  const reason = invalidIdReason(value);
  if (reason !== undefined) {
    throw new ValidationError(`Invalid ${param}: ${reason}.`, { code: 'invalid_id', param });
  }
  return encodeURIComponent(value);
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const URL_SHAPE = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/([^/?#]*)(.*)$/s;

/**
 * Check and normalise a base URL (same rules as the Python SDK): `https:`, or `http:` for localhost only;
 * no user info, query or fragment; trailing slashes removed. Throws `ValidationError` otherwise.
 */
export function normalizeBaseUrl(value: unknown): string {
  const fail = (why: string): never => {
    throw new ValidationError(`Invalid baseUrl: ${why}.`, { code: 'invalid_base_url', param: 'baseUrl' });
  };
  if (typeof value !== 'string' || value.length === 0) return fail('expected a non-empty string');
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0020\u007f]/.test(value)) return fail('whitespace and control characters are not allowed');
  if (value.includes('?') || value.includes('#')) return fail('a query or fragment is not allowed');
  const m = URL_SHAPE.exec(value);
  if (!m) return fail('expected an absolute URL such as https://vualapp.com/atrapapp/api/v1');
  const [, rawScheme, authority, rest] = m as unknown as [string, string, string, string];
  const scheme = rawScheme.toLowerCase();
  if (authority.includes('@')) return fail('user info (user:password@) is not allowed');
  let host: string;
  let port: string;
  if (authority.startsWith('[')) {
    const end = authority.indexOf(']');
    if (end < 0) return fail('malformed IPv6 host');
    host = authority.slice(0, end + 1);
    port = authority.slice(end + 1);
  } else {
    const colon = authority.indexOf(':');
    host = colon < 0 ? authority : authority.slice(0, colon);
    port = colon < 0 ? '' : authority.slice(colon);
  }
  host = host.toLowerCase();
  if (host === '' || host === '[]') return fail('missing host');
  // ASCII host names only (IDNs in their punycode form); IPv6 literals are checked by URL below.
  if (!host.startsWith('[') && !/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.?$/.test(host)) return fail('invalid host');
  if (port !== '' && !/^:[0-9]{1,5}$/.test(port)) return fail('invalid port');
  if (port !== '' && Number(port.slice(1)) > 65535) return fail('invalid port');
  if (scheme === 'http') {
    if (!LOCAL_HOSTS.has(host)) return fail('http is only allowed for localhost, 127.0.0.1 or [::1]; use https');
  } else if (scheme !== 'https') {
    return fail('the scheme must be https');
  }
  try {
    new URL(value);
  } catch {
    return fail('not a valid URL');
  }
  return `${rawScheme}://${authority}${rest}`.replace(/\/+$/, '');
}

/** Retries: a finite number; negatives mean 0 (no retries); fractions are floored. */
function retryCount(value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new ValidationError('Invalid maxRetries: expected a finite number.', { code: 'invalid_option', param: 'maxRetries' });
  }
  return Math.max(0, Math.floor(value));
}

function nonNegativeNumber(value: number | undefined, fallback: number, param: string): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new ValidationError(`Invalid ${param}: expected a finite number >= 0.`, { code: 'invalid_option', param });
  }
  return value;
}

/**
 * One query value as text (same rules as the Python SDK, pinned by `client.json` `query_values`): a `Date` is
 * sent in UTC with milliseconds and `Z` (`toISOString()`); an invalid `Date` is refused before any request;
 * strings, numbers and booleans are sent as they are.
 */
export function queryValue(param: string, value: string | number | boolean | Date): string {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      throw new ValidationError(`Invalid ${param}: the Date is invalid.`, { code: 'invalid_query', param });
    }
    return value.toISOString();
  }
  return String(value);
}

/**
 * Whether an error response is retried (same rule as the Python SDK, pinned by `client.json` `retries`):
 * - every method: 429 (rejected before it ran) and 409 `request_in_progress` (the first attempt with this key
 *   still runs: wait, then get its stored answer; with a key this wait is not bounded by maxRetries, see
 *   `HttpClient.request`);
 * - GET, HEAD, PUT, DELETE, OPTIONS: also 408, 425 and every 5xx except 501;
 * - any other method (POST) with an Idempotency-Key: also 408, 425, 502, 503, 504, and any 409 or
 *   5xx except 501 that carries `Retry-After`. A plain 500 is final for the key and is not retried;
 * - a POST without a key: nothing else (it may already have run).
 * An answer with `Idempotent-Replayed: true` is never retried: it is the stored answer for the key (for example a
 * stored 504 of a request that ran past its time limit), and every retry with the same key would get it again.
 */
export function shouldRetryResponse(
  method: string,
  hasIdempotencyKey: boolean,
  status: number,
  code: string | undefined,
  hasRetryAfter: boolean,
  replayed = false,
): boolean {
  if (replayed) return false;
  if (status === 429) return true;
  if (status === 409 && code === 'request_in_progress') return true;
  if (IDEMPOTENT_METHODS.has(method)) return READ_RETRY_4XX.has(status) || (status >= 500 && status !== 501);
  if (!hasIdempotencyKey) return false;
  if (POST_RETRY_STATUSES.has(status)) return true;
  return hasRetryAfter && (status === 409 || (status >= 500 && status !== 501));
}

/** True for an answer the API replayed from its idempotency store (`Idempotent-Replayed: true`). */
export function isReplayed(headers: Headers): boolean {
  return (headers.get('idempotent-replayed') ?? '').trim().toLowerCase() === 'true';
}

/** Short, secret-free description of a transport failure (the original error object is not kept). */
function describeFailure(err: unknown, apiKey: string): string {
  const one = (e: unknown): string => {
    if (e instanceof Error) {
      const code = (e as { code?: unknown }).code;
      return `${e.name}: ${e.message}${typeof code === 'string' ? ` [${code}]` : ''}`;
    }
    return String(e);
  };
  let text = one(err);
  const cause = err instanceof Error ? (err as { cause?: unknown }).cause : undefined;
  if (cause !== undefined && cause !== null) text += ` (cause: ${one(cause)})`;
  return scrubSecrets(text, apiKey);
}

/** Low-level transport shared by every resource. Holds the API key privately (never logged). */
export class HttpClient {
  readonly #apiKey: string;
  readonly baseUrl: string;
  readonly timeoutMs: number;
  readonly maxRetries: number;
  readonly maxRetryTimeMs: number;
  readonly autoIdempotencyKey: boolean;
  readonly #fetch: FetchLike;
  readonly #defaultHeaders: Record<string, string>;
  /** Overridable in tests (deterministic jitter). */
  random: () => number = Math.random;
  /** Overridable in tests (records the waits instead of sleeping). */
  sleep: (ms: number, signal?: AbortSignal) => Promise<void> = defaultSleep;
  /** Monotonic clock in milliseconds, used to time attempts. Overridable in tests. */
  now: () => number = () => performance.now();

  constructor(options: ClientOptions = {}) {
    if (isBrowser() && !options.dangerouslyAllowBrowser) {
      throw new AtrapaError(
        'The Atrapa SDK is server-side only: running it in a browser would expose your secret API key. ' +
          'Call the Atrapa API from your backend. (Override with `dangerouslyAllowBrowser: true` only if the key cannot leak.)',
      );
    }
    const apiKey = options.apiKey ?? readEnvApiKey();
    if (!apiKey) {
      throw new AtrapaError('Missing API key: pass `apiKey` or set the ATRAPA_API_KEY environment variable.');
    }
    // Checked here, never by the HTTP layer: fetch/undici reject a header value with a newline or a non-ASCII
    // character with an error that quotes the whole value, i.e. the key. The message never contains the key.
    if (typeof apiKey !== 'string' || !API_KEY_SHAPE.test(apiKey)) {
      throw new ValidationError(
        'Invalid API key: it must be printable ASCII without spaces, tabs or line breaks (check for a stray newline or quote).',
        { code: 'invalid_api_key', param: 'apiKey' },
      );
    }
    // `globalThis.fetch` is typed as always present, but Node < 18 and some runtimes lack it.
    const fetchImpl: FetchLike | undefined = options.fetch ?? (globalThis as { fetch?: FetchLike }).fetch;
    if (!fetchImpl) {
      throw new AtrapaError('No global fetch found: use Node.js 18 or newer, or pass `fetch`.');
    }
    this.#apiKey = apiKey;
    this.#fetch = fetchImpl;
    this.baseUrl = normalizeBaseUrl(options.baseUrl ?? DEFAULT_BASE_URL);
    this.timeoutMs = nonNegativeNumber(options.timeoutMs, DEFAULT_TIMEOUT_MS, 'timeoutMs');
    this.maxRetries = retryCount(options.maxRetries, DEFAULT_MAX_RETRIES);
    this.maxRetryTimeMs = nonNegativeNumber(options.maxRetryTimeMs, DEFAULT_MAX_RETRY_TIME_MS, 'maxRetryTimeMs');
    this.autoIdempotencyKey = options.autoIdempotencyKey ?? true;
    this.#defaultHeaders = { ...(options.defaultHeaders ?? {}) };
  }

  /** Never shows the key in `console.log(client)` / `util.inspect`. */
  [Symbol.for('nodejs.util.inspect.custom')](): string {
    return `HttpClient { baseUrl: '${this.baseUrl}', apiKey: '[REDACTED]' }`;
  }

  toJSON(): Record<string, unknown> {
    return { baseUrl: this.baseUrl, timeoutMs: this.timeoutMs, maxRetries: this.maxRetries };
  }

  buildUrl(path: string, query?: Record<string, QueryValue>): string {
    let url = `${this.baseUrl}${path}`;
    if (query) {
      const search = new URLSearchParams();
      for (const [key, value] of Object.entries(query)) {
        if (value === undefined || value === null) continue;
        search.append(key, queryValue(key, value));
      }
      const qs = search.toString();
      if (qs) url += `?${qs}`;
    }
    return url;
  }

  /**
   * Request headers in a fixed precedence: `defaultHeaders`, then per-request `headers`, then the headers
   * the SDK owns (they always win, whatever the letter case of a user-supplied duplicate).
   */
  buildHeaders(method: HttpMethod, hasBody: boolean, options: RequestOptions = {}): Headers {
    const headers = new Headers();
    let headerKey: string | undefined;
    const merge = (source: Record<string, string> | undefined, perRequest: boolean): void => {
      for (const [name, value] of Object.entries(source ?? {})) {
        const lower = name.toLowerCase();
        if (lower === 'idempotency-key') {
          if (perRequest) headerKey = value;
          continue;
        }
        if (SDK_OWNED_HEADERS.has(lower)) continue;
        headers.set(name, value);
      }
    };
    merge(this.#defaultHeaders, false);
    merge(options.headers, true);
    headers.set('Accept', 'application/json');
    headers.set('User-Agent', `atrapa-node/${VERSION}`);
    headers.set('Authorization', `Bearer ${this.#apiKey}`);
    if (hasBody) headers.set('Content-Type', 'application/json');
    if (method === 'POST') {
      // One key for every attempt of this call. The SDK retries a POST only on answers that mean "not executed"
      // and on transport failures (see POST_RETRY_STATUSES), never on a plain 500.
      const key = options.idempotencyKey ?? headerKey ?? (this.autoIdempotencyKey ? randomUUID() : undefined);
      if (key !== undefined) headers.set('Idempotency-Key', key);
    }
    return headers;
  }

  async request<T>(req: ApiRequest, options: RequestOptions = {}): Promise<ApiResponse<T>> {
    const url = this.buildUrl(req.path, req.query);
    const body = req.body === undefined ? undefined : JSON.stringify(req.body);
    const headers = this.buildHeaders(req.method, body !== undefined, options);
    // Transport failures: repeating is safe for idempotent methods and for a POST that carries an Idempotency-Key
    // (the key is locked while the first attempt runs; a finished one is replayed). A POST without a key is
    // retried only when the API certainly did not run it (429).
    const hasKey = headers.has('idempotency-key');
    const repeatable = IDEMPOTENT_METHODS.has(req.method) || hasKey;
    const maxRetries = retryCount(options.maxRetries, this.maxRetries);
    const timeoutMs = nonNegativeNumber(options.timeoutMs, this.timeoutMs, 'timeoutMs');
    // The call's retry budget (maxRetryTimeMs) is used by every sleep between attempts and, once the API has
    // answered 409 request_in_progress, also by the time every later attempt takes: the wait for a request
    // in progress is bounded in wall-clock time, not only by the sum of its sleeps. Same rule as the Python SDK.
    let usedMs = 0;
    let inProgressSeen = false;
    // Retries counted against maxRetries. The waits for a 409 request_in_progress are not counted.
    let retries = 0;

    for (let attempt = 0; ; attempt += 1) {
      // A cancelled call never (re)starts a request.
      if (options.signal?.aborted) throw abortReason(options.signal);
      const startedAt = this.now();
      /** Count this attempt's time once a request_in_progress answer was seen; what is left of the budget. */
      const remaining = (): number => {
        if (inProgressSeen) usedMs += wholeMicroseconds(Math.max(0, this.now() - startedAt));
        return this.maxRetryTimeMs - usedMs;
      };
      let response: Response;
      let text: string | undefined;
      try {
        // Headers AND body: the timeout and the caller's signal cover the whole attempt (a body that
        // trickles in after the headers cannot outlive timeoutMs). A body that fails or times out is a failed
        // attempt like a lost response: retried under the same rules.
        ({ response, text } = await this.#attempt(url, req.method, headers, body, timeoutMs, options.signal, req.acceptRedirect));
      } catch (err) {
        // Cancelled by the caller: throw the caller's abort reason, never the transport error itself (a custom
        // fetch may put the request headers, Authorization included, into its message).
        if (options.signal?.aborted) throw abortReason(options.signal);
        const error =
          err instanceof APITimeoutError
            ? err
            : new APIConnectionError(`Request to the Atrapa API failed: ${describeFailure(err, this.#apiKey)}`);
        const remainingMs = remaining();
        if (retries >= maxRetries || remainingMs <= 0 || !repeatable) throw error;
        const delay = Math.min(this.#backoffMs(attempt), remainingMs);
        retries += 1;
        usedMs += delay;
        await this.sleep(delay, options.signal);
        continue;
      }
      const remainingMs = remaining();
      const canRetry = retries < maxRetries && remainingMs > 0;

      const isRedirect = response.status >= 300 && response.status < 400;
      if (response.ok || (req.acceptRedirect && isRedirect)) {
        const data = (isRedirect ? undefined : this.#parseBody(response, text ?? '')) as T;
        return { status: response.status, headers: response.headers, data };
      }

      // A redirect that was not asked for is an error (never followed): its body is parsed like any other.
      const errorBody = this.#parseBody(response, text ?? '');
      const error = errorFromResponse(response.status, response.headers, errorBody);
      const nextDelay = (): number => {
        const retryAfter = parseRetryAfter(response.headers.get('retry-after'));
        return Math.min(retryAfter !== undefined ? retryAfter * 1000 : this.#backoffMs(attempt), remainingMs);
      };
      if (hasKey && response.status === 409 && error.code === 'request_in_progress') {
        // The first request with this key still runs (up to 30 s; its lock lasts 120 s). Keep asking with the
        // SAME key, honouring Retry-After, whatever maxRetries allows, until the budget is used (sleeps and, from this
        // first answer on, attempt time). A new key could run the write twice. maxRetries 0 means the caller
        // opted out: no wait. Each wait is at least MIN_IN_PROGRESS_WAIT_MS (Retry-After 0, a past date or a
        // fraction cannot turn the wait into a flood); with less than that left, the wait ends here.
        inProgressSeen = true;
        if (maxRetries > 0 && remainingMs >= MIN_IN_PROGRESS_WAIT_MS) {
          const delay = Math.max(nextDelay(), MIN_IN_PROGRESS_WAIT_MS);
          usedMs += delay;
          await this.sleep(delay, options.signal);
          continue;
        }
        throw inProgressError(error, usedMs, maxRetries === 0);
      }
      const replayed = isReplayed(response.headers);
      if (canRetry && shouldRetryResponse(req.method, hasKey, response.status, error.code, response.headers.has('retry-after'), replayed)) {
        const delay = nextDelay();
        retries += 1;
        usedMs += delay;
        await this.sleep(delay, options.signal);
        continue;
      }
      throw error;
    }
  }

  async #attempt(
    url: string,
    method: HttpMethod,
    headers: Headers,
    body: string | undefined,
    timeoutMs: number,
    signal: AbortSignal | undefined,
    acceptRedirect: boolean | undefined,
  ): Promise<{ response: Response; text: string | undefined }> {
    const controller = new AbortController();
    const timeoutReason = new APITimeoutError(`Request to the Atrapa API timed out after ${timeoutMs} ms.`);
    const timer = setTimeout(() => {
      controller.abort(timeoutReason);
    }, timeoutMs);
    const onAbort = (): void => {
      if (signal) controller.abort(abortReason(signal));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    let response: Response | undefined;
    try {
      // Redirects are never followed: the API key must not travel to another host.
      const init: RequestInit = { method, headers, signal: controller.signal, redirect: 'manual' };
      if (body !== undefined) init.body = body;
      // Also settle on abort when a custom fetch (or its body stream) ignores the signal.
      const aborted = new Promise<never>((_resolve, reject) => {
        controller.signal.addEventListener(
          'abort',
          () => {
            reject(controller.signal.reason as Error);
          },
          { once: true },
        );
      });
      response = await Promise.race([this.#fetch(url, init), aborted]);
      if (acceptRedirect && response.status >= 300 && response.status < 400) {
        // Only the Location header is used: release the body without waiting for it.
        response.body?.cancel().catch(() => undefined);
        return { response, text: undefined };
      }
      // The timer and the caller's signal stay armed until the whole body has arrived.
      const text = await Promise.race([response.text(), aborted]);
      return { response, text };
    } catch (err) {
      // Stop a body that is still streaming. A stream locked by text() refuses (rejected promise, ignored):
      // then fetch's own abort, or the abandoned read, releases it.
      response?.body?.cancel().catch(() => undefined);
      if (controller.signal.reason === timeoutReason) throw timeoutReason;
      throw err;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  #parseBody(response: Response, text: string): unknown {
    if (text === '') return undefined;
    const type = response.headers.get('content-type') ?? '';
    if (type.includes('json') || /^[[{]/.test(text.trim())) {
      try {
        return JSON.parse(text) as unknown;
      } catch {
        if (response.ok) {
          throw new AtrapaError('The Atrapa API returned invalid JSON.', {
            status: response.status,
            headers: response.headers,
            requestId: response.headers.get('x-request-id') ?? undefined,
            raw: text,
          });
        }
      }
    }
    return text;
  }

  #backoffMs(attempt: number): number {
    // The exponent is capped: no attempt count can overflow (2 ** 1024 is Infinity here, an OverflowError in
    // Python); the result is the same as the uncapped formula.
    const base = Math.min(MAX_RETRY_DELAY_MS, INITIAL_RETRY_DELAY_MS * 2 ** Math.min(attempt, MAX_BACKOFF_EXPONENT));
    return base * (1 - MAX_JITTER_FRACTION * this.random());
  }
}
