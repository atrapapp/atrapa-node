// Event signature verification. Mirrors the Atrapa API's own verification; the shared vectors in
// test-vectors/signature.json are produced by the API's own implementation and also pin the
// failure code of every case, which the Python SDK must report identically.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { SignatureVerificationError, ValidationError } from './errors.js';
import type { Event } from './types.js';

export const SIGNATURE_HEADER = 'Atrapa-Signature';
export const DEFAULT_TOLERANCE_SECONDS = 300;

/** Raw request body exactly as received: a string, a Buffer or any Uint8Array. Never parsed JSON. */
export type RawPayload = string | Uint8Array;

export interface VerifyEventSignatureParams {
  /** The raw request body (string or bytes), before any JSON parsing. */
  payload: RawPayload;
  /** Value of the `Atrapa-Signature` header (`t=<unix seconds>,v1=<hex>[,v1=<hex>…]`). */
  header: string | string[] | null | undefined;
  /** The subscription's signing secret (`atrsec_…`). */
  secret: string;
  /**
   * Maximum distance between the signature timestamp and now, in seconds, in either direction. Default 300.
   * Must be a finite number >= 0. `0` does not disable the check: it means "the same second only".
   */
  toleranceSeconds?: number;
  /**
   * Current time in unix seconds (tests). Default: now. Fractions are floored. Must be a finite number:
   * `NaN` or `±Infinity` would silently disable the staleness check, so it throws `ValidationError` (`invalid_now`).
   */
  nowSeconds?: number;
}

/** Why a signature was refused (`SignatureVerificationError.code`). Identical in the Python SDK. */
export type SignatureFailure = 'no_header' | 'malformed' | 'stale' | 'mismatch';

interface ParsedHeader {
  timestamp: number;
  signatures: string[];
}

function assertRawPayload(payload: unknown): asserts payload is RawPayload {
  if (typeof payload !== 'string' && !(payload instanceof Uint8Array)) {
    throw new TypeError(
      'Atrapa event verification needs the raw request body (string or Buffer), not parsed JSON. ' +
        'Use e.g. express.raw({ type: "application/json" }) for this route.',
    );
  }
}

function headerValue(header: string | string[] | null | undefined): string | undefined {
  if (Array.isArray(header)) return header.length > 0 ? header.join(',') : undefined;
  return header ?? undefined;
}

/**
 * Same parsing rules as the Atrapa API: `t` = 1–12 ASCII digits (the last valid one wins), `v1` = 64
 * lowercase hex; parts without `=` and unknown keys are ignored.
 */
function parseHeader(header: string): ParsedHeader | undefined {
  let timestamp: number | undefined;
  const signatures: string[] = [];
  for (const part of header.split(',')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    // String.prototype.trim, exactly as the Atrapa API (the Python SDK strips the same character set).
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (key === 't' && /^[0-9]{1,12}$/.test(value)) timestamp = Number(value);
    else if (key === 'v1' && /^[0-9a-f]{64}$/.test(value)) signatures.push(value);
  }
  if (timestamp === undefined || signatures.length === 0) return undefined;
  return { timestamp, signatures };
}

function expectedSignature(secret: string, timestamp: number, payload: RawPayload): string {
  const mac = createHmac('sha256', secret).update(`${timestamp}.`, 'utf8');
  if (typeof payload === 'string') mac.update(payload, 'utf8');
  else mac.update(payload);
  return mac.digest('hex');
}

function constantTimeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ab.length !== bb.length) {
    timingSafeEqual(ab, ab);
    return false;
  }
  return timingSafeEqual(ab, bb);
}

function checkTolerance(value: unknown): number {
  if (value === undefined) return DEFAULT_TOLERANCE_SECONDS;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new ValidationError('Invalid toleranceSeconds: expected a finite number >= 0.', {
      code: 'invalid_tolerance',
      param: 'toleranceSeconds',
    });
  }
  return value;
}

function checkNow(value: unknown): number {
  if (value === undefined) return Math.floor(Date.now() / 1000);
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new ValidationError('Invalid nowSeconds: expected a finite number of unix seconds.', {
      code: 'invalid_now',
      param: 'nowSeconds',
    });
  }
  return Math.floor(value);
}

function check(params: VerifyEventSignatureParams): SignatureFailure | null {
  assertRawPayload(params.payload);
  if (typeof params.secret !== 'string' || params.secret.length === 0) {
    throw new TypeError('Atrapa event verification needs the subscription secret (atrsec_…).');
  }
  const tolerance = checkTolerance(params.toleranceSeconds);
  const now = checkNow(params.nowSeconds);
  const raw = headerValue(params.header);
  if (raw === undefined || raw.trim() === '') return 'no_header';
  const parsed = parseHeader(raw);
  if (!parsed) return 'malformed';
  if (Math.abs(now - parsed.timestamp) > tolerance) return 'stale';
  const expected = expectedSignature(params.secret, parsed.timestamp, params.payload);
  let ok = false;
  // Compare every candidate (no early exit) so timing does not reveal which one matched.
  for (const sig of parsed.signatures) ok = constantTimeEqual(sig, expected) || ok;
  return ok ? null : 'mismatch';
}

/**
 * True when `header` is a valid `Atrapa-Signature` for `payload` under `secret` and its timestamp is
 * within `toleranceSeconds` of now. Several `v1=` values (secret rotation) are accepted when any matches.
 * Throws `TypeError` when `payload` is not a raw body (string/bytes) or `secret` is empty, and
 * `ValidationError` when `toleranceSeconds` is not a finite number >= 0 (`invalid_tolerance`) or `nowSeconds` is
 * not a finite number (`invalid_now`).
 */
export function verifyEventSignature(params: VerifyEventSignatureParams): boolean {
  return check(params) === null;
}

const FAILURE_MESSAGES: Record<SignatureFailure, string> = {
  no_header: 'Missing Atrapa-Signature header.',
  malformed: 'Malformed Atrapa-Signature header (expected t=<unix seconds>,v1=<hex>).',
  stale: 'Atrapa-Signature timestamp is outside the tolerance window (possible replay).',
  mismatch: 'No signature in Atrapa-Signature matches the payload and secret.',
};

function invalidPayload(): SignatureVerificationError {
  return new SignatureVerificationError('The signed payload is not an Atrapa event.', { code: 'invalid_payload' });
}

/**
 * Verify the signature, then parse the body into a typed event (a union discriminated on `type`).
 * Throws `SignatureVerificationError` (code `no_header` | `malformed` | `stale` | `mismatch` |
 * `invalid_payload`) when it cannot be trusted; `invalid_payload` means the body is not UTF-8 JSON
 * of an object with `object: "event"`, a string `id` and a string `type`.
 * Events are delivered at least once: de-duplicate on `event.id`.
 */
export function constructEvent(params: VerifyEventSignatureParams): Event {
  const failure = check(params);
  if (failure) throw new SignatureVerificationError(FAILURE_MESSAGES[failure], { code: failure });
  let event: unknown;
  try {
    const text =
      typeof params.payload === 'string'
        ? params.payload
        : new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(params.payload);
    event = JSON.parse(text);
  } catch {
    throw invalidPayload();
  }
  if (!event || typeof event !== 'object' || Array.isArray(event)) throw invalidPayload();
  const e = event as { object?: unknown; id?: unknown; type?: unknown };
  if (e.object !== 'event' || typeof e.id !== 'string' || typeof e.type !== 'string') throw invalidPayload();
  return event as Event;
}
