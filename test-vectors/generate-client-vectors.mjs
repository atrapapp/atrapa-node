// Generates client.json: behaviour both SDKs must share that does not come from the API description
// (openapi.json) — path ids, base URLs, header precedence, Retry-After parsing and retry scenarios (with the
// 502/504 rule). Hand-maintained expectations; plain Node, no dependencies.
//
//   npm run gen:client-vectors   (in the Node.js SDK; or: node test-vectors/generate-client-vectors.mjs)
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const T = 1765792800; // 2025-12-15T10:00:00Z (a Monday)

// ---------------------------------------------------------------------------------------------
// Path ids. `encoded` = the exact path segment both SDKs send (JS encodeURIComponent; Python
// quote(safe="!*'()") produces the same). Invalid ids raise the SDK's ValidationError (code
// invalid_id) before any request.
// ---------------------------------------------------------------------------------------------
const pathIds = [
  { id: 'usr_0123456789abcdef', valid: true, encoded: 'usr_0123456789abcdef' },
  { id: 'x.y', valid: true, encoded: 'x.y' },
  { id: '...', valid: true, encoded: '...' },
  { id: 'a..b', valid: true, encoded: 'a..b' },
  { id: '.hidden', valid: true, encoded: '.hidden' },
  { id: "it's(1)*!~-_", valid: true, encoded: "it's(1)*!~-_" },
  { id: 'a:b@c$d&e+f,g;h=i', valid: true, encoded: 'a%3Ab%40c%24d%26e%2Bf%2Cg%3Bh%3Di' },
  { id: '%2e%2e', valid: true, encoded: '%252e%252e' },
  { id: 'ñandú', valid: true, encoded: '%C3%B1and%C3%BA' },
  { id: '😀', valid: true, encoded: '%F0%9F%98%80' },
  { id: 'a'.repeat(256), valid: true, encoded: 'a'.repeat(256) },
  { id: 'é'.repeat(256), valid: true, encoded: '%C3%A9'.repeat(256) },
  { id: '😀'.repeat(256), valid: true, encoded: '%F0%9F%98%80'.repeat(256) },
  { id: '', valid: false, why: 'empty' },
  { id: '.', valid: false, why: 'dot' },
  { id: '..', valid: false, why: 'dot-dot' },
  { id: 'a/b', valid: false, why: 'slash' },
  { id: '../admin', valid: false, why: 'traversal' },
  { id: 'a\\b', valid: false, why: 'backslash' },
  { id: 'a?b', valid: false, why: 'question mark' },
  { id: 'a#b', valid: false, why: 'hash' },
  { id: ' a', valid: false, why: 'leading space' },
  { id: 'a ', valid: false, why: 'trailing space' },
  { id: 'a b', valid: false, why: 'space' },
  { id: 'a\tb', valid: false, why: 'tab' },
  { id: 'a\nb', valid: false, why: 'newline' },
  { id: 'a\rb', valid: false, why: 'carriage return' },
  { id: 'a\u0000b', valid: false, why: 'NUL' },
  { id: 'a\u001fb', valid: false, why: 'unit separator' },
  { id: 'a\u007fb', valid: false, why: 'DEL' },
  { id: 'a\u0085b', valid: false, why: 'NEL' },
  { id: 'a\u00a0b', valid: false, why: 'no-break space' },
  { id: 'a\u1680b', valid: false, why: 'ogham space' },
  { id: 'a\u2003b', valid: false, why: 'em space' },
  { id: 'a\u200bb', valid: false, why: 'zero-width space' },
  { id: 'a\u2028b', valid: false, why: 'line separator' },
  { id: 'a\u3000b', valid: false, why: 'ideographic space' },
  { id: 'a\ufeffb', valid: false, why: 'byte order mark' },
  { id: 'a'.repeat(257), valid: false, why: '257 characters' },
  { id: 'é'.repeat(257), valid: false, why: '257 characters (non-ASCII)' },
  { id: 'a\ud800b', valid: false, why: 'lone surrogate' },
];

// ---------------------------------------------------------------------------------------------
// Base URLs. Valid ones normalise to `normalized` (trailing slashes removed, nothing else).
// ---------------------------------------------------------------------------------------------
const baseUrls = [
  { input: 'https://vualapp.com/atrapapp/api/v1', valid: true, normalized: 'https://vualapp.com/atrapapp/api/v1' },
  { input: 'https://vualapp.com/atrapapp/api/v1/', valid: true, normalized: 'https://vualapp.com/atrapapp/api/v1' },
  { input: 'https://vualapp.com/atrapapp/api/v1///', valid: true, normalized: 'https://vualapp.com/atrapapp/api/v1' },
  { input: 'https://vualapp.com', valid: true, normalized: 'https://vualapp.com' },
  { input: 'https://vualapp.com/', valid: true, normalized: 'https://vualapp.com' },
  { input: 'https://staging.example.test:8443/api/v1', valid: true, normalized: 'https://staging.example.test:8443/api/v1' },
  { input: 'HTTPS://Vualapp.com/v1/', valid: true, normalized: 'HTTPS://Vualapp.com/v1' },
  { input: 'https://[2001:db8::1]/v1', valid: true, normalized: 'https://[2001:db8::1]/v1' },
  { input: 'http://localhost:4000/v1', valid: true, normalized: 'http://localhost:4000/v1' },
  { input: 'http://LOCALHOST:4000/v1/', valid: true, normalized: 'http://LOCALHOST:4000/v1' },
  { input: 'http://127.0.0.1/v1', valid: true, normalized: 'http://127.0.0.1/v1' },
  { input: 'http://[::1]:8080/v1', valid: true, normalized: 'http://[::1]:8080/v1' },
  { input: 'http://vualapp.com/atrapapp/api/v1', valid: false, why: 'plain http to a remote host' },
  { input: 'http://localhost.evil.test/v1', valid: false, why: 'http, host only starts with localhost' },
  { input: 'http://127.0.0.2/v1', valid: false, why: 'http to another loopback address' },
  { input: 'http://[::2]/v1', valid: false, why: 'http to another IPv6 address' },
  { input: 'ftp://vualapp.com/v1', valid: false, why: 'scheme' },
  { input: 'javascript:alert(1)', valid: false, why: 'not a hierarchical URL' },
  { input: 'https://user:pass@vualapp.com/v1', valid: false, why: 'user info' },
  { input: 'https://user@vualapp.com/v1', valid: false, why: 'user name' },
  { input: 'https://vualapp.com/v1?x=1', valid: false, why: 'query' },
  { input: 'https://vualapp.com/v1?', valid: false, why: 'empty query' },
  { input: 'https://vualapp.com/v1#top', valid: false, why: 'fragment' },
  { input: '//vualapp.com/v1', valid: false, why: 'scheme-relative' },
  { input: 'vualapp.com/v1', valid: false, why: 'no scheme' },
  { input: '', valid: false, why: 'empty' },
  { input: 'https://', valid: false, why: 'no host' },
  { input: 'https://:443/v1', valid: false, why: 'port without host' },
  { input: 'https://vualapp.com:/v1', valid: false, why: 'empty port' },
  { input: 'https://vualapp.com:99999/v1', valid: false, why: 'port out of range' },
  { input: 'https://vualapp.com:44a/v1', valid: false, why: 'non-numeric port' },
  { input: 'https://vual app.com/v1', valid: false, why: 'space in host' },
  { input: ' https://vualapp.com/v1', valid: false, why: 'leading space' },
  { input: 'https://vualapp.com/v1\n', valid: false, why: 'trailing newline' },
  { input: 'https://vual_app.com/v1', valid: false, why: 'underscore in host' },
  { input: 'https://vualapp..com/v1', valid: false, why: 'empty label' },
  { input: 'https://xn--bcher-kva.example/v1', valid: true, normalized: 'https://xn--bcher-kva.example/v1' },
  { input: 'https://bücher.example/v1', valid: false, why: 'non-ASCII host (use the punycode form)' },
  { input: 'https://[::1/v1', valid: false, why: 'unclosed IPv6 bracket' },
  { input: 'https://[zz::1]/v1', valid: false, why: 'invalid IPv6 address' },
];

