export interface AtrapaErrorInit {
  status?: number | undefined;
  /** One of the `ErrorType` values, or a newer type this SDK version does not know yet. */
  type?: string | undefined;
  code?: string | undefined;
  requestId?: string | undefined;
  param?: string | undefined;
  headers?: Headers | undefined;
  raw?: unknown;
  cause?: unknown;
}

/**
 * Base class of every error the SDK throws. API errors carry the uniform error body of the API
 * (`type`, `code`, `message`, `request_id`, `param`) plus the HTTP status.
 */
export class AtrapaError extends Error {
  /** HTTP status, undefined for network errors and local errors. */
  readonly status: number | undefined;
  /** `error.type` of the response body (e.g. `not_found_error`). */
  readonly type: string | undefined;
  /** `error.code` of the response body (e.g. `resource_missing`). Stable, safe to branch on. */
  readonly code: string | undefined;
  /** `x-request-id` of the failed request (`req_…`): quote it to support. */
  readonly requestId: string | undefined;
  /** The request field or path parameter at fault, when there is one. */
  readonly param: string | undefined;
  /** Response headers, when there was a response. */
  readonly headers: Headers | undefined;
  /** Parsed response body (or raw text), when there was a response. */
  readonly raw: unknown;

  constructor(message: string, init: AtrapaErrorInit = {}) {
    super(message, init.cause === undefined ? undefined : { cause: init.cause });
    this.name = new.target.name;
    this.status = init.status;
    this.type = init.type;
    this.code = init.code;
    this.requestId = init.requestId;
    this.param = init.param;
    this.headers = init.headers;
    this.raw = init.raw;
  }
}

/** 400 `invalid_request_error`: validation_failed, invalid_cursor, return_url_not_allowed, … */
export class InvalidRequestError extends AtrapaError {}
/** 401 `authentication_error`: missing or invalid API key. */
export class AuthenticationError extends AtrapaError {}
/** 403 `permission_error`. */
export class PermissionDeniedError extends AtrapaError {}
/** 404 `not_found_error`: also returned for objects of another account. */
export class NotFoundError extends AtrapaError {}
/** 409 `conflict_error`: sync_in_progress, sync_not_allowed, user_disabled, invalid_state, limit_reached, purge_unavailable. */
export class ConflictError extends AtrapaError {}
/** 409/422 `idempotency_error`: request_in_progress, key_reuse_mismatch. */
export class IdempotencyError extends AtrapaError {}
/** 429 `rate_limit_error`. */
export class RateLimitError extends AtrapaError {
  /** Seconds from the `Retry-After` header, when present. */
  readonly retryAfter: number | undefined;
  constructor(message: string, init: AtrapaErrorInit & { retryAfter?: number | undefined } = {}) {
    super(message, init);
    this.retryAfter = init.retryAfter;
  }
}
/** Any 5xx except 503 (500, 502 `upstream_unavailable`, 504 `upstream_timeout`, …), whatever `error.type` says. */
export class APIError extends AtrapaError {}
/** Every 503 (`atrapa_disabled`, `service_unavailable`, …), whatever `error.type` says: Atrapa is off or a dependency is down. */
export class ServiceUnavailableError extends AtrapaError {}
/** The request never got a response (DNS, TCP, TLS, reset). */
export class APIConnectionError extends AtrapaError {}
/** The request did not finish within `timeoutMs`. */
export class APITimeoutError extends APIConnectionError {}
/** `constructEvent()` could not verify the `Atrapa-Signature` header. */
export class SignatureVerificationError extends AtrapaError {}
/**
 * A value was refused locally, before any request was sent: a path id (`code: 'invalid_id'`), the base URL
 * (`invalid_base_url`), the API key (`invalid_api_key`: not printable ASCII without whitespace; the message never
 * contains the key), a client option (`invalid_option`), a query value such as an invalid `Date` (`invalid_query`),
 * a signature tolerance (`invalid_tolerance`) or the `nowSeconds` of a signature check (`invalid_now`).
 * `param` names the argument at fault.
 */
export class ValidationError extends AtrapaError {}

const KEY_PATTERN = /atr_(?:live|test)_[A-Za-z0-9]+/g;
const BEARER_PATTERN = /Bearer\s+\S+/gi;

/** Remove the API key (and anything that looks like an Atrapa key or a bearer token) from a text. */
export function scrubSecrets(text: string, apiKey?: string): string {
  let out = text;
  if (apiKey) out = out.split(apiKey).join('[REDACTED]');
  return out.replace(KEY_PATTERN, '[REDACTED]').replace(BEARER_PATTERN, 'Bearer [REDACTED]');
}

export type ErrorClass = new (message: string, init?: AtrapaErrorInit) => AtrapaError;

const BY_TYPE: Record<string, ErrorClass> = {
  invalid_request_error: InvalidRequestError,
  authentication_error: AuthenticationError,
  permission_error: PermissionDeniedError,
  not_found_error: NotFoundError,
  conflict_error: ConflictError,
  idempotency_error: IdempotencyError,
  rate_limit_error: RateLimitError,
  api_error: APIError,
  service_unavailable: ServiceUnavailableError,
};

