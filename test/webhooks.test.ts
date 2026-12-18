import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createValidator } from '../scripts/openapi-ajv.mjs';
import { loadSpec } from '../scripts/public-spec.mjs';
import { type AtrapaEvent, constructEvent, SignatureVerificationError, ValidationError, verifyEventSignature } from '../src/index.js';
import { requestVectors, signatureVectors } from './helpers.js';

interface SigCase {
  name: string;
  secret: string;
  payload: string;
  payload_base64: string;
  header: string;
  now: number;
  tolerance: number;
  expected: boolean;
  failure: string | null;
}

/** constructEvent's outcome: 'ok' or the SignatureVerificationError code. */
function outcome(p: Parameters<typeof constructEvent>[0]): string | null {
  try {
    constructEvent(p);
    return null;
  } catch (e) {
    expect(e).toBeInstanceOf(SignatureVerificationError);
    return (e as SignatureVerificationError).code ?? 'no code';
  }
}

const cases = signatureVectors.cases as SigCase[];
const spec = loadSpec();
const validator = createValidator(spec);
const SECRET = 'atrsec_unit_test_secret_not_real_000000000000000';

function sign(payload: string, t: number, secret = SECRET): string {
  return `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${payload}`).digest('hex')}`;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('shared signature vectors (generated with the Atrapa API\'s own signing code)', () => {
  it('cover valid, wrong secret, tampered body, stale, malformed and multiple signatures', () => {
    const names = cases.map((c) => c.name);
    for (const n of ['valid', 'wrong_secret', 'tampered_body', 'stale_timestamp', 'malformed_garbage', 'multiple_signatures_one_valid']) {
      expect(names).toContain(n);
    }
    expect(cases.some((c) => c.expected) && cases.some((c) => !c.expected)).toBe(true);
  });

  it.each(cases.map((c) => [c.name, c] as const))('%s (string, Buffer and Uint8Array payloads)', (_n, c) => {
    const base = { header: c.header, secret: c.secret, nowSeconds: c.now, toleranceSeconds: c.tolerance };
    const bytes = Buffer.from(c.payload_base64, 'base64');
    expect(bytes.toString('utf8')).toBe(c.payload);
    expect(verifyEventSignature({ ...base, payload: c.payload })).toBe(c.expected);
    expect(verifyEventSignature({ ...base, payload: bytes })).toBe(c.expected);
    expect(verifyEventSignature({ ...base, payload: new Uint8Array(bytes) })).toBe(c.expected);
    if (c.expected) expect(constructEvent({ ...base, payload: c.payload }).object).toBe('event');
    else expect(() => constructEvent({ ...base, payload: c.payload })).toThrow(SignatureVerificationError);
    // Same failure code as the Python SDK.
    expect(outcome({ ...base, payload: bytes })).toBe(c.failure);
  });

  // Strings holding surrogates that are not a valid pair: the normal answer (true / mismatch), never another error.
  const stringCases = signatureVectors.string_payload_cases as {
    name: string;
    secret_pieces: (string | number)[];
    payload_pieces: (string | number)[];
    payload_base64: string;
    header: string;
    now: number;
    tolerance: number;
    expected: boolean;
    failure: string | null;
  }[];
  const fromPieces = (pieces: (string | number)[]): string => pieces.map((p) => (typeof p === 'number' ? String.fromCharCode(p) : p)).join('');
  it.each(stringCases.map((c) => [c.name, c] as const))('string payload with surrogates: %s', (_n, c) => {
    const base = { header: c.header, secret: fromPieces(c.secret_pieces), nowSeconds: c.now, toleranceSeconds: c.tolerance };
    const payload = fromPieces(c.payload_pieces);
    expect(verifyEventSignature({ ...base, payload })).toBe(c.expected);
    expect(verifyEventSignature({ ...base, payload: Buffer.from(c.payload_base64, 'base64') })).toBe(c.expected);
    expect(outcome({ ...base, payload })).toBe(c.failure);
  });

  const constructCases = signatureVectors.construct_cases as { name: string; secret: string; payload_base64: string; header: string; now: number; failure: string | null }[];
  it.each(constructCases.map((c) => [c.name, c] as const))('constructEvent structural check: %s', (_n, c) => {
    const bytes = Buffer.from(c.payload_base64, 'base64');
    expect(verifyEventSignature({ payload: bytes, header: c.header, secret: c.secret, nowSeconds: c.now })).toBe(true);
    expect(outcome({ payload: bytes, header: c.header, secret: c.secret, nowSeconds: c.now })).toBe(c.failure);
  });

  const toleranceCases = signatureVectors.tolerance_cases as { tolerance: number | string; valid: boolean }[];
  it.each(toleranceCases.map((c) => [String(c.tolerance), c] as const))('toleranceSeconds %s', (_n, c) => {
    const valid = cases.find((x) => x.name === 'valid')!;
    const toleranceSeconds = typeof c.tolerance === 'string' ? Number(c.tolerance) : c.tolerance;
    const p = { payload: valid.payload, header: valid.header, secret: valid.secret, nowSeconds: valid.now, toleranceSeconds };
    if (c.valid) {
      expect(verifyEventSignature(p)).toBe(true);
    } else {
      for (const f of [() => verifyEventSignature(p), () => constructEvent(p)]) {
        let err: unknown;
        try {
          f();
        } catch (e) {
          err = e;
        }
        expect(err).toBeInstanceOf(ValidationError);
        expect((err as ValidationError).code).toBe('invalid_tolerance');
      }
    }
  });
});

describe('nowSeconds must be finite', () => {
  const nowCases = signatureVectors.now_cases as { now: number | string; valid: boolean }[];
  it.each(nowCases.map((c) => [String(c.now), c] as const))('nowSeconds %s', (_n, c) => {
    const valid = cases.find((x) => x.name === 'valid')!;
    const nowSeconds = typeof c.now === 'string' ? Number(c.now) : c.now;
    // Signature valid; a NaN / Infinity "now" used to pass every staleness test (NaN > x is false).
    const p = { payload: valid.payload, header: valid.header, secret: valid.secret, nowSeconds };
    if (c.valid) {
      expect(verifyEventSignature(p)).toBe(true);
      return;
    }
    // Also with a timestamp years old: must throw, never return true.
    const stale = { ...p, header: sign(valid.payload, 1_000_000_000, valid.secret) };
    for (const f of [() => verifyEventSignature(p), () => constructEvent(p), () => verifyEventSignature(stale)]) {
      let err: unknown;
      try {
        f();
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(ValidationError);
      expect((err as ValidationError).code).toBe('invalid_now');
      expect((err as ValidationError).param).toBe('nowSeconds');
    }
  });

  it('refuses a non-number nowSeconds', () => {
    const valid = cases.find((x) => x.name === 'valid')!;
    const p = { payload: valid.payload, header: valid.header, secret: valid.secret, nowSeconds: '1765792800' as unknown as number };
    expect(() => verifyEventSignature(p)).toThrow(ValidationError);
  });
});

describe('verifyEventSignature / constructEvent', () => {
  const valid = cases.find((c) => c.name === 'valid')!;
  const base = { payload: valid.payload, header: valid.header, secret: valid.secret };

  it('defaults to a 300 s tolerance against the current clock', () => {
    vi.useFakeTimers();
    vi.setSystemTime(valid.now * 1000 + 300_000);
    expect(verifyEventSignature(base)).toBe(true);
    vi.setSystemTime(valid.now * 1000 + 301_000);
    expect(verifyEventSignature(base)).toBe(false);
  });

  it('constructEvent reports why verification failed (error.code)', () => {
    const code = (p: Parameters<typeof constructEvent>[0]) => {
      try {
        constructEvent(p);
        return 'ok';
      } catch (e) {
        expect(e).toBeInstanceOf(SignatureVerificationError);
        return (e as SignatureVerificationError).code;
      }
    };
    expect(code({ ...base, nowSeconds: valid.now })).toBe('ok');
    expect(code({ ...base, header: undefined, nowSeconds: valid.now })).toBe('no_header');
    expect(code({ ...base, header: '', nowSeconds: valid.now })).toBe('no_header');
    expect(code({ ...base, header: 'garbage', nowSeconds: valid.now })).toBe('malformed');
    expect(code({ ...base, nowSeconds: valid.now + 301 })).toBe('stale');
    expect(code({ ...base, secret: 'atrsec_other', nowSeconds: valid.now })).toBe('mismatch');
    const notJson = 'not json';
    expect(code({ payload: notJson, header: sign(notJson, 100), secret: SECRET, nowSeconds: 100 })).toBe('invalid_payload');
    const notEvent = JSON.stringify({ object: 'invoice' });
    expect(code({ payload: notEvent, header: sign(notEvent, 100), secret: SECRET, nowSeconds: 100 })).toBe('invalid_payload');
    expect(code({ payload: 'null', header: sign('null', 100), secret: SECRET, nowSeconds: 100 })).toBe('invalid_payload');
  });

  it('accepts a header given as an array (duplicated header lines)', () => {
    const [t, v1] = valid.header.split(',');
    expect(verifyEventSignature({ ...base, header: [t!, v1!], nowSeconds: valid.now })).toBe(true);
    expect(verifyEventSignature({ ...base, header: [], nowSeconds: valid.now })).toBe(false);
    expect(verifyEventSignature({ ...base, header: null, nowSeconds: valid.now })).toBe(false);
  });

  it('refuses parsed JSON and an empty secret with a clear TypeError', () => {
    const parsed = JSON.parse(valid.payload) as unknown;
    expect(() => verifyEventSignature({ ...base, payload: parsed as string })).toThrow(/raw request body/);
    expect(() => verifyEventSignature({ ...base, secret: '' })).toThrow(/secret/);
    expect(() => constructEvent({ ...base, payload: parsed as string })).toThrow(TypeError);
  });

  it('constructEvent parses Buffer payloads (UTF-8)', () => {
    const uni = cases.find((c) => c.name === 'unicode_body')!;
    const ev = constructEvent({ payload: Buffer.from(uni.payload, 'utf8'), header: uni.header, secret: uni.secret, nowSeconds: uni.now });
    expect(ev.type === 'event.test' && ev.data.message).toContain('Café');
  });
});

describe('typed events: one example per webhook of openapi.json', () => {
  const ops = requestVectors.operations as { operation_id: string; response: { body: any } }[];
  const conn = ops.find((o) => o.operation_id === 'getConnection')!.response.body;
  const inv = ops.find((o) => o.operation_id === 'getInvoice')!.response.body;
  const env = (type: string, data: unknown, user_id: string | null = conn.user_id) => ({
    id: 'evt_0123456789abcdef0123456789abcdef',
    object: 'event',
    type,
    api_version: '2026-12-15',
    created_at: '2026-12-15T10:00:00Z',
    user_id,
    data,
  });
  const examples: Record<string, unknown> = {
    'connection.connected': env('connection.connected', { connection: conn }),
    'connection.disconnected': env('connection.disconnected', { connection: { ...conn, status: 'needs_reconnect' } }),
    'connection.sync_completed': env('connection.sync_completed', { connection: conn, initial: true }),
    'invoice.extracted': env('invoice.extracted', { invoice: { ...inv, details_status: 'pending', details: null } }),
    'invoice.details_ready': env('invoice.details_ready', { invoice: inv }),
    'usage.limit_reached': env('usage.limit_reached', { month: '2026-12', invoices: 100, free_allowance: 100, sync_blocked: true }, null),
    'event.test': env('event.test', { message: 'This is a test event from Atrapa.' }, null),
  };

  it('connection.sync_completed: a later sync (initial false) and an event from before `initial` existed both validate', () => {
    const ref = spec.webhooks['connection.sync_completed'].post.requestBody.content['application/json'].schema.$ref as string;
    for (const data of [{ connection: conn, initial: false }, { connection: conn }]) {
      const example = env('connection.sync_completed', data);
      validator.validateRef(ref, example, 'connection.sync_completed');
      const payload = JSON.stringify(example);
      const event = constructEvent({ payload, header: sign(payload, 1_000), secret: SECRET, nowSeconds: 1_000 });
      if (event.type !== 'connection.sync_completed') throw new Error('narrowing');
      expect(event.data.initial).toBe(data.initial);
    }
  });

  it('the examples cover exactly the webhooks and the EventType enum of openapi.json', () => {
    expect(Object.keys(examples).sort()).toEqual(Object.keys(spec.webhooks).sort());
    expect(Object.keys(examples).sort()).toEqual([...spec.components.schemas.EventType.enum].sort());
  });

  it.each(Object.entries(examples))('%s validates against its schema and round-trips through constructEvent', (type, example) => {
    const ref = spec.webhooks[type].post.requestBody.content['application/json'].schema.$ref as string;
    validator.validateRef(ref, example, type);
    const payload = JSON.stringify(example);
    const event: AtrapaEvent = constructEvent({ payload, header: sign(payload, 1_000), secret: SECRET, nowSeconds: 1_000 });
    expect(event).toEqual(example);
    switch (event.type) {
      case 'connection.connected':
      case 'connection.disconnected':
        expect(event.data.connection.id).toMatch(/^conn_/);
        break;
      case 'connection.sync_completed':
        expect(event.data.connection.id).toMatch(/^conn_/);
        expect(event.data.initial).toBe(true);
        break;
      case 'invoice.extracted':
      case 'invoice.details_ready':
        expect(event.data.invoice.id).toMatch(/^inv_/);
        break;
      case 'usage.limit_reached':
        expect(event.data.sync_blocked).toBe(true);
        break;
      case 'event.test':
        expect(event.data.message).toMatch(/test/);
        break;
    }
  });
});