// ---------------------------------------------------------------------------------------------
// Header precedence. `call` is "get" (platforms list) or "post" (create connect session, body from
// requests.json). `expect` lists exact values; "<auto>" = a generated key (a UUID), "<sdk>" = the
// SDK's own value (Accept: application/json, Authorization: Bearer <api key>, its User-Agent).
// `absent` lists headers that must not be sent.
// ---------------------------------------------------------------------------------------------
const headers = [
  {
    name: 'sdk_headers_on_get',
    call: 'get',
    expect: { accept: 'application/json', authorization: '<sdk>', 'user-agent': '<sdk>' },
    absent: ['idempotency-key', 'content-type'],
  },
  {
    name: 'default_headers_cannot_replace_sdk_headers',
    call: 'post',
    default_headers: {
      authorization: 'Bearer attacker',
      AUTHORIZATION: 'Bearer attacker2',
      'User-Agent': 'spoof/1.0',
      Accept: 'text/html',
      'content-type': 'text/plain',
      'X-Trace': 'from-default',
    },
    expect: {
      authorization: '<sdk>',
      'user-agent': '<sdk>',
      accept: 'application/json',
      'content-type': 'application/json',
      'x-trace': 'from-default',
      'idempotency-key': '<auto>',
    },
    absent: [],
  },
  {
    name: 'request_headers_cannot_replace_sdk_headers',
    call: 'get',
    request_headers: { Authorization: 'Bearer attacker', accept: 'text/html', 'USER-AGENT': 'spoof/1.0' },
    expect: { authorization: '<sdk>', accept: 'application/json', 'user-agent': '<sdk>' },
    absent: [],
  },
  {
    name: 'request_header_wins_over_default_header',
    call: 'get',
    default_headers: { 'X-Trace': 'from-default', 'X-Only-Default': '1' },
    request_headers: { 'x-trace': 'from-request' },
    expect: { 'x-trace': 'from-request', 'x-only-default': '1' },
    absent: [],
  },
  {
    name: 'post_gets_auto_idempotency_key',
    call: 'post',
    expect: { 'idempotency-key': '<auto>', 'content-type': 'application/json' },
    absent: [],
  },
  {
    name: 'request_idempotency_header_any_case_is_the_option',
    call: 'post',
    request_headers: { 'IDEMPOTENCY-key': 'key-from-header' },
    expect: { 'idempotency-key': 'key-from-header' },
    absent: [],
  },
  {
    name: 'idempotency_option_wins_over_header',
    call: 'post',
    request_headers: { 'Idempotency-Key': 'key-from-header' },
    idempotency_key: 'key-from-option',
    expect: { 'idempotency-key': 'key-from-option' },
    absent: [],
  },
  {
    name: 'default_idempotency_header_is_ignored',
    call: 'post',
    default_headers: { 'Idempotency-Key': 'shared-default-key' },
    expect: { 'idempotency-key': '<auto>' },
    absent: [],
  },
  {
    name: 'get_never_sends_idempotency_key',
    call: 'get',
    request_headers: { 'Idempotency-Key': 'key-from-header' },
    idempotency_key: 'key-from-option',
    expect: {},
    absent: ['idempotency-key'],
  },
  {
    name: 'auto_key_disabled',
    call: 'post',
    auto_idempotency_key: false,
    expect: {},
    absent: ['idempotency-key'],
  },
  {
    name: 'auto_key_disabled_explicit_key_still_sent',
    call: 'post',
    auto_idempotency_key: false,
    idempotency_key: 'key-from-option',
    expect: { 'idempotency-key': 'key-from-option' },
    absent: [],
  },
];

// ---------------------------------------------------------------------------------------------
// Retry-After values at `now` (unix seconds). expected = seconds to wait, or null = ignored.
// ---------------------------------------------------------------------------------------------
const retryAfter = [
  { value: '5', now: T, expected: 5 },
  { value: '0', now: T, expected: 0 },
  { value: '1.5', now: T, expected: 1.5 },
  { value: ' 7 ', now: T, expected: 7 },
  { value: '-1', now: T, expected: null },
  { value: '+3', now: T, expected: null },
  { value: '1e3', now: T, expected: null },
  { value: 'abc', now: T, expected: null },
  { value: '', now: T, expected: null },
  { value: '\u0663', now: T, expected: null },
  { value: 'Mon, 15 Dec 2025 10:00:30 GMT', now: T, expected: 30 },
  { value: 'Mon, 15 Dec 2025 10:00:30 UTC', now: T, expected: 30 },
  { value: 'Mon, 15 Dec 2025 10:00:30 -0000', now: T, expected: 30 },
  { value: 'Mon, 15 Dec 2025 10:00:30 +0000', now: T, expected: 30 },
  { value: 'Mon, 15 Dec 2025 11:00:30 +0100', now: T, expected: 30 },
  { value: 'Mon, 15 Dec 2025 08:30:30 -0130', now: T, expected: 30 },
  { value: '15 Dec 2025 10:00:30 GMT', now: T, expected: 30 },
  { value: 'Mon, 15 Dec 2025 09:59:00 GMT', now: T, expected: 0 },
  { value: 'Mon, 31 Feb 2025 10:00:00 GMT', now: T, expected: null },
  { value: 'Mon, 15 Foo 2025 10:00:00 GMT', now: T, expected: null },
  { value: 'Mon, 15 Dec 2025 25:00:00 GMT', now: T, expected: null },
  { value: 'Monday, 15-Dec-25 10:00:30 GMT', now: T, expected: null },
  { value: 'Mon Dec 15 10:00:30 2025', now: T, expected: null },
  { value: '2025-12-15T10:00:30Z', now: T, expected: null },
];

// ---------------------------------------------------------------------------------------------
// Retry-After + the edge rule (502 upstream_unavailable / 504 upstream_timeout): retry scenarios.
// Backoff jitter is 0 in tests: 500 ms, 1000 ms, 2000 ms, … `sleeps_ms` are the waits in order.
// A response is { status, retry_after?, code?, type? } (the body is the standard Error JSON) or
// { network_error: true }. `call`: get (platforms list), post (create connect session), delete (connection).
// `attempt_ms` (optional): how long that attempt takes on the client's (fake) clock; default 0. Both runners
// advance a fake monotonic clock by it when the request is sent; the sleeps never advance it.
// ---------------------------------------------------------------------------------------------
const err = (status, type, code, extra = {}) => ({ status, type, code, ...extra });
/** `n` answers 409 request_in_progress, each with `Retry-After: retryAfter` when given. */
const inProgress = (n, retryAfter) =>
  Array.from({ length: n }, () => err(409, 'idempotency_error', 'request_in_progress', retryAfter === undefined ? {} : { retry_after: retryAfter }));
/** `inProgress` with `attempt_ms` on every answer. */
const slowInProgress = (n, retryAfter, attemptMs) => inProgress(n, retryAfter).map((r) => ({ ...r, attempt_ms: attemptMs }));
/** What the final request_in_progress error tells the caller; checked case-sensitively in both SDKs. */
const IN_PROGRESS_MESSAGE = ['still running', 'may still complete', 'GET', 'same'];
/**
 * The same, plus how much of the call's retry budget was used (the text of `in_progress_waited`; the
 * number is the budget used, sleeps plus the attempt time counted after the first request_in_progress answer, not
 * the time slept).
 */
