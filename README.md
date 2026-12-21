<p align="center">
  <a href="https://atrapapp.com">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://atrapapp.com/press/atrapa-logo-white.png">
      <img src="https://atrapapp.com/press/atrapa-logo.png" alt="Atrapa" width="220">
    </picture>
  </a>
</p>

# atrapa — Node.js / TypeScript SDK

Official client for the [Atrapa API](https://vualapp.com/atrapapp) (invoice collection by Vuala).
Typed from the public OpenAPI description, zero runtime dependencies, ESM + CommonJS, Node.js 18+.

> **Server-side only.** Your API key (`atr_live_…`) can read every end-user's invoices. Never ship it
> to a browser or a mobile app. The SDK refuses to start in a browser.

```sh
npm install atrapa
```

## Quick start

```ts
import { Atrapa } from 'atrapa';

const atrapa = new Atrapa({ apiKey: process.env.ATRAPA_API_KEY });

// 1. Send an end-user to the hosted connect page.
const session = await atrapa.connectSessions.create({
  external_user_id: 'customer-42',          // your id; creates the end-user on first use
  return_url: 'https://app.example.com/atrapa/return',
  platforms: ['gmail', 'outlook', 'imap'],
});
redirect(session.url);

// 2. Read their invoices (auto-pagination, newest first).
for await (const invoice of atrapa.invoices.list({ user_id: session.user_id ?? 'self', details_status: 'ready' })) {
  console.log(invoice.id, invoice.details?.total, invoice.details?.currency);
}

// One page only: await the list.
const page = await atrapa.users.list({ limit: 50 });
console.log(page.data.length, page.has_more, page.next_cursor);

// Signed download link for the file ({ url, expires_at }; valid about 1 hour).
const link = await atrapa.invoices.file('inv_…');
// Download it with a plain request. Do NOT send your API key to the storage host.
const pdf = Buffer.from(await (await fetch(link.url)).arrayBuffer());
```

`invoices.file()` asks for JSON (`Accept: application/json`) and never follows a redirect. If a proxy still
answers with a 3xx, the SDK returns its `Location` as `url` with `expires_at: null`.

`new Atrapa(options)`:

| Option | Default | |
|---|---|---|
| `apiKey` | `process.env.ATRAPA_API_KEY` | Secret key from the dashboard. Must be printable ASCII without spaces or line breaks, else `ValidationError` (`invalid_api_key`) when the client is built; the message never contains the key. |
| `baseUrl` | `https://vualapp.com/atrapapp/api/v1` | `https:` only (`http:` is allowed for `localhost`, `127.0.0.1` and `[::1]`). No user/password, query or fragment; trailing slashes are dropped. Anything else throws `ValidationError` (`invalid_base_url`). |
| `timeoutMs` | `60000` | Per attempt, from sending the request to the last byte of the response body (a body that stalls after the headers times out too). A timeout is an `APITimeoutError`, retried like a network error. |
| `maxRetries` | `2` | See *Retries*. The waits for a 409 `request_in_progress` are not counted; `0` turns them off too. |
| `maxRetryTimeMs` | `60000` | The call's retry budget. It is used by every sleep between attempts and, once the API has answered 409 `request_in_progress`, also by the time every later attempt takes; a started attempt can still take up to `timeoutMs`. |
| `autoIdempotencyKey` | `true` | Add a random `Idempotency-Key` to every POST. With `false`, a POST without your own key is retried only after a 429. |
| `fetch` | global `fetch` | Inject your own (tests, proxies). |
| `defaultHeaders` | `{}` | Sent with every request. Cannot override the headers the SDK owns (see below). |
| `dangerouslyAllowBrowser` | `false` | Only if the key truly cannot leak. |

Every method takes a last, optional `RequestOptions`: `{ idempotencyKey, timeoutMs, maxRetries, signal, headers }`.

Headers: `Authorization`, `User-Agent`, `Accept`, `Content-Type` and the automatic `Idempotency-Key` are set
by the SDK; `defaultHeaders` and `headers` cannot override them (names compare case-insensitively).
`idempotencyKey` wins over an `Idempotency-Key` header; an `Idempotency-Key` header in `headers` (any case) is
treated as `idempotencyKey`.

Ids passed as path parameters are checked before any request: empty, `.`, `..`, ids containing `/`, `\`, `?`,
`#`, whitespace or control characters, and ids longer than 256 characters throw `ValidationError`
(`invalid_id`, `param` names the argument). Nothing is sent.

Query values: strings are sent as they are, numbers and booleans as text. The date-time filters
(`created_after`, `created_before`) also take a `Date`, sent as `toISOString()` (UTC, milliseconds, `Z`); an
invalid `Date` throws `ValidationError` (`invalid_query`) before any request.

Redirects are never followed: every request is sent with `redirect: 'manual'`, so a 3xx answer is an
`AtrapaError` with that `status` (except for `invoices.file()`, above) and your key is never sent to the
`Location`.

## Methods

One method per operation of the public API (a test enforces it against the API's OpenAPI description):

| Method | HTTP |
|---|---|
| `connectSessions.create(params)` | `POST /v1/connect/sessions` |
| `platforms.list()` | `GET /v1/platforms` |
| `users.list(params?)` | `GET /v1/users` |
| `users.get(userId)` | `GET /v1/users/{user_id}` |
| `users.disable(userId)` / `users.enable(userId)` | `POST /v1/users/{user_id}/disable` / `…/enable` |
| `users.delete(userId, { purge? })` | `DELETE /v1/users/{user_id}` |
| `users.destinations.list(userId, params?)` | `GET /v1/users/{user_id}/destinations` |
| `users.destinations.create(userId, params)` | `POST /v1/users/{user_id}/destinations` |
| `users.destinations.delete(userId, destinationId)` | `DELETE /v1/users/{user_id}/destinations/{destination_id}` |
| `connections.list(params?)` | `GET /v1/connections` |
| `connections.get(id)` / `connections.delete(id, { purge? })` | `GET` / `DELETE /v1/connections/{connection_id}` |
| `connections.sync(id)` / `.disable(id)` / `.enable(id)` | `POST /v1/connections/{connection_id}/sync` / `disable` / `enable` |
| `invoices.list(params?)` / `invoices.get(id)` | `GET /v1/invoices` / `GET /v1/invoices/{invoice_id}` |
| `invoices.file(id)` → `{ url, expires_at }` | `GET /v1/invoices/{invoice_id}/file` |
| `eventSubscriptions.list(params?)` / `.create(params)` / `.delete(id)` | `GET` / `POST /v1/event-subscriptions`, `DELETE …/{subscription_id}` |
| `eventSubscriptions.test(id)` | `POST /v1/event-subscriptions/{subscription_id}/test` |
| `events.list(params?)` / `events.get(id)` / `events.resend(id)` | `GET /v1/events`, `GET` / `POST …/{event_id}[/resend]` |
| `usage.get({ month? })` | `GET /v1/usage` |

`delete(id, { purge: true })` hard-deletes the object and everything on it (the query `purge=true` is sent only
when `purge` is `true`). It throws `ConflictError` with code `purge_unavailable` when hard delete is not enabled for
the deployment. Deleting an object that is already deleted throws `NotFoundError` (404 `resource_missing`).

`eventSubscriptions.create()` returns the subscription **with** its `secret` the first time. A replay of the same
request (same `Idempotency-Key`, for example a retry) returns it **without** `secret`: the type is
`EventSubscriptionWithSecret | EventSubscription`, so check `'secret' in result` and store the secret on the first
response.

All request and response types are exported (`User`, `Connection`, `Invoice`, `InvoiceDetails`, `Event`, …,
plus the raw generated `paths`, `components`, `operations`, `webhooks`).

## Errors

Every error is an `AtrapaError` with `status`, `type`, `code`, `message`, `requestId` and `param`.
Branch on the class or on `code` (stable), never on `message`.

The class of an HTTP error: **503 is always `ServiceUnavailableError`, and every other 5xx is `APIError`,
whatever `error.type` says** (so the edge's 502 `upstream_unavailable` and 504 `upstream_timeout` are
`APIError`). Below 500 a known `error.type` decides (including `api_error` → `APIError` and
`service_unavailable` → `ServiceUnavailableError`), then the status, else the base `AtrapaError` (for example
a 3xx, or 418). The Python SDK applies the same rule (shared test vectors).

| Class | When |
|---|---|
| `InvalidRequestError` | `error.type` `invalid_request_error`, or 400 |
| `AuthenticationError` | `authentication_error`, or 401 |
| `PermissionDeniedError` | `permission_error`, or 403 |
| `NotFoundError` | `not_found_error`, or 404 — also for objects of another account |
| `ConflictError` | `conflict_error` (`sync_in_progress`, `user_disabled`, `limit_reached`, …), or 409 |
| `IdempotencyError` | `idempotency_error` (409/422), or 422; `request_in_progress` once the SDK has stopped waiting (see *Retries*) |
| `RateLimitError` | `rate_limit_error`, or 429 (`retryAfter` seconds) |
| `ServiceUnavailableError` | every 503 (retried for GET/DELETE and for POSTs with an idempotency key) |
| `APIError` | every other 5xx: 500, 502, 504, … (see *Retries*: a plain 500 is not retried for a `POST`; 501 never) |
| `APIConnectionError` / `APITimeoutError` | no response, or the response could not be read / timed out (headers or body) |
| `SignatureVerificationError` | `constructEvent()` rejected the event (`code` says why) |
| `ValidationError` | an argument was refused before any request (`invalid_id`, `invalid_base_url`, `invalid_api_key`, `invalid_option`, `invalid_tolerance`, `invalid_now`, `invalid_query`) |

```ts
try {
  await atrapa.connections.sync(id);
} catch (err) {
  if (err instanceof ConflictError && err.code === 'sync_in_progress') return;
  throw err; // err.requestId → quote it to support
}
```

## Retries and idempotency

- Every `POST` carries an `Idempotency-Key` (a random UUID unless you pass `{ idempotencyKey }`); the SDK's
  retries resend the same key.
- What the API does with the key: it **stores** (and replays for 24 h) every 2xx, every other 4xx, and a **500
  or 504 `upstream_timeout` produced after the request started running** (the 504: it ran past its time limit
  and was cut): the outcome is unknown (the write may have been saved), so the same key never runs the request
  again. It **releases** the key (a retry with it runs the request again) after 408, 425, 429, any answer with
  `Retry-After`, every other 5xx (501, 502, 503, and a 504 from before the request started running),
  the 409 codes `sync_in_progress`, `request_in_progress`, `billing_unavailable`, and any failure before the
  request reached its handler. While the first request with a key runs (up to 30 s), the same key answers 409
  `request_in_progress` with `Retry-After: 2`.
- A replayed answer carries the header `Idempotent-Replayed: true`, a replayed error too: read it with
  `err.headers?.get('idempotent-replayed') === 'true'` (the stored error's body and `requestId` are the
  original ones). **A replayed answer is never retried**, whatever its status: every retry with the same key
  would get the same stored answer, so the SDK surfaces it at once (for example a stored 504 `upstream_timeout`:
  check with a `GET` whether the write happened).
- Retried (up to `maxRetries`, exponential backoff 0.5 s → 8 s with jitter, honouring `Retry-After` in seconds
  or as an HTTP date):
  - every method: 429;
  - `GET`, `HEAD`, `PUT`, `DELETE`: also network errors, timeouts, 408, 425 and every 5xx except 501;
  - a `POST` with an `Idempotency-Key`: also network errors and timeouts, 408, 425, 502, 503, 504, and any 409
    or 5xx (except 501) that carries `Retry-After`. 502 and 504 come from the vualapp.com edge (the API could not
    be reached or did not answer in time); the key's lock makes the retry safe: it gets the stored answer, or
    `request_in_progress` while the first attempt still runs. **A plain 500 is not retried for a `POST`**: it
    is final for that key (a retry would only replay it). Check the state with a `GET` before sending the
    request again with a new key;
  - a `POST` without a key (`autoIdempotencyKey: false` and no `idempotencyKey`): only 429 (and 409
    `request_in_progress`, within `maxRetries`); it may already have run.
  Other 4xx are never retried.
- **409 `request_in_progress`** (a `POST` with a key): the first request with that key is still running. The SDK
  keeps asking with the **same key**, waiting `Retry-After` (2 s) between attempts (backoff when there is none),
  and at least 1 s each time (also for `Retry-After: 0`, a past date or a fraction), for as long as the call's
  retry budget allows (`maxRetryTimeMs`, 60 s by default, shared with the call's other waits). From the first
  `request_in_progress` answer on, the budget also counts the time each later attempt takes, so the whole wait
  stays near `maxRetryTimeMs` even when the API answers slowly (a started attempt can still take up to
  `timeoutMs`). These waits do not use up `maxRetries`. With `maxRetries: 0` it does not wait at all. When less
  than 1 s of the budget is left it throws `IdempotencyError` with code `request_in_progress` (the message says
  how many seconds of the retry budget it used, sleeps plus the counted attempt time): the request may still
  complete, so
  check with a `GET` before calling again. A new call gets a new key (and could run the request a second time)
  unless you pass the same `idempotencyKey`:

  ```ts
  import { randomUUID } from 'node:crypto';
  import { IdempotencyError } from 'atrapa';

  const idempotencyKey = randomUUID(); // keep it with your own record of the operation
  try {
    await atrapa.connections.sync(id, { idempotencyKey });
  } catch (err) {
    if (err instanceof IdempotencyError && err.code === 'request_in_progress') {
      // Later: the same key returns the first request's stored answer instead of running it again.
      await atrapa.connections.sync(id, { idempotencyKey });
    } else throw err;
  }
  ```
- If the API is stopped mid-request (the edge answers 502/504), the SDK retries with the same key. If the API
  recorded a 504 for the key, the retry gets it replayed and the SDK raises that 504 (above). If no result could
  be recorded, the key stays locked for 120 s from the first request's start and the retries end with
  `IdempotencyError` `request_in_progress`. Either way the request may have run, so check with a `GET` before
  calling again. After the lock runs out, a retry with that key runs the request again, so a write saved just
  before the stop can happen twice.
- All waits of one call share a budget (`maxRetryTimeMs`, 60 s by default); a longer `Retry-After` is cut to what
  is left, and no attempt starts once it is spent. The per-attempt `timeoutMs` and your `signal` apply to every
  attempt and to every wait.
- A `DELETE` retried after a lost response can answer 404: that is the normal `NotFoundError`, the object was
  already deleted.
- Auto-pagination stops with `AtrapaError` code `pagination_loop` if the API repeats a cursor, or returns
  `has_more` with an empty page twice in a row.
- Errors never hold your API key: messages are scrubbed and the underlying network error (from `fetch` or
  from reading the body) is not kept as `cause`.
- A failed first page of a list is not memoised: awaiting the same list again sends a new request; a successful
  first page is reused.

## Events (webhooks): verify the signature

Each delivery to your event subscription is signed: `Atrapa-Signature: t=<unix seconds>,v1=<hex>`
(HMAC-SHA256 of `"<t>.<raw body>"` with the subscription secret `atrsec_…`, returned once at creation).
**Verify against the raw body bytes** — re-serialised JSON will not match.

Express:

```ts
import express from 'express';
import { constructEvent, SignatureVerificationError } from 'atrapa';

const app = express();
app.post('/atrapa/events', express.raw({ type: 'application/json' }), (req, res) => {
  let event;
  try {
    event = constructEvent({
      payload: req.body,                             // Buffer (raw body)
      header: req.headers['atrapa-signature'],
      secret: process.env.ATRAPA_EVENT_SECRET!,
    });
  } catch (err) {
    if (err instanceof SignatureVerificationError) return res.status(400).end();
    throw err;
  }
  // At-least-once delivery: skip event.id values you have already processed.
  switch (event.type) {
    case 'invoice.details_ready':
      saveInvoice(event.data.invoice);               // typed: Invoice
      break;
    case 'connection.disconnected':
      notifyUser(event.data.connection);             // typed: Connection
      break;
    case 'connection.sync_completed':
      if (event.data.initial === true) markReady(event.data.connection);  // initial?: boolean
      break;
  }
  res.status(200).end();
});
```

Connection events:

- `connection.sync_completed` is sent when a sync of the connection finished successfully (`data.initial` is
  `true` for the connection's first one; older events have no `initial`); detection runs about once a minute, and
  two syncs of the same connection that finish within about two minutes of each other are reported once. For the
  result of a manual sync without waiting, read `connections.get(id)` (`status`, `last_synced_at`).
- `connection.disconnected` arrives when an active connection's credentials or session stop working (it then
  shows `needs_reconnect`). It is **not** sent for your own disable (`connections.disable()`) or delete of a
  connection.

Fastify:

```ts
import Fastify from 'fastify';
import { constructEvent } from 'atrapa';

const app = Fastify();
// Keep the body as a Buffer for this content type (scope it to the events route in real apps).
app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
app.post('/atrapa/events', async (req, reply) => {
  const event = constructEvent({
    payload: req.body as Buffer,
    header: req.headers['atrapa-signature'],
    secret: process.env.ATRAPA_EVENT_SECRET!,
  });
  // … handle event.type …
  return reply.code(200).send();
});
```

`verifyEventSignature({ payload, header, secret, toleranceSeconds = 300 })` returns a boolean if you prefer
to parse yourself. `toleranceSeconds` must be a finite number ≥ 0 (else `ValidationError` `invalid_tolerance`); `0`
accepts only a timestamp equal to the current second. `nowSeconds` (tests) must be a finite number (else
`ValidationError` `invalid_now`: `NaN` would disable the staleness check). `constructEvent()` also requires a JSON object with `object: "event"` and
string `id` and `type`. Timestamps more than 5 minutes away from now are rejected (replay protection); several
`v1=` values (secret rotation) are accepted when any matches.

## Versioning

`atrapa` follows [Semantic Versioning](https://semver.org/). While the version is 0.x, a minor release may
contain breaking changes; they are listed in `CHANGELOG.md`. The package version is independent of the API
version (`api_version` in every event).

## Development

The package is at the root of its repository. `openapi.json` (the public API description, OpenAPI 3.1) and
`test-vectors/` (request, client-behaviour and signature vectors) are shared with the
[Python SDK](https://github.com/atrapapp/atrapa-python), whose tests run the same vectors, so both SDKs behave
the same; they change together with the API, never by hand. No test touches the network (the suite injects
`fetch`).

```sh
# Node.js 22.18+, 24.11+ or 26+ for the toolchain; the built package runs on Node.js 18+
npm ci && npm run lint && npm run typecheck && npm test && npm run build
npm pack --dry-run   # check: dist/, README.md, CHANGELOG.md, LICENSE, NOTICE, package.json only
```

Generated files are committed and checked by the tests: `src/generated/openapi.ts` (`npm run gen`),
`test-vectors/requests.json` (`npm run gen:vectors`) and `test-vectors/client.json`
(`npm run gen:client-vectors`). `openapi.json` and `test-vectors/signature.json` are produced from the API
itself. Releases are started by hand by the maintainers (`.github/workflows/release.yml`, npm trusted
publishing: no registry token is stored anywhere).

## Source and issues

Source, issue tracker and development instructions: <https://github.com/atrapapp/atrapa-node>. The Python SDK
is at <https://github.com/atrapapp/atrapa-python>.
To report a security vulnerability, follow `SECURITY.md` in this repository instead of opening a public issue.

## License

Apache-2.0. See `LICENSE` and `NOTICE`.