const BY_STATUS: Record<number, ErrorClass> = {
  400: InvalidRequestError,
  401: AuthenticationError,
  403: PermissionDeniedError,
  404: NotFoundError,
  409: ConflictError,
  422: IdempotencyError,
  429: RateLimitError,
};

interface ParsedErrorBody {
  type?: string | undefined;
  code?: string | undefined;
  message?: string | undefined;
  request_id?: string | undefined;
  param?: string | undefined;
}

function errorBodyOf(body: unknown): ParsedErrorBody | undefined {
  if (!body || typeof body !== 'object') return undefined;
  const inner = (body as { error?: unknown }).error;
  if (!inner || typeof inner !== 'object') return undefined;
  const e = inner as Record<string, unknown>;
  const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
  return { type: str(e.type), code: str(e.code), message: str(e.message), request_id: str(e.request_id), param: str(e.param) };
}

/** IMF-fixdate and its close variants: `[Day, ]DD Mon YYYY HH:MM:SS (GMT|UTC|±HHMM)` (RFC 9110 §5.6.7). */
const HTTP_DATE = /^(?:[A-Za-z]{3},[ \t]*)?([0-9]{1,2})[ \t]+([A-Za-z]{3})[ \t]+([0-9]{4})[ \t]+([0-9]{2}):([0-9]{2}):([0-9]{2})[ \t]+(GMT|UTC|UT|[+-][0-9]{4})$/;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** Unix milliseconds of an HTTP date, or undefined. `-0000` and `+0000` mean UTC. */
export function parseHttpDate(value: string): number | undefined {
  const m = HTTP_DATE.exec(value);
  if (!m) return undefined;
  const [, day, mon, year, hh, mm, ss, zone] = m as unknown as [string, string, string, string, string, string, string, string];
  const month = MONTHS.indexOf(mon.toLowerCase());
  if (month < 0) return undefined;
  const [d, h, mi, s] = [Number(day), Number(hh), Number(mm), Number(ss)];
  if (d < 1 || d > 31 || h > 23 || mi > 59 || s > 60) return undefined;
  let offsetMinutes = 0;
  if (zone.startsWith('+') || zone.startsWith('-')) {
    const sign = zone.startsWith('-') ? -1 : 1;
    offsetMinutes = sign * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(3, 5)));
  }
  const utc = Date.UTC(Number(year), month, d, h, mi, Math.min(s, 59));
  if (new Date(utc).getUTCDate() !== d) return undefined; // e.g. 31 Feb
  return utc - offsetMinutes * 60_000;
}

/**
 * Seconds to wait from a `Retry-After` header, or undefined: delta-seconds (ASCII digits, optional
 * fraction) or an HTTP date (a date in the past means 0). Anything else is ignored.
 */
export function parseRetryAfter(value: string | null | undefined, nowMs: number = Date.now()): number | undefined {
  if (value === null || value === undefined) return undefined;
  const trimmed = value.trim();
  if (trimmed === '') return undefined;
  if (/^[0-9]+(?:\.[0-9]+)?$/.test(trimmed)) return Number(trimmed);
  const date = parseHttpDate(trimmed);
  if (date === undefined) return undefined;
  return Math.max(0, (date - nowMs) / 1000);
}

/**
 * The error class of a non-2xx response (same rule as the Python SDK, pinned by `client.json` `error_mapping`):
 * a 5xx is classed by its status alone — 503 is `ServiceUnavailableError`, every other 5xx (including the edge's
 * 502 `upstream_unavailable` and 504 `upstream_timeout`) is `APIError`, whatever `error.type` says; below 500 a
 * known `error.type` wins, then the status, else `AtrapaError`.
 */
export function errorClassFor(status: number, type: string | undefined): ErrorClass {
  if (status === 503) return ServiceUnavailableError;
  if (status >= 500) return APIError;
  // Own keys only: a type such as "constructor" or "__proto__" must not reach Object.prototype.
  const byType = type !== undefined && Object.hasOwn(BY_TYPE, type) ? BY_TYPE[type] : undefined;
  return byType ?? (Object.hasOwn(BY_STATUS, status) ? BY_STATUS[status] : undefined) ?? AtrapaError;
}

/** Build the typed error for a non-2xx response (class: see `errorClassFor`). */
export function errorFromResponse(status: number, headers: Headers, body: unknown): AtrapaError {
  const parsed = errorBodyOf(body);
  const requestId = parsed?.request_id ?? headers.get('x-request-id') ?? undefined;
  const Cls = errorClassFor(status, parsed?.type);
  const message = parsed?.message ?? `HTTP ${status} from the Atrapa API`;
  const init: AtrapaErrorInit & { retryAfter?: number | undefined } = {
    status,
    type: parsed?.type,
    code: parsed?.code,
    requestId,
    param: parsed?.param,
    headers,
    raw: body,
  };
  if (Cls === RateLimitError) init.retryAfter = parseRetryAfter(headers.get('retry-after'));
  return new Cls(message, init);
}