const inProgressMessage = (used) => [...IN_PROGRESS_MESSAGE, `the SDK gave up after using ${used} s of its retry budget`];
const retries = [
  {
    name: 'get_504_upstream_timeout_retried',
    call: 'get',
    responses: [err(504, 'api_error', 'upstream_timeout'), { status: 200 }],
    expect: { attempts: 2, sleeps_ms: [500], outcome: 'ok' },
  },
  {
    name: 'get_502_upstream_unavailable_retried',
    call: 'get',
    responses: [err(502, 'api_error', 'upstream_unavailable'), { status: 200 }],
    expect: { attempts: 2, sleeps_ms: [500], outcome: 'ok' },
  },
  {
    name: 'post_with_auto_key_504_retried_same_key',
    call: 'post',
    responses: [err(504, 'api_error', 'upstream_timeout'), { status: 201 }],
    expect: { attempts: 2, sleeps_ms: [500], outcome: 'ok', idempotency_key: 'same' },
  },
  // An answer with `Idempotent-Replayed: true` (`replayed`) is the stored answer for the key: every retry with the
  // same key would get it again, so it is final (surfaced as the error, its headers carry the flag).
  {
    name: 'post_with_auto_key_504_replayed_not_retried',
    call: 'post',
    responses: [err(504, 'api_error', 'upstream_timeout', { replayed: true }), { status: 201 }],
    expect: { attempts: 1, sleeps_ms: [], outcome: { error: 'APIError', status: 504, code: 'upstream_timeout', replayed: true }, idempotency_key: 'same' },
  },
  {
    name: 'post_with_explicit_key_504_then_replayed_504_stops',
    call: 'post',
    idempotency_key: 'key-from-option',
    responses: [err(504, 'api_error', 'upstream_timeout'), err(504, 'api_error', 'upstream_timeout', { replayed: true }), { status: 201 }],
    expect: { attempts: 2, sleeps_ms: [500], outcome: { error: 'APIError', status: 504, code: 'upstream_timeout', replayed: true }, idempotency_key: 'key-from-option' },
  },
  {
    name: 'post_with_auto_key_replayed_500_with_retry_after_not_retried',
    call: 'post',
    responses: [err(500, 'api_error', 'internal_error', { retry_after: '1', replayed: true }), { status: 201 }],
    expect: { attempts: 1, sleeps_ms: [], outcome: { error: 'APIError', status: 500, code: 'internal_error', replayed: true }, idempotency_key: 'same' },
  },
  // A POST with a key is retried only on answers that mean "not executed"
  // (408, 425, 429, 502, 503, 504, any 409 or 5xx except 501 with Retry-After, 409 request_in_progress) and on
  // transport failures. A plain 500 is stored by the API for the key (outcome unknown): never retried.
  {
    name: 'post_with_auto_key_500_not_retried',
    call: 'post',
    responses: [err(500, 'api_error', 'internal_error'), { status: 201 }],
    expect: { attempts: 1, sleeps_ms: [], outcome: { error: 'APIError', status: 500, code: 'internal_error' }, idempotency_key: 'same' },
  },
  {
    name: 'post_with_explicit_key_500_not_retried',
    call: 'post',
    idempotency_key: 'key-from-option',
    responses: [err(500, 'api_error', 'internal_error'), { status: 201 }],
    expect: { attempts: 1, sleeps_ms: [], outcome: { error: 'APIError', status: 500, code: 'internal_error' }, idempotency_key: 'key-from-option' },
  },
  {
    name: 'post_with_auto_key_507_not_retried',
    call: 'post',
    responses: [err(507, 'api_error', 'insufficient_storage'), { status: 201 }],
    expect: { attempts: 1, sleeps_ms: [], outcome: { error: 'APIError', status: 507, code: 'insufficient_storage' }, idempotency_key: 'same' },
  },
  {
    name: 'post_with_auto_key_500_with_retry_after_retried_same_key',
    call: 'post',
    responses: [err(500, 'api_error', 'internal_error', { retry_after: '1' }), { status: 201 }],
    expect: { attempts: 2, sleeps_ms: [1000], outcome: 'ok', idempotency_key: 'same' },
  },
  {
    name: 'post_with_auto_key_501_with_retry_after_not_retried',
    call: 'post',
    responses: [err(501, 'api_error', 'not_implemented', { retry_after: '1' }), { status: 201 }],
    expect: { attempts: 1, sleeps_ms: [], outcome: { error: 'APIError', status: 501, code: 'not_implemented' }, idempotency_key: 'same' },
  },
  {
    name: 'post_with_auto_key_502_retried_same_key',
    call: 'post',
    responses: [err(502, 'api_error', 'upstream_unavailable'), { status: 201 }],
    expect: { attempts: 2, sleeps_ms: [500], outcome: 'ok', idempotency_key: 'same' },
  },
  {
    name: 'post_with_auto_key_503_retried_same_key',
    call: 'post',
    responses: [err(503, 'service_unavailable', 'dependency_unavailable', { retry_after: '2' }), { status: 201 }],
    expect: { attempts: 2, sleeps_ms: [2000], outcome: 'ok', idempotency_key: 'same' },
  },
  {
    name: 'post_with_auto_key_408_retried_same_key',
    call: 'post',
    responses: [err(408, 'invalid_request_error', 'request_timeout'), { status: 201 }],
    expect: { attempts: 2, sleeps_ms: [500], outcome: 'ok', idempotency_key: 'same' },
  },
  {
    name: 'post_with_auto_key_425_retried_same_key',
    call: 'post',
    responses: [err(425, 'invalid_request_error', 'too_early'), { status: 201 }],
    expect: { attempts: 2, sleeps_ms: [500], outcome: 'ok', idempotency_key: 'same' },
  },
  {
    name: 'post_with_auto_key_409_with_retry_after_retried_same_key',
    call: 'post',
    responses: [err(409, 'conflict_error', 'billing_unavailable', { retry_after: '1' }), { status: 201 }],
    expect: { attempts: 2, sleeps_ms: [1000], outcome: 'ok', idempotency_key: 'same' },
  },
  {
    name: 'post_with_auto_key_409_without_retry_after_not_retried',
    call: 'post',
    responses: [err(409, 'conflict_error', 'sync_in_progress'), { status: 201 }],
    expect: { attempts: 1, sleeps_ms: [], outcome: { error: 'ConflictError', status: 409, code: 'sync_in_progress' }, idempotency_key: 'same' },
  },
  {
    name: 'post_with_auto_key_network_error_retried_same_key',
    call: 'post',
    responses: [{ network_error: true }, { status: 201 }],
    expect: { attempts: 2, sleeps_ms: [500], outcome: 'ok', idempotency_key: 'same' },
  },
  {
    name: 'post_without_key_503_with_retry_after_not_retried',
    call: 'post',
    auto_idempotency_key: false,
    responses: [err(503, 'service_unavailable', 'dependency_unavailable', { retry_after: '1' }), { status: 201 }],
    expect: { attempts: 1, sleeps_ms: [], outcome: { error: 'ServiceUnavailableError', status: 503, code: 'dependency_unavailable' }, idempotency_key: 'absent' },
  },
  {
    name: 'post_without_key_408_not_retried',
    call: 'post',
    auto_idempotency_key: false,
    responses: [err(408, 'invalid_request_error', 'request_timeout'), { status: 201 }],
    expect: { attempts: 1, sleeps_ms: [], outcome: { error: 'InvalidRequestError', status: 408, code: 'request_timeout' }, idempotency_key: 'absent' },
  },
  // GET / DELETE keep the earlier rules: every 5xx except 501, 429, 409 request_in_progress; no other 4xx.
  {
    name: 'get_500_retried',
    call: 'get',
    responses: [err(500, 'api_error', 'internal_error'), { status: 200 }],
    expect: { attempts: 2, sleeps_ms: [500], outcome: 'ok' },
  },
  {
    name: 'delete_500_retried',
    call: 'delete',
    responses: [err(500, 'api_error', 'internal_error'), { status: 200 }],
    expect: { attempts: 2, sleeps_ms: [500], outcome: 'ok' },
  },
  // The read-type methods are retried on 408 and 425 too ("not executed, try again").
  {
    name: 'get_408_retried',
    call: 'get',
    responses: [err(408, 'invalid_request_error', 'request_timeout'), { status: 200 }],
    expect: { attempts: 2, sleeps_ms: [500], outcome: 'ok' },
  },
  {
    name: 'get_425_retried',
    call: 'get',
    responses: [err(425, 'invalid_request_error', 'too_early'), { status: 200 }],
    expect: { attempts: 2, sleeps_ms: [500], outcome: 'ok' },
  },
  {
    name: 'delete_408_retried',
    call: 'delete',
    responses: [err(408, 'invalid_request_error', 'request_timeout'), { status: 200 }],
    expect: { attempts: 2, sleeps_ms: [500], outcome: 'ok' },
  },
  {
    name: 'get_408_retries_exhausted',
    call: 'get',
    max_retries: 1,
    responses: [err(408, 'invalid_request_error', 'request_timeout'), err(408, 'invalid_request_error', 'request_timeout')],
    expect: { attempts: 2, sleeps_ms: [500], outcome: { error: 'InvalidRequestError', status: 408, code: 'request_timeout' } },
  },
  {
    name: 'get_400_not_retried',
    call: 'get',
    responses: [err(400, 'invalid_request_error', 'validation_failed'), { status: 200 }],
    expect: { attempts: 1, sleeps_ms: [], outcome: { error: 'InvalidRequestError', status: 400, code: 'validation_failed' } },
  },
  {
    name: 'get_409_with_retry_after_not_retried',
    call: 'get',
    responses: [err(409, 'conflict_error', 'billing_unavailable', { retry_after: '1' }), { status: 200 }],
    expect: { attempts: 1, sleeps_ms: [], outcome: { error: 'ConflictError', status: 409, code: 'billing_unavailable' } },
  },
  {
    name: 'post_with_explicit_key_503_retried_same_key',
    call: 'post',
    idempotency_key: 'key-from-option',
    responses: [err(503, 'service_unavailable', 'service_unavailable'), { status: 201 }],
    expect: { attempts: 2, sleeps_ms: [500], outcome: 'ok', idempotency_key: 'key-from-option' },
  },
  {
    name: 'post_without_key_504_not_retried',
    call: 'post',
    auto_idempotency_key: false,
    responses: [err(504, 'api_error', 'upstream_timeout')],
    expect: { attempts: 1, sleeps_ms: [], outcome: { error: 'APIError', status: 504, code: 'upstream_timeout' }, idempotency_key: 'absent' },
  },
  {
    name: 'post_without_key_502_not_retried',
    call: 'post',
    auto_idempotency_key: false,
    responses: [err(502, 'api_error', 'upstream_unavailable')],
    expect: { attempts: 1, sleeps_ms: [], outcome: { error: 'APIError', status: 502, code: 'upstream_unavailable' }, idempotency_key: 'absent' },
  },
  {
    name: 'post_without_key_500_not_retried',
    call: 'post',
    auto_idempotency_key: false,
    responses: [err(500, 'api_error', 'internal_error')],
    expect: { attempts: 1, sleeps_ms: [], outcome: { error: 'APIError', status: 500, code: 'internal_error' }, idempotency_key: 'absent' },
  },
  {
    name: 'post_without_key_network_error_not_retried',
    call: 'post',
    auto_idempotency_key: false,
    responses: [{ network_error: true }],
    expect: { attempts: 1, sleeps_ms: [], outcome: { error: 'APIConnectionError' }, idempotency_key: 'absent' },
  },
  {
    name: 'post_without_key_429_retried',
    call: 'post',
    auto_idempotency_key: false,
    responses: [err(429, 'rate_limit_error', 'rate_limited', { retry_after: '1' }), { status: 201 }],
    expect: { attempts: 2, sleeps_ms: [1000], outcome: 'ok', idempotency_key: 'absent' },
  },
  {
    name: 'post_409_request_in_progress_retried_same_key',
    call: 'post',
    responses: [err(409, 'idempotency_error', 'request_in_progress', { retry_after: '2' }), { status: 201 }],
    expect: { attempts: 2, sleeps_ms: [2000], outcome: 'ok', idempotency_key: 'same' },
  },
  // 409 request_in_progress = the first request with this key still runs (up to 30 s; the edge gives up at
  // 35 s; the key's lock lasts 120 s). A request with a key keeps asking with the SAME key, honouring Retry-After,
  // NOT bounded by max_retries, until the call's wait budget (max_retry_time, 60 s by default) is spent; then
  // IdempotencyError request_in_progress whose message says the request may still complete (check with a GET).
  // max_retries 0 = the caller opted out: no wait at all. `message_includes`: parts the error message must contain.
  {
    name: 'post_409_request_in_progress_three_times_then_ok',
    call: 'post',
    responses: [...inProgress(3, '2'), { status: 201 }],
    expect: { attempts: 4, sleeps_ms: [2000, 2000, 2000], outcome: 'ok', idempotency_key: 'same' },
  },
  {
    name: 'post_409_request_in_progress_until_the_default_budget_ends',
    call: 'post',
    responses: [...inProgress(31, '2'), { status: 201 }],
    expect: {
      attempts: 31,
      sleeps_ms: Array(30).fill(2000),
      outcome: { error: 'IdempotencyError', status: 409, code: 'request_in_progress', message_includes: inProgressMessage('60') },
      idempotency_key: 'same',
    },
  },
  {
    name: 'post_409_request_in_progress_until_a_short_budget_ends',
    call: 'post',
    max_retry_time_ms: 5000,
    responses: [...inProgress(5, '2'), { status: 201 }],
    expect: {
      attempts: 4,
      sleeps_ms: [2000, 2000, 1000],
      outcome: { error: 'IdempotencyError', status: 409, code: 'request_in_progress', message_includes: inProgressMessage('5') },
      idempotency_key: 'same',
    },
  },
  {
    name: 'post_409_request_in_progress_max_retries_zero_raises_at_once',
    call: 'post',
    max_retries: 0,
    responses: [...inProgress(1, '2'), { status: 201 }],
    expect: {
      attempts: 1,
      sleeps_ms: [],
      outcome: { error: 'IdempotencyError', status: 409, code: 'request_in_progress', message_includes: IN_PROGRESS_MESSAGE },
      idempotency_key: 'same',
    },
  },
  {
    name: 'post_409_request_in_progress_explicit_key_kept',
    call: 'post',
    idempotency_key: 'key-from-option',
    responses: [...inProgress(4, '1'), { status: 201 }],
    expect: { attempts: 5, sleeps_ms: [1000, 1000, 1000, 1000], outcome: 'ok', idempotency_key: 'key-from-option' },
  },
  {
    name: 'post_409_request_in_progress_retry_after_honoured',
    call: 'post',
    responses: [...inProgress(1, '5'), ...inProgress(1, '3'), ...inProgress(1, '1'), { status: 201 }],
    expect: { attempts: 4, sleeps_ms: [5000, 3000, 1000], outcome: 'ok', idempotency_key: 'same' },
  },
  // Every request_in_progress wait is at least 1 s (min_in_progress_wait_ms): the backoff's 0.5 s becomes 1 s.
  {
    name: 'post_409_request_in_progress_without_retry_after_uses_backoff',
    call: 'post',
    responses: [...inProgress(4), { status: 201 }],
    expect: { attempts: 5, sleeps_ms: [1000, 1000, 2000, 4000], outcome: 'ok', idempotency_key: 'same' },
  },
  // A Retry-After of 0, a date in the past or a tiny fraction must not turn the wait into a request flood:
  // each wait is at least 1 s, so the default 60 s budget allows at most 61 attempts. When less than 1 s of the
  // budget is left the wait ends (IdempotencyError) instead of sleeping less.
  {
    name: 'post_409_request_in_progress_retry_after_zero_waits_one_second',
    call: 'post',
    responses: [...inProgress(2, '0'), { status: 201 }],
    expect: { attempts: 3, sleeps_ms: [1000, 1000], outcome: 'ok', idempotency_key: 'same' },
  },
  {
    name: 'post_409_request_in_progress_retry_after_zero_until_the_default_budget_ends',
    call: 'post',
    responses: [...inProgress(62, '0'), { status: 201 }],
    expect: {
      attempts: 61,
      sleeps_ms: Array(60).fill(1000),
      outcome: { error: 'IdempotencyError', status: 409, code: 'request_in_progress', message_includes: inProgressMessage('60') },
      idempotency_key: 'same',
    },
  },
  {
    name: 'post_409_request_in_progress_retry_after_past_date_waits_one_second',
    call: 'post',
    max_retry_time_ms: 3000,
    responses: [...inProgress(5, 'Mon, 15 Dec 2025 09:59:00 GMT'), { status: 201 }],
    expect: {
      attempts: 4,
      sleeps_ms: [1000, 1000, 1000],
      outcome: { error: 'IdempotencyError', status: 409, code: 'request_in_progress', message_includes: inProgressMessage('3') },
      idempotency_key: 'same',
    },
  },
  {
    name: 'post_409_request_in_progress_retry_after_fraction_waits_one_second',
    call: 'post',
    max_retry_time_ms: 3500,
    responses: [...inProgress(5, '0.001'), { status: 201 }],
    expect: {
      attempts: 4,
      sleeps_ms: [1000, 1000, 1000],
      outcome: { error: 'IdempotencyError', status: 409, code: 'request_in_progress', message_includes: inProgressMessage('3') },
      idempotency_key: 'same',
    },
  },
  {
    name: 'post_409_request_in_progress_budget_under_one_second_does_not_wait',
    call: 'post',
    max_retry_time_ms: 800,
    responses: [...inProgress(2, '0'), { status: 201 }],
    expect: {
      attempts: 1,
      sleeps_ms: [],
      outcome: { error: 'IdempotencyError', status: 409, code: 'request_in_progress', message_includes: inProgressMessage('0') },
      idempotency_key: 'same',
    },
  },
  // Budget boundaries: both SDKs keep the budget in milliseconds with the same
  // operations, so a budget that is used up to the exact millisecond gives the same answer in both (the Python SDK
  // used to compute 2.3 s - 1.3 s = 0.9999999999999998 s and stop one attempt early). Attempt times are counted in
  // whole microseconds in both.
  {
    name: 'post_409_request_in_progress_budget_boundary_exactly_one_second_left_waits',
    call: 'post',
    max_retry_time_ms: 2300,
    responses: [...inProgress(1, '0'), ...slowInProgress(1, '0', 300), { status: 201 }],
    expect: { attempts: 3, sleeps_ms: [1000, 1000], outcome: 'ok', idempotency_key: 'same' },
  },
  {
    name: 'post_409_request_in_progress_budget_boundary_just_under_one_second_left_gives_up',
    call: 'post',
    max_retry_time_ms: 2300,
    responses: [...inProgress(1, '0'), ...slowInProgress(1, '0', 301), { status: 201 }],
    expect: {
      attempts: 2,
      sleeps_ms: [1000],
      outcome: { error: 'IdempotencyError', status: 409, code: 'request_in_progress', message_includes: inProgressMessage('1.301') },
      idempotency_key: 'same',
    },
  },
  {
    name: 'post_502_after_request_in_progress_budget_boundary_nothing_left_not_retried',
    call: 'post',
    max_retry_time_ms: 2600,
    responses: [
      ...inProgress(1, '0'),
      ...slowInProgress(1, '0', 300),
      { ...err(502, 'api_error', 'upstream_unavailable'), attempt_ms: 300 },
      { status: 201 },
    ],
    expect: { attempts: 3, sleeps_ms: [1000, 1000], outcome: { error: 'APIError', status: 502, code: 'upstream_unavailable' }, idempotency_key: 'same' },
  },
  {
    name: 'post_502_after_request_in_progress_budget_boundary_one_millisecond_left_retried',
    call: 'post',
    max_retry_time_ms: 2601,
    responses: [
      ...inProgress(1, '0'),
      ...slowInProgress(1, '0', 300),
      { ...err(502, 'api_error', 'upstream_unavailable'), attempt_ms: 300 },
      { status: 201 },
    ],
    expect: { attempts: 4, sleeps_ms: [1000, 1000, 1], outcome: 'ok', idempotency_key: 'same' },
  },
  // From the first request_in_progress answer on, the time each later attempt takes counts against the budget
  // too (a wall-clock bound): with attempts of 10 s and Retry-After 2 the wait ends after 60 s (6 attempts), not after
  // 30 sleeps (31 attempts of up to timeout_ms each). The first attempt's own time is not counted.
  {
    name: 'post_409_request_in_progress_wait_counts_attempt_time',
    call: 'post',
    responses: [...slowInProgress(7, '2', 10000), { status: 201 }],
    expect: {
      attempts: 6,
      sleeps_ms: [2000, 2000, 2000, 2000, 2000],
      outcome: { error: 'IdempotencyError', status: 409, code: 'request_in_progress', message_includes: inProgressMessage('60') },
      idempotency_key: 'same',
    },
  },
  {
    name: 'post_409_request_in_progress_then_attempt_time_counts_for_later_retries',
    call: 'post',
    max_retries: 5,
    responses: [
      ...slowInProgress(1, '2', 25000),
      { ...err(502, 'api_error', 'upstream_unavailable'), attempt_ms: 25000 },
      { ...err(502, 'api_error', 'upstream_unavailable'), attempt_ms: 25000 },
      { ...err(502, 'api_error', 'upstream_unavailable'), attempt_ms: 25000 },
      { status: 201 },
    ],
    expect: { attempts: 4, sleeps_ms: [2000, 1000, 2000], outcome: { error: 'APIError', status: 502, code: 'upstream_unavailable' }, idempotency_key: 'same' },
  },
  // Without a request_in_progress answer the budget counts the sleeps only (each attempt is bounded by timeout_ms).
  {
    name: 'get_attempt_time_not_counted_without_request_in_progress',
    call: 'get',
    responses: [
      { ...err(503, 'service_unavailable', 'service_unavailable'), attempt_ms: 40000 },
      { ...err(503, 'service_unavailable', 'service_unavailable'), attempt_ms: 40000 },
      { status: 200, attempt_ms: 40000 },
    ],
    expect: { attempts: 3, sleeps_ms: [500, 1000], outcome: 'ok' },
  },
  {
    name: 'post_409_request_in_progress_waits_do_not_use_max_retries',
    call: 'post',
    responses: [...inProgress(3, '2'), err(502, 'api_error', 'upstream_unavailable'), err(502, 'api_error', 'upstream_unavailable'), { status: 201 }],
    expect: { attempts: 6, sleeps_ms: [2000, 2000, 2000, 4000, 8000], outcome: 'ok', idempotency_key: 'same' },
  },
  {
    name: 'post_409_request_in_progress_shares_the_budget_with_other_waits',
    call: 'post',
    responses: [err(503, 'service_unavailable', 'dependency_unavailable', { retry_after: '55' }), ...inProgress(5, '2'), { status: 201 }],
    expect: {
      attempts: 5,
      sleeps_ms: [55000, 2000, 2000, 1000],
      outcome: { error: 'IdempotencyError', status: 409, code: 'request_in_progress', message_includes: inProgressMessage('60') },
      idempotency_key: 'same',
    },
  },
  {
    name: 'post_without_key_409_request_in_progress_bounded_by_max_retries',
    call: 'post',
    auto_idempotency_key: false,
    responses: [...inProgress(3, '2'), { status: 201 }],
    expect: { attempts: 3, sleeps_ms: [2000, 2000], outcome: { error: 'IdempotencyError', status: 409, code: 'request_in_progress' }, idempotency_key: 'absent' },
  },
  {
    name: 'get_network_error_retried',
    call: 'get',
    responses: [{ network_error: true }, { status: 200 }],
    expect: { attempts: 2, sleeps_ms: [500], outcome: 'ok' },
  },
  {
    name: 'get_501_not_retried',
    call: 'get',
    responses: [err(501, 'api_error', 'not_implemented')],
    expect: { attempts: 1, sleeps_ms: [], outcome: { error: 'APIError', status: 501, code: 'not_implemented' } },
  },
  {
    name: 'get_retries_exhausted',
    call: 'get',
    max_retries: 2,
    responses: [err(500, 'api_error', 'internal_error'), err(500, 'api_error', 'internal_error'), err(500, 'api_error', 'internal_error')],
    expect: { attempts: 3, sleeps_ms: [500, 1000], outcome: { error: 'APIError', status: 500, code: 'internal_error' } },
  },
  {
    name: 'retry_after_seconds_used',
    call: 'get',
    responses: [err(503, 'service_unavailable', 'service_unavailable', { retry_after: '2' }), { status: 200 }],
    expect: { attempts: 2, sleeps_ms: [2000], outcome: 'ok' },
  },
  {
    name: 'retry_after_clamped_to_remaining_budget',
    call: 'get',
    max_retry_time_ms: 1500,
    responses: [err(503, 'service_unavailable', 'service_unavailable', { retry_after: '30' }), { status: 200 }],
    expect: { attempts: 2, sleeps_ms: [1500], outcome: 'ok' },
  },
  {
    name: 'retry_budget_exhausted',
    call: 'get',
    max_retries: 5,
    max_retry_time_ms: 1000,
    responses: [err(500, 'api_error', 'internal_error'), err(500, 'api_error', 'internal_error'), err(500, 'api_error', 'internal_error')],
    expect: { attempts: 3, sleeps_ms: [500, 500], outcome: { error: 'APIError', status: 500, code: 'internal_error' } },
  },
  {
    name: 'retry_budget_zero_disables_retries',
    call: 'get',
    max_retry_time_ms: 0,
    responses: [err(503, 'service_unavailable', 'service_unavailable')],
    expect: { attempts: 1, sleeps_ms: [], outcome: { error: 'ServiceUnavailableError', status: 503, code: 'service_unavailable' } },
  },
  {
    name: 'max_retries_zero',
    call: 'get',
    max_retries: 0,
    responses: [err(503, 'service_unavailable', 'service_unavailable')],
    expect: { attempts: 1, sleeps_ms: [], outcome: { error: 'ServiceUnavailableError', status: 503, code: 'service_unavailable' } },
  },
  {
    name: 'delete_retried_then_404_is_not_found',
    call: 'delete',
    responses: [err(503, 'service_unavailable', 'service_unavailable'), err(404, 'not_found_error', 'resource_missing')],
    expect: { attempts: 2, sleeps_ms: [500], outcome: { error: 'NotFoundError', status: 404, code: 'resource_missing' } },
  },
  // A 503 is ServiceUnavailableError (and retried) whatever error.type says; other 5xx are APIError.
  {
    name: 'get_503_api_error_type_is_service_unavailable',
    call: 'get',
    max_retries: 0,
    responses: [err(503, 'api_error', 'service_unavailable')],
    expect: { attempts: 1, sleeps_ms: [], outcome: { error: 'ServiceUnavailableError', status: 503, code: 'service_unavailable' } },
  },
  {
    name: 'get_503_api_error_type_retried',
    call: 'get',
    responses: [err(503, 'api_error', 'service_unavailable'), { status: 200 }],
    expect: { attempts: 2, sleeps_ms: [500], outcome: 'ok' },
  },
  {
    name: 'get_504_with_another_type_is_api_error',
    call: 'get',
    max_retries: 0,
    responses: [err(504, 'service_unavailable', 'upstream_timeout')],
    expect: { attempts: 1, sleeps_ms: [], outcome: { error: 'APIError', status: 504, code: 'upstream_timeout' } },
  },
  // `timeout` = "headers" (no response at all within timeout_ms) or "body" (headers arrive, then the
  // body stalls). Both are APITimeoutError and follow the same retry rules.
  {
    name: 'get_timeout_before_headers_retried',
    call: 'get',
    timeout_ms: 200,
    responses: [{ timeout: 'headers' }, { status: 200 }],
    expect: { attempts: 2, sleeps_ms: [500], outcome: 'ok' },
  },
  {
    name: 'get_timeout_while_reading_body_retried',
    call: 'get',
    timeout_ms: 200,
    responses: [{ timeout: 'body' }, { status: 200 }],
    expect: { attempts: 2, sleeps_ms: [500], outcome: 'ok' },
  },
  {
    name: 'get_timeout_while_reading_body_exhausted',
    call: 'get',
    timeout_ms: 200,
    max_retries: 1,
    responses: [{ timeout: 'body' }],
    expect: { attempts: 2, sleeps_ms: [500], outcome: { error: 'APITimeoutError' } },
  },
  {
    name: 'post_with_auto_key_body_timeout_retried_same_key',
    call: 'post',
    timeout_ms: 200,
    responses: [{ timeout: 'body' }, { status: 201 }],
    expect: { attempts: 2, sleeps_ms: [500], outcome: 'ok', idempotency_key: 'same' },
  },
  {
    name: 'post_without_key_body_timeout_not_retried',
    call: 'post',
    timeout_ms: 200,
    auto_idempotency_key: false,
    responses: [{ timeout: 'body' }],
    expect: { attempts: 1, sleeps_ms: [], outcome: { error: 'APITimeoutError' }, idempotency_key: 'absent' },
  },
  // A 3xx is an error and is never followed, even with an HTTP client that follows redirects by
  // default (`client_follows_redirects`: Python passes httpx.Client(follow_redirects=True); JS's mock fetch
  // follows unless the SDK asks for redirect: 'manual').
  {
    name: 'redirect_is_an_error_never_followed',
    call: 'get',
    client_follows_redirects: true,
    responses: [{ status: 302, location: 'https://evil.example/steal' }, { status: 200 }],
    expect: { attempts: 1, sleeps_ms: [], outcome: { error: 'AtrapaError', status: 302 } },
  },
  {
    name: 'redirect_on_delete_is_an_error_never_followed',
    call: 'delete',
    client_follows_redirects: true,
    responses: [{ status: 307, location: 'https://evil.example/steal' }, { status: 200 }],
    expect: { attempts: 1, sleeps_ms: [], outcome: { error: 'AtrapaError', status: 307 } },
  },
];

