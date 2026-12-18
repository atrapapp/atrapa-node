import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { VECTORS_DIR } from '../scripts/layout.mjs';
import { Atrapa, type ClientOptions } from '../src/index.js';

export const HERE = dirname(fileURLToPath(import.meta.url));
export { VECTORS_DIR };
export const TEST_BASE_URL = 'https://vualapp.test/atrapapp/api/v1';
export const SERVER_URL = 'https://vualapp.test/atrapapp/api';

export function readJson(path: string): any {
  return JSON.parse(readFileSync(path, 'utf8'));
}

export const requestVectors = readJson(join(VECTORS_DIR, 'requests.json'));
export const signatureVectors = readJson(join(VECTORS_DIR, 'signature.json'));
export const clientVectors = readJson(join(VECTORS_DIR, 'client.json'));
export const TEST_KEY: string = requestVectors.api_key;

export interface RecordedCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | undefined;
  redirect: RequestRedirect | undefined;
  signal: AbortSignal | undefined;
}

export type Reply = Response | Error | ((call: RecordedCall) => Response | Error | Promise<Response | Error>);

/** A fetch that records each call and answers from `replies` in order (the last reply repeats). */
export function mockFetch(...replies: Reply[]) {
  const calls: RecordedCall[] = [];
  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((v, k) => {
      headers[k] = v;
    });
    const call: RecordedCall = {
      url,
      method: init.method ?? 'GET',
      headers,
      body: typeof init.body === 'string' ? init.body : undefined,
      redirect: init.redirect,
      signal: init.signal ?? undefined,
    };
    calls.push(call);
    const reply = replies[Math.min(calls.length - 1, replies.length - 1)]!;
    const out = typeof reply === 'function' ? await reply(call) : reply;
    if (out instanceof Error) throw out;
    return out.clone();
  };
  return { fetch, calls };
}

export function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'x-request-id': 'req_test00000001', ...headers },
  });
}

export function apiError(status: number, type: string, code: string, extra: Record<string, string> = {}, headers: Record<string, string> = {}) {
  return json(status, { error: { type, code, message: `${code} message`, request_id: 'req_err000000001', ...extra } }, headers);
}

export const emptyList = { object: 'list', data: [], has_more: false, next_cursor: null };

export function client(fetch: ClientOptions['fetch'], options: Partial<ClientOptions> = {}): Atrapa {
  const c = new Atrapa({ apiKey: TEST_KEY, baseUrl: TEST_BASE_URL, fetch, ...options });
  c._http.random = () => 0; // deterministic backoff: no jitter
  c._http.now = () => 0; // deterministic budget: attempts take no time on the clock
  return c;
}

/** Resolve a dotted SDK method (e.g. `users.destinations.list`) on a client. */
export function resolveMethod(c: Atrapa, dotted: string): (...args: unknown[]) => unknown {
  const parts = dotted.split('.');
  let target: any = c;
  for (const p of parts.slice(0, -1)) target = target[p];
  const fn = target[parts.at(-1)!];
  if (typeof fn !== 'function') throw new Error(`no method ${dotted}`);
  return fn.bind(target);
}
