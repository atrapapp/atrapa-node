import { inspect } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Atrapa, AtrapaError, DEFAULT_BASE_URL, ValidationError, VERSION } from '../src/index.js';
import { client, emptyList, HERE, json, mockFetch, readJson, TEST_KEY } from './helpers.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('client construction', () => {
  it('VERSION matches package.json and the User-Agent uses it', async () => {
    expect(VERSION).toBe(readJson(`${HERE}/../package.json`).version);
    const { fetch, calls } = mockFetch(json(200, emptyList));
    await client(fetch).users.list();
    expect(calls[0]!.headers['user-agent']).toBe(`atrapa-node/${VERSION}`);
  });

  it('defaults to the production base URL and strips trailing slashes', async () => {
    const { fetch, calls } = mockFetch(json(200, emptyList));
    const c = new Atrapa({ apiKey: TEST_KEY, fetch });
    expect(c.baseUrl).toBe(DEFAULT_BASE_URL);
    expect(DEFAULT_BASE_URL).toBe('https://vualapp.com/atrapapp/api/v1');
    await c.users.list();
    expect(calls[0]!.url).toBe('https://vualapp.com/atrapapp/api/v1/users');
    expect(new Atrapa({ apiKey: TEST_KEY, fetch, baseUrl: 'https://x.test/api/v1///' }).baseUrl).toBe('https://x.test/api/v1');
  });

  it('requires an API key, falling back to ATRAPA_API_KEY', async () => {
    vi.stubEnv('ATRAPA_API_KEY', '');
    expect(() => new Atrapa({ fetch: async () => json(200, {}) })).toThrow(/Missing API key/);
    vi.stubEnv('ATRAPA_API_KEY', TEST_KEY);
    const { fetch, calls } = mockFetch(json(200, emptyList));
    await new Atrapa({ fetch }).users.list();
    expect(calls[0]!.headers.authorization).toBe(`Bearer ${TEST_KEY}`);
  });

  it('refuses to run in a browser unless dangerouslyAllowBrowser is set', () => {
    vi.stubGlobal('window', {});
    vi.stubGlobal('document', {});
    expect(() => new Atrapa({ apiKey: TEST_KEY, fetch: async () => json(200, {}) })).toThrow(AtrapaError);
    expect(() => new Atrapa({ apiKey: TEST_KEY, fetch: async () => json(200, {}) })).toThrow(/server-side only/);
    expect(() => new Atrapa({ apiKey: TEST_KEY, fetch: async () => json(200, {}), dangerouslyAllowBrowser: true })).not.toThrow();
  });

  it('fails clearly when there is no fetch', () => {
    vi.stubGlobal('fetch', undefined);
    expect(() => new Atrapa({ apiKey: TEST_KEY })).toThrow(/No global fetch/);
  });

  it('uses the global fetch by default', async () => {
    const { fetch, calls } = mockFetch(json(200, emptyList));
    vi.stubGlobal('fetch', fetch);
    await new Atrapa({ apiKey: TEST_KEY }).users.list();
    expect(calls).toHaveLength(1);
  });

  it('never exposes the API key through inspect, JSON or errors', async () => {
    const { fetch } = mockFetch(json(401, { error: { type: 'authentication_error', code: 'invalid_api_key', message: 'Invalid API key.', request_id: 'req_abcdefgh' } }));
    const c = client(fetch);
    expect(inspect(c, { depth: 5, showHidden: true })).not.toContain(TEST_KEY);
    expect(JSON.stringify(c)).not.toContain(TEST_KEY);
    expect(inspect(c._http)).toContain('[REDACTED]');
    const err = await c.users.list().then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(AtrapaError);
    expect(inspect(err, { depth: 5 })).not.toContain(TEST_KEY);
    expect(JSON.stringify(err)).not.toContain(TEST_KEY);
  });

  it('sends default and per-request headers without letting them override Authorization', async () => {
    const { fetch, calls } = mockFetch(json(200, emptyList));
    const c = client(fetch, { defaultHeaders: { 'X-Team': 'a', Authorization: 'Bearer nope' } });
    await c.users.list({}, { headers: { 'X-Trace': 't1', Authorization: 'Bearer nope2' } });
    expect(calls[0]!.headers['x-team']).toBe('a');
    expect(calls[0]!.headers['x-trace']).toBe('t1');
    expect(calls[0]!.headers.authorization).toBe(`Bearer ${TEST_KEY}`);
  });

  it('adds an automatic UUID Idempotency-Key on POST, and only on POST', async () => {
    const { fetch, calls } = mockFetch(json(200, {}));
    const c = client(fetch);
    await c.users.disable('usr_00000000000000000000000000001111');
    await c.users.disable('usr_00000000000000000000000000001111');
    await c.users.get('usr_00000000000000000000000000001111');
    await c.users.delete('usr_00000000000000000000000000001111');
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    expect(calls[0]!.headers['idempotency-key']).toMatch(uuid);
    expect(calls[1]!.headers['idempotency-key']).toMatch(uuid);
    expect(calls[0]!.headers['idempotency-key']).not.toBe(calls[1]!.headers['idempotency-key']);
    expect(calls[2]!.headers['idempotency-key']).toBeUndefined();
    expect(calls[3]!.headers['idempotency-key']).toBeUndefined();
  });

  it('encodes path segments and refuses ids that could change the route (no request sent)', async () => {
    const { fetch, calls } = mockFetch(json(200, {}));
    const c = client(fetch);
    await c.users.get("it's:b");
    expect(calls[0]!.url).toBe("https://vualapp.test/atrapapp/api/v1/users/it's%3Ab");
    for (const bad of ['', '.', '..', '../admin?x=1', 'a/b']) {
      const err = (await c.users.get(bad).catch((e: unknown) => e)) as ValidationError;
      expect(err).toBeInstanceOf(ValidationError);
      expect(err.code).toBe('invalid_id');
      expect(err.param).toBe('userId');
    }
    expect(() => c.users.destinations.list('..')).toThrow(ValidationError);
    expect(calls).toHaveLength(1);
  });

  it('serialises Date query values as ISO strings and drops undefined/null', async () => {
    const { fetch, calls } = mockFetch(json(200, emptyList));
    const c = client(fetch);
    await c.invoices.list({ created_after: new Date('2026-12-01T00:00:00Z') as unknown as string, details_status: undefined as unknown as 'ready' });
    expect(calls[0]!.url).toBe('https://vualapp.test/atrapapp/api/v1/invoices?created_after=2026-12-01T00%3A00%3A00.000Z');
  });

  it('invoices.file asks for JSON and returns { url, expires_at } (what the API answers)', async () => {
    const inv = 'inv_00000000000000000000000000003333';
    const link = { url: 'https://storage.example/signed?token=t', expires_at: '2026-12-15T11:00:00Z' };
    const ok = mockFetch(json(200, link));
    await expect(client(ok.fetch).invoices.file(inv)).resolves.toEqual(link);
    expect(ok.calls).toHaveLength(1);
    expect(ok.calls[0]!.headers.accept).toBe('application/json');
    expect(ok.calls[0]!.redirect).toBe('manual');
    // A body without expires_at still yields the field (null).
    const partial = mockFetch(json(200, { url: link.url }));
    await expect(client(partial.fetch).invoices.file(inv)).resolves.toEqual({ url: link.url, expires_at: null });
    const bad = mockFetch(json(200, { nope: true }));
    const err = (await client(bad.fetch).invoices.file(inv).catch((e: unknown) => e)) as AtrapaError;
    expect(err).toBeInstanceOf(AtrapaError);
    expect(err.message).toMatch(/url/);
    expect(err.requestId).toBe('req_test00000001');
  });

  it('invoices.file falls back to the Location of a 302 (never followed) with expires_at null', async () => {
    const inv = 'inv_00000000000000000000000000003333';
    const ok = mockFetch(new Response(null, { status: 302, headers: { location: 'https://storage.example/signed' } }));
    await expect(client(ok.fetch).invoices.file(inv)).resolves.toEqual({ url: 'https://storage.example/signed', expires_at: null });
    expect(ok.calls).toHaveLength(1);
    expect(ok.calls[0]!.redirect).toBe('manual');
    const bad = mockFetch(new Response(null, { status: 302, headers: { 'x-request-id': 'req_noloc000001' } }));
    const err = (await client(bad.fetch).invoices.file(inv).catch((e: unknown) => e)) as AtrapaError;
    expect(err).toBeInstanceOf(AtrapaError);
    expect(err.message).toMatch(/Location/);
    expect(err.requestId).toBe('req_noloc000001');
  });

  it('users.delete / connections.delete send purge=true only when asked', async () => {
    const { fetch, calls } = mockFetch(json(200, {}));
    const c = client(fetch);
    await c.users.delete('usr_00000000000000000000000000001111');
    await c.users.delete('usr_00000000000000000000000000001111', { purge: false });
    await c.users.delete('usr_00000000000000000000000000001111', { purge: true });
    await c.connections.delete('con_00000000000000000000000000002222', { purge: true }, { idempotencyKey: 'ignored' });
    expect(calls.map((x) => new URL(x.url).search)).toEqual(['', '', '?purge=true', '?purge=true']);
    expect(calls[3]!.headers['idempotency-key']).toBeUndefined();
  });
});