// ---------------------------------------------------------------------------------------------
// How the request_in_progress error states the retry budget used ("the SDK gave up after using <text> s of its
// retry budget"). `waited_ms` is rounded half up to whole milliseconds, then written as seconds with at most
// 3 decimals, no trailing zeros and no exponent. JS formatWaitedSeconds(ms) and Python format_waited(ms) must return `text` byte for byte.
// ---------------------------------------------------------------------------------------------
const inProgressWaited = [
  { waited_ms: 0, text: '0' },
  { waited_ms: 0.4, text: '0' },
  { waited_ms: 0.6, text: '0.001' },
  { waited_ms: 100, text: '0.1' },
  { waited_ms: 1000, text: '1' },
  { waited_ms: 1500.4, text: '1.5' },
  { waited_ms: 6000, text: '6' },
  { waited_ms: 59999.6, text: '60' },
  { waited_ms: 60000, text: '60' },
  { waited_ms: 61250, text: '61.25' },
  { waited_ms: 1000001, text: '1000.001' },
  { waited_ms: 1234567, text: '1234.567' },
  { waited_ms: 1234567.89, text: '1234.568' },
  { waited_ms: 3600010, text: '3600.01' },
  { waited_ms: 123456789012345, text: '123456789012.345' },
  { waited_ms: 1e21, text: '1000000000000000000' },
];

