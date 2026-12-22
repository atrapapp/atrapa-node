# Changelog — atrapa (npm)

All notable changes to this package. Versions follow [Semantic Versioning](https://semver.org); while the
version is 0.x, a minor release may contain breaking changes.

## 0.1.1

Documentation text only; no change in behaviour.

- Deleting an end-user: corrected the description and code comments. The end-user's invoices no longer appear in
  the lists or the API afterwards (the stored invoice files are not erased), so download what you need first.
  0.1.0 said that the invoices are kept. Deleting a connection still keeps its invoices.

## 0.1.0 — initial release

First public release of the official Node.js / TypeScript SDK for the Atrapa API (API version `2026-12-15`).

- `Atrapa` client with one method per public `/v1` operation: connect sessions, platforms, users and their
  destinations, connections, invoices (including the signed file link), event subscriptions, events and usage.
- Request and response types generated from the API's OpenAPI description; ESM and CommonJS builds with
  TypeScript declarations; no runtime dependencies; Node.js 18 or later.
- Cursor pagination: await a list for one page, or iterate it with `for await` to walk every page.
- An automatic `Idempotency-Key` on every `POST`, retries with exponential backoff and jitter that honour
  `Retry-After`, a per-call retry budget (`maxRetryTimeMs`), and waiting on 409 `request_in_progress` with the
  same key.
- Per-attempt timeouts that cover the response body, and cancellation with an `AbortSignal`.
- Typed errors (`AuthenticationError`, `NotFoundError`, `ConflictError`, `IdempotencyError`, `RateLimitError`,
  `ServiceUnavailableError`, `APIError`, `APIConnectionError`, `APITimeoutError`, `ValidationError`, …) with
  `status`, `type`, `code` and `requestId`; the API key is never kept in an error.
- Arguments (path ids, base URL, API key, date-time filters) are checked before any request; redirects are
  never followed.
- Webhook helpers: `verifyEventSignature()` and `constructEvent()` (typed events, secret rotation, timestamp
  tolerance).
- Refuses to run in a browser unless `dangerouslyAllowBrowser` is set.
- `connection.sync_completed` events: `data.initial` (`true` only for a connection's first finished sync); the
  event is now sent for every successfully finished sync, not only the first (two syncs of a connection that
  finish within about two minutes of each other are reported once). New type `EventConnectionSyncCompletedData`. The README describes
  when `connection.sync_completed` and `connection.disconnected` are sent.
- An answer replayed from the idempotency store (`Idempotent-Replayed: true`), such as a stored 504
  `upstream_timeout`, is never retried: every retry with the same key would get the same answer, so it is thrown
  at once (`err.headers` carries the flag).
- Connect sessions accept `platforms: []` together with `destinations`: a destination-only link that adds the
  destination and returns with `status=connected` once it is connected.
- The `syncs` usage field is documented: sync starts sent in the period (first sync, manual and scheduled).
