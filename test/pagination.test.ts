import { describe, expect, it } from 'vitest';
import { PageList } from '../src/index.js';
import { client, json, mockFetch } from './helpers.js';

const inv = (n: number) => ({ id: `inv_${n.toString(16).padStart(32, '0')}` });
const page = (items: number[], next: string | null) => ({ object: 'list', data: items.map(inv), has_more: next !== null, next_cursor: next });

describe('cursor pagination', () => {
  it('await → one page (raw list object), lazily requested', async () => {
    const { fetch, calls } = mockFetch(json(200, page([1, 2], 'c2')));
    const list = client(fetch).invoices.list({ limit: 2, user_id: 'self' });
    expect(list).toBeInstanceOf(PageList);
    expect(calls).toHaveLength(0);
    const first = await list;
    expect(first).toEqual(page([1, 2], 'c2'));
    expect(calls[0]!.url).toBe('https://vualapp.test/atrapapp/api/v1/invoices?limit=2&user_id=self');
    await list; // cached: no second request
    expect(calls).toHaveLength(1);
  });

  it('for await walks every item across pages, passing next_cursor and keeping the filters', async () => {
    const { fetch, calls } = mockFetch(json(200, page([1, 2], 'c2')), json(200, page([3, 4], 'c3')), json(200, page([5], null)));
    const ids: string[] = [];
    for await (const item of client(fetch).invoices.list({ limit: 2, details_status: 'ready' })) ids.push(item.id);
    expect(ids).toEqual([1, 2, 3, 4, 5].map((n) => inv(n).id));
    expect(calls.map((c) => new URL(c.url).search)).toEqual([
      '?limit=2&details_status=ready',
      '?limit=2&details_status=ready&cursor=c2',
      '?limit=2&details_status=ready&cursor=c3',
    ]);
  });

  it('starting cursor is honoured and the first page is reused when iterating after await', async () => {
    const { fetch, calls } = mockFetch(json(200, page([3], 'c3')), json(200, page([4], null)));
    const list = client(fetch).users.list({ cursor: 'c2' });
    await list;
    const ids: string[] = [];
    for await (const u of list) ids.push(u.id);
    expect(ids).toEqual([inv(3).id, inv(4).id]);
    expect(calls).toHaveLength(2);
    expect(new URL(calls[0]!.url).searchParams.get('cursor')).toBe('c2');
  });

  it('stops early when the caller breaks, and on has_more=false even with a cursor', async () => {
    const { fetch, calls } = mockFetch(json(200, page([1, 2], 'c2')), json(200, page([3], null)));
    for await (const item of client(fetch).events.list()) {
      expect(item).toBeDefined();
      break;
    }
    expect(calls).toHaveLength(1);
    const odd = mockFetch(json(200, { object: 'list', data: [inv(1)], has_more: false, next_cursor: 'ignored' }));
    const all: unknown[] = [];
    for await (const x of client(odd.fetch).connections.list()) all.push(x);
    expect(all).toHaveLength(1);
    expect(odd.calls).toHaveLength(1);
  });

  it('pages() yields whole pages; errors propagate from a later page', async () => {
    const { fetch } = mockFetch(json(200, page([1], 'c2')), json(404, { error: { type: 'not_found_error', code: 'resource_missing', message: 'gone', request_id: 'req_abcdefgh' } }));
    const pages: unknown[] = [];
    await expect(
      (async () => {
        for await (const p of client(fetch, { maxRetries: 0 }).eventSubscriptions.list().pages()) pages.push(p);
      })(),
    ).rejects.toThrow('gone');
    expect(pages).toHaveLength(1);
  });

  it('every list method of the API returns a PageList except platforms (no cursor in openapi)', async () => {
    const { fetch } = mockFetch(json(200, page([], null)));
    const c = client(fetch);
    const usr = 'usr_00000000000000000000000000001111';
    for (const l of [c.users.list(), c.users.destinations.list(usr), c.connections.list(), c.invoices.list(), c.eventSubscriptions.list(), c.events.list()]) {
      expect(l).toBeInstanceOf(PageList);
    }
    expect(c.platforms.list()).toBeInstanceOf(Promise);
  });
});

// Only a successful first page is kept (Python caches success only too).
describe('first-page memo', () => {
  it('a failed first page is asked for again on the next await; a success is then kept', async () => {
    const { fetch, calls } = mockFetch(
      json(500, { error: { type: 'api_error', code: 'internal_error', message: 'boom', request_id: 'req_abcdefgh' } }),
      json(200, page([1], null)),
    );
    const list = client(fetch, { maxRetries: 0 }).invoices.list();
    await expect(Promise.resolve(list)).rejects.toThrow('boom');
    expect(await list).toEqual(page([1], null));
    expect(await list).toEqual(page([1], null));
    expect(calls).toHaveLength(2);
  });

  it('concurrent awaits share one request', async () => {
    const { fetch, calls } = mockFetch(json(200, page([1], null)));
    const list = client(fetch).invoices.list();
    const [a, b] = await Promise.all([list, list]);
    expect(a).toEqual(b);
    expect(calls).toHaveLength(1);
  });

  it('iteration after a failed await starts with a fresh first page', async () => {
    const { fetch, calls } = mockFetch(json(503, { error: { type: 'service_unavailable', code: 'x', message: 'off' } }), json(200, page([1, 2], null)));
    const list = client(fetch, { maxRetries: 0 }).invoices.list();
    await expect(Promise.resolve(list)).rejects.toThrow('off');
    const items: unknown[] = [];
    for await (const item of list) items.push(item);
    expect(items).toHaveLength(2);
    expect(calls).toHaveLength(2);
  });
});