// ---------------------------------------------------------------------------------------------
// The error class of a non-2xx response, one rule in both SDKs. A 5xx is classed by its status
// alone (503 -> ServiceUnavailableError, any other 5xx -> APIError) whatever error.type says; below 500 a
// known error.type wins, then the status, else AtrapaError. `body`: { type?, code? } (the standard Error
// JSON), "text" (a non-JSON body) or null (empty).
// ---------------------------------------------------------------------------------------------
const mapping = (status, body, expect) => ({ status, body, expect });
const errorMapping = [
  mapping(503, { type: 'service_unavailable', code: 'atrapa_disabled' }, 'ServiceUnavailableError'),
  mapping(503, { type: 'service_unavailable', code: 'service_unavailable' }, 'ServiceUnavailableError'),
  mapping(503, { type: 'api_error', code: 'service_unavailable' }, 'ServiceUnavailableError'),
  mapping(503, { type: 'invalid_request_error', code: 'x' }, 'ServiceUnavailableError'),
  mapping(503, null, 'ServiceUnavailableError'),
  mapping(503, 'text', 'ServiceUnavailableError'),
  mapping(502, { type: 'api_error', code: 'upstream_unavailable' }, 'APIError'),
  mapping(504, { type: 'api_error', code: 'upstream_timeout' }, 'APIError'),
  mapping(502, 'text', 'APIError'),
  mapping(504, null, 'APIError'),
  mapping(504, { type: 'service_unavailable', code: 'upstream_timeout' }, 'APIError'),
  mapping(500, { type: 'api_error', code: 'internal_error' }, 'APIError'),
  mapping(500, { type: 'invalid_request_error', code: 'x' }, 'APIError'),
  mapping(501, { type: 'api_error', code: 'not_implemented' }, 'APIError'),
  mapping(599, null, 'APIError'),
  mapping(400, { type: 'invalid_request_error', code: 'validation_failed' }, 'InvalidRequestError'),
  mapping(400, { type: 'not_found_error', code: 'x' }, 'NotFoundError'),
  mapping(400, { type: 'brand_new_error', code: 'x' }, 'InvalidRequestError'),
  mapping(400, { type: 'constructor', code: 'x' }, 'InvalidRequestError'),
  mapping(400, { type: '__proto__', code: 'x' }, 'InvalidRequestError'),
  mapping(400, { type: 'toString', code: 'x' }, 'InvalidRequestError'),
  mapping(401, null, 'AuthenticationError'),
  mapping(403, { type: 'permission_error', code: 'origin_not_allowed' }, 'PermissionDeniedError'),
  mapping(404, 'text', 'NotFoundError'),
  mapping(409, { type: 'conflict_error', code: 'sync_in_progress' }, 'ConflictError'),
  mapping(409, { type: 'idempotency_error', code: 'request_in_progress' }, 'IdempotencyError'),
  mapping(409, null, 'ConflictError'),
  mapping(422, null, 'IdempotencyError'),
  mapping(429, { type: 'rate_limit_error', code: 'rate_limited' }, 'RateLimitError'),
  mapping(429, { type: 'service_unavailable', code: 'x' }, 'ServiceUnavailableError'),
  mapping(418, null, 'AtrapaError'),
  mapping(302, null, 'AtrapaError'),
];

// ---------------------------------------------------------------------------------------------
// Query values (sent as `created_after` of invoices.list). `expected` = the exact query string, or
// `error: "invalid_query"` = ValidationError before any request.
//   aware_datetime: a point in time with a UTC offset (JS: a Date; Python: an aware datetime). Sent in UTC with
//                   milliseconds and Z, exactly what JS Date.toISOString() sends (microseconds are truncated).
//   naive_datetime / date: Python only (JS has no such values): refused.
//   invalid_date: JS only (new Date(NaN)): refused.
//   string / number / boolean: sent unchanged (percent-encoded).
// ---------------------------------------------------------------------------------------------
const dt = (year, month, day, hour, minute, second, microsecond, offset_minutes) => ({
  year, month, day, hour, minute, second, microsecond, offset_minutes,
});
const queryValues = [
  { name: 'utc_midnight', kind: 'aware_datetime', value: dt(2026, 12, 1, 0, 0, 0, 0, 0), expected: 'created_after=2026-12-01T00%3A00%3A00.000Z' },
  { name: 'plus_two_hours_to_utc', kind: 'aware_datetime', value: dt(2026, 12, 1, 0, 0, 0, 0, 120), expected: 'created_after=2026-11-30T22%3A00%3A00.000Z' },
  { name: 'minus_offset_crosses_year', kind: 'aware_datetime', value: dt(2026, 12, 31, 23, 30, 0, 0, -90), expected: 'created_after=2027-01-01T01%3A00%3A00.000Z' },
  { name: 'milliseconds_kept', kind: 'aware_datetime', value: dt(2026, 6, 15, 8, 5, 9, 123000, 0), expected: 'created_after=2026-06-15T08%3A05%3A09.123Z' },
  { name: 'microseconds_truncated', kind: 'aware_datetime', value: dt(2026, 6, 15, 8, 5, 9, 123999, 0), expected: 'created_after=2026-06-15T08%3A05%3A09.123Z' },
  { name: 'year_one', kind: 'aware_datetime', value: dt(1, 1, 1, 12, 0, 0, 0, 0), expected: 'created_after=0001-01-01T12%3A00%3A00.000Z' },
  { name: 'naive_datetime', kind: 'naive_datetime', value: dt(2026, 12, 1, 0, 0, 0, 0, null), error: 'invalid_query' },
  { name: 'date_only', kind: 'date', value: { year: 2026, month: 12, day: 1 }, error: 'invalid_query' },
  { name: 'invalid_date', kind: 'invalid_date', value: null, error: 'invalid_query' },
  { name: 'string_with_offset_unchanged', kind: 'string', value: '2026-12-01T00:00:00+02:00', expected: 'created_after=2026-12-01T00%3A00%3A00%2B02%3A00' },
  { name: 'string_z_unchanged', kind: 'string', value: '2026-12-01T00:00:00Z', expected: 'created_after=2026-12-01T00%3A00%3A00Z' },
  { name: 'date_string_unchanged', kind: 'string', value: '2026-12-01', expected: 'created_after=2026-12-01' },
  { name: 'number', kind: 'number', value: 5, expected: 'created_after=5' },
  { name: 'boolean_true', kind: 'boolean', value: true, expected: 'created_after=true' },
  { name: 'boolean_false', kind: 'boolean', value: false, expected: 'created_after=false' },
];

// ---------------------------------------------------------------------------------------------
// The first page of a list is fetched once and shared, but only a success is kept: after a failed
// first page, taking the first page again asks the API again. `takes` = what each take of the first page
// gives (JS: `await list`; Python: `.page()` / `await pager`). No SDK retries (max_retries 0).
// ---------------------------------------------------------------------------------------------
const firstPageMemo = [
  {
    name: 'failure_is_not_kept',
    responses: [err(500, 'api_error', 'internal_error'), { status: 200 }, err(500, 'api_error', 'internal_error')],
    expect: { takes: [{ error: 'APIError' }, 'ok', 'ok'], requests: 2 },
  },
  {
    name: 'success_is_kept',
    responses: [{ status: 200 }, err(500, 'api_error', 'internal_error')],
    expect: { takes: ['ok', 'ok'], requests: 1 },
  },
];

// ---------------------------------------------------------------------------------------------
// API keys. An invalid key is refused when the client is built (ValidationError, code invalid_api_key,
// before any request) and no part of the error (message, str/repr, cause, args) contains the key. Valid = printable
// ASCII without whitespace (^[\x21-\x7e]+$). Each invalid key embeds a recognisable secret-looking part.
// ---------------------------------------------------------------------------------------------
const apiKeys = [
  { key: 'atr_live_0123456789abcdefABCDEF', valid: true },
  { key: 'atr_test_x!#$%&()*+,-./:;<=>?@[]^_{|}~', valid: true },
  { key: 'atr_live_SECRETPART123\n', valid: false, why: 'trailing newline (a key read from a file)' },
  { key: 'atr_live_SECRETPART123\r\nX-Evil: 1', valid: false, why: 'CRLF header injection' },
  { key: 'atr_live_SECRET PART123', valid: false, why: 'space' },
  { key: 'atr_live_SECRETPART123\t', valid: false, why: 'tab' },
  { key: ' atr_live_SECRETPART123', valid: false, why: 'leading space' },
  { key: 'atr_live_SECRETPÄRT123', valid: false, why: 'non-ASCII letter' },
  { key: 'atr_live_SECRETPART123\u00a0', valid: false, why: 'no-break space' },
  { key: 'atr_live_SECRET\u0000PART123', valid: false, why: 'NUL' },
  { key: 'atr_live_SECRETPART123\u007f', valid: false, why: 'DEL' },
  { key: 'atr_live_SECRETPART123😀', valid: false, why: 'emoji' },
];

// ---------------------------------------------------------------------------------------------
// Parity sweep: defaults both SDKs must share (each suite compares its own constants with these).
// ---------------------------------------------------------------------------------------------
const defaults = {
  base_url: 'https://vualapp.com/atrapapp/api/v1',
  timeout_ms: 60000,
  timeout_scope: 'whole attempt: request, response headers and the complete body',
  max_retries: 2,
  max_retry_time_ms: 60000,
  initial_retry_delay_ms: 500,
  max_retry_delay_ms: 8000,
  max_jitter_fraction: 0.25,
  idempotent_methods: ['DELETE', 'GET', 'HEAD', 'OPTIONS', 'PUT'],
  // Statuses on which a POST with an Idempotency-Key is retried (besides any 409 or 5xx except 501
  // that carries Retry-After, and 409 request_in_progress). Never a plain 500.
  post_retry_statuses: [408, 425, 429, 502, 503, 504],
  // The read-type methods (idempotent_methods) are retried on these 4xx and on every 5xx except 501.
  read_retry_4xx: [408, 425],
  // A 409 request_in_progress of a request with a key is waited for within max_retry_time_ms (not counted
  // against max_retries); max_retries 0 turns the wait off. From the first such answer on, the attempts' time
  // counts against the budget too. Each such wait is at least min_in_progress_wait_ms.
  in_progress_wait_budget: 'max_retry_time_ms',
  min_in_progress_wait_ms: 1000,
  auto_idempotency_key: true,
  max_id_length: 256,
  signature_tolerance_seconds: 300,
  user_agent: { js: 'atrapa-node/<version>', python: 'atrapa-python/<version>' },
};

// ---------------------------------------------------------------------------------------------
// Auto-pagination (iterate every item of users.list). Each page: number of items, has_more,
// next_cursor. `expect.items` = items yielded before stopping, `requests` = pages fetched,
// `error` = null or "pagination_loop" (the SDK's AtrapaError code).
// ---------------------------------------------------------------------------------------------
const page = (items, has_more, next_cursor) => ({ items, has_more, next_cursor });
const pagination = [
  { name: 'normal', pages: [page(2, true, 'c1'), page(1, false, null)], expect: { items: 3, requests: 2, error: null } },
  { name: 'has_more_without_cursor_stops', pages: [page(1, true, null)], expect: { items: 1, requests: 1, error: null } },
  { name: 'one_empty_page_is_tolerated', pages: [page(0, true, 'c1'), page(1, false, null)], expect: { items: 1, requests: 2, error: null } },
  { name: 'repeated_cursor', pages: [page(1, true, 'c1'), page(1, true, 'c1')], expect: { items: 2, requests: 2, error: 'pagination_loop' } },
  { name: 'cursor_cycle', pages: [page(1, true, 'c1'), page(1, true, 'c2'), page(1, true, 'c1')], expect: { items: 3, requests: 3, error: 'pagination_loop' } },
  { name: 'starting_cursor_repeated', start_cursor: 'c0', pages: [page(1, true, 'c0')], expect: { items: 1, requests: 1, error: 'pagination_loop' } },
  { name: 'empty_pages_twice', pages: [page(0, true, 'c1'), page(0, true, 'c2')], expect: { items: 0, requests: 2, error: 'pagination_loop' } },
  { name: 'empty_after_items_then_empty', pages: [page(1, true, 'c1'), page(0, true, 'c2'), page(0, true, 'c3')], expect: { items: 1, requests: 3, error: 'pagination_loop' } },
];

const out = {
  description:
    'Client behaviour both SDKs must share (not derived from openapi.json): path ids, base URLs, ' +
    'header precedence, Retry-After parsing and retry scenarios (502/504 rule, body timeouts, ' +
    'redirects, POST retries, request_in_progress wait, 408/425 for reads, ' +
    'in-progress wait floor and wall-clock budget), the in-progress waited text, API keys, error classes, ' +
    'query values, first-page memo and shared ' +
    'defaults. See the comments in the generator.',
  generator: 'test-vectors/generate-client-vectors.mjs',
  defaults,
  path_ids: pathIds,
  api_keys: apiKeys,
  base_urls: baseUrls,
  headers,
  retry_after: retryAfter,
  retries,
  in_progress_waited: inProgressWaited,
  error_mapping: errorMapping,
  query_values: queryValues,
  pagination,
  first_page_memo: firstPageMemo,
};

export const CLIENT_VECTORS_PATH = join(dirname(fileURLToPath(import.meta.url)), 'client.json');
/**
 * The exact text of client.json (the JS suite compares it with the committed file). Every character outside
 * printable ASCII is written as a JSON escape (\uXXXX), so the file is plain ASCII: the invisible and look-alike
 * characters the cases test stay visible to a reader and to text scanners; the parsed values are unchanged.
 */
export const renderClientVectorsText = () =>
  `${JSON.stringify(out, null, 2).replace(/[^\n\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)}\n`;

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  writeFileSync(CLIENT_VECTORS_PATH, renderClientVectorsText());
  console.log(
    `wrote client.json: ${pathIds.length} path ids, ${baseUrls.length} base URLs, ${headers.length} header cases, ` +
      `${retryAfter.length} Retry-After values, ${retries.length} retry scenarios, ${inProgressWaited.length} waited texts, ${errorMapping.length} error classes, ` +
      `${queryValues.length} query values, ${pagination.length} pagination cases, ${firstPageMemo.length} first-page cases`,
  );
}
