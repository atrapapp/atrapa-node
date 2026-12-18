// `npm run gen:vectors`: write test-vectors/requests.json — one request/response example per public
// operation of openapi.json, used by BOTH SDK test suites. Every example is validated against
// the openapi schemas (Ajv, JSON Schema 2020-12) before it is written; the JS suite also checks the
// committed file is identical to a fresh render, so openapi drift fails loudly.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { VECTORS_DIR } from './layout.mjs';
import { createValidator } from './openapi-ajv.mjs';
import { loadSpec, publicOperations } from './public-spec.mjs';

export const VECTORS_PATH = join(VECTORS_DIR, 'requests.json');

/** SDK method names. Python = the same path in snake_case. */
export const SDK_METHODS = {
  createConnectSession: 'connectSessions.create',
  listPlatforms: 'platforms.list',
  listUsers: 'users.list',
  getUser: 'users.get',
  deleteUser: 'users.delete',
  disableUser: 'users.disable',
  enableUser: 'users.enable',
  listUserDestinations: 'users.destinations.list',
  createUserDestination: 'users.destinations.create',
  deleteUserDestination: 'users.destinations.delete',
  listConnections: 'connections.list',
  getConnection: 'connections.get',
  deleteConnection: 'connections.delete',
  syncConnection: 'connections.sync',
  disableConnection: 'connections.disable',
  enableConnection: 'connections.enable',
  listInvoices: 'invoices.list',
  getInvoice: 'invoices.get',
  getInvoiceFile: 'invoices.file',
  listEventSubscriptions: 'eventSubscriptions.list',
  createEventSubscription: 'eventSubscriptions.create',
  deleteEventSubscription: 'eventSubscriptions.delete',
  testEventSubscription: 'eventSubscriptions.test',
  listEvents: 'events.list',
  getEvent: 'events.get',
  resendEvent: 'events.resend',
  getUsage: 'usage.get',
};

export const toSnake = (name) => name.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

// ------------------------------------------------------------------------------------------------
// Fixtures (fake ids, fake data; every object is validated against its schema below)
// ------------------------------------------------------------------------------------------------
const hex = (n) => n.toString(16).padStart(32, '0');
const USR = `usr_${hex(0x1111)}`;
const CONN = `conn_${hex(0x2222)}`;
const INV = `inv_${hex(0x3333)}`;
const DST = `dst_${hex(0x4444)}`;
const ESUB = `esub_${hex(0x5555)}`;
const EVT = `evt_${hex(0x6666)}`;
const CS = `cs_${hex(0x7777)}`;
const DLV = `dlv_${hex(0x8888)}`;
const CREATED = '2026-12-15T10:00:00Z';
const CURSOR = 'eyJ0IjoiMjAyNi0xMi0xNVQxMDowMDowMC4xMjM0NTYiLCJpIjoiMSJ9';

const user = (over = {}) => ({
  id: USR,
  object: 'user',
  external_user_id: 'customer-42',
  name: 'Acme S.L.',
  label: 'enterprise',
  status: 'active',
  sync_blocked_reason: null,
  sync_allowed: true,
  created_at: CREATED,
  ...over,
});
const connection = (over = {}) => ({
  id: CONN,
  object: 'connection',
  user_id: USR,
  platform: 'gmail',
  email: 'billing@acme.example',
  label: 'billing@acme.example',
  status: 'connected',
  sync_blocked_reason: null,
  last_synced_at: '2026-12-15T09:58:00Z',
  last_checked_at: '2026-12-15T09:59:00Z',
  sync_progress: null,
  initial_sync_completed: true,
  history_days: 30,
  created_at: CREATED,
  disable_pending: false,
  ...over,
});
const destination = (over = {}) => ({
  id: DST,
  object: 'destination',
  user_id: USR,
  type: 'webhook',
  status: 'active',
  webhook_url: 'https://hooks.acme.example/atrapa/files',
  emails: null,
  folder_id: null,
  created_at: CREATED,
  ...over,
});
const invoice = (over = {}) => ({
  id: INV,
  object: 'invoice',
  user_id: USR,
  connection_id: CONN,
  platform: 'gmail',
  file_name: 'invoice-2026-0042.pdf',
  document_date: '2026-12-01',
  amount: 121,
  currency_symbol: '€',
  invoice_number: '2026-0042',
  email: { from: 'billing@vendor.example', to: 'billing@acme.example' },
  created_at: CREATED,
  details_status: 'ready',
  details: {
    document_type: 'invoice',
    document_number: '2026-0042',
    issue_date: '2026-12-01',
    due_date: '2026-12-31',
    currency: 'EUR',
    vendor: {
      name: 'Vendor S.A.',
      tax_id: 'ESA00000000',
      address: 'Calle Mayor 1',
      city: 'Madrid',
      postal_code: '28013',
      region: 'Madrid',
      country: 'España',
      email: 'billing@vendor.example',
      phone: null,
      iban: null,
    },
    customer: { name: 'Acme S.L.', tax_id: 'ESB00000000' },
    line_items: [
      { description: 'Subscription December', quantity: 1, unit_price: 100, subtotal: 100, tax_rate: 21, tax_amount: 21 },
    ],
    subtotal: 100,
    tax_amount: 21,
    retention_amount: 15,
    retention_rate: 15,
    total: 106,
  },
  ...over,
});
const subscription = (over = {}) => ({
  id: ESUB,
  object: 'event_subscription',
  url: 'https://api.acme.example/atrapa/events',
  description: 'Production backend',
  event_types: ['invoice.extracted', 'invoice.details_ready'],
  enabled: true,
  secret_hint: 'x9Qa',
  created_at: CREATED,
  ...over,
});
const event = (over = {}) => ({
  id: EVT,
  object: 'event',
  type: 'invoice.extracted',
  api_version: '2026-12-15',
  created_at: CREATED,
  user_id: USR,
  data: { invoice: invoice({ details_status: 'pending', details: null }) },
  ...over,
});
const delivery = (over = {}) => ({
  id: DLV,
  subscription_id: ESUB,
  status: 'succeeded',
  attempts: 1,
  next_attempt_at: null,
  last_attempt_at: '2026-12-15T10:00:01Z',
  last_status_code: 200,
  last_error: null,
  ...over,
});
const list = (data, more = false) => ({ object: 'list', data, has_more: more, next_cursor: more ? CURSOR : null });

/** Per operation: SDK call inputs and the documented response. */
const EXAMPLES = {
  createConnectSession: {
    body: {
      external_user_id: 'customer-42',
      name: 'Acme S.L.',
      label: 'enterprise',
      platforms: ['gmail', 'outlook', 'imap'],
      destinations: ['google_drive'],
      return_url: 'https://app.acme.example/atrapa/return',
      history_days: 30,
    },
    response: {
      id: CS,
      object: 'connect_session',
      url: `https://vualapp.com/atrapapp/connect/${CS}`,
      user_id: USR,
      platforms: ['gmail', 'outlook', 'imap'],
      destinations: ['google_drive'],
      return_url: 'https://app.acme.example/atrapa/return',
      history_days: 30,
      expires_at: '2026-12-15T11:00:00Z',
      created_at: CREATED,
    },
  },
  listPlatforms: {
    response: list([
      { id: 'gmail', object: 'platform', name: 'Gmail', auth: 'oauth' },
      { id: 'outlook', object: 'platform', name: 'Outlook', auth: 'oauth' },
      { id: 'amazon_business', object: 'platform', name: 'Amazon Business', auth: 'oauth' },
      { id: 'meta_ads', object: 'platform', name: 'Meta Ads', auth: 'oauth' },
      { id: 'imap', object: 'platform', name: 'IMAP', auth: 'imap' },
    ]),
  },
  listUsers: {
    query: { limit: 2, external_user_id: 'customer-42', status: 'active' },
    response: list([user()], true),
  },
  getUser: { path: { user_id: USR }, response: user() },
  deleteUser: { path: { user_id: USR }, response: user({ status: 'deleted', external_user_id: null, sync_allowed: false }) },
  disableUser: { path: { user_id: USR }, response: user({ status: 'disabled', sync_allowed: false }) },
  enableUser: { path: { user_id: USR }, response: user() },
  listUserDestinations: {
    path: { user_id: USR },
    query: { limit: 1, cursor: CURSOR },
    response: list([destination()]),
  },
  createUserDestination: {
    path: { user_id: USR },
    body: { type: 'webhook', webhook_url: 'https://hooks.acme.example/atrapa/files' },
    response: destination(),
  },
  deleteUserDestination: { path: { user_id: USR, destination_id: DST }, response: destination({ status: 'deleted' }) },
  listConnections: {
    query: { limit: 10, user_id: USR, platform: 'gmail', status: 'connected' },
    response: list([connection(), connection({ id: `conn_${hex(0x2223)}`, platform: 'meta_ads', email: null, label: 'Acme Ads Account' })]),
  },
  getConnection: { path: { connection_id: CONN }, response: connection() },
  deleteConnection: { path: { connection_id: CONN }, query: { purge: true }, response: connection({ status: 'deleted' }) },
  syncConnection: { path: { connection_id: CONN }, status: 202, response: connection({ status: 'syncing', sync_progress: 0 }) },
  disableConnection: { path: { connection_id: CONN }, response: connection({ status: 'disabled' }) },
  enableConnection: { path: { connection_id: CONN }, response: connection() },
  listInvoices: {
    query: {
      limit: 5,
      user_id: 'self',
      connection_id: CONN,
      created_after: '2026-12-01T00:00:00Z',
      created_before: '2027-01-01T00:00:00Z',
      details_status: 'ready',
    },
    response: list([invoice({ user_id: null })]),
  },
  getInvoice: { path: { invoice_id: INV }, response: invoice() },
  getInvoiceFile: {
    // The SDKs send Accept: application/json, so the API answers 200 JSON instead of the 302.
    path: { invoice_id: INV },
    headers: { Accept: 'application/json' },
    response: {
      url: `https://storage.example/object/sign/invoices/${INV}.pdf?token=signed-test-token`,
      expires_at: '2026-12-15T11:00:00Z',
    },
  },
  listEventSubscriptions: { query: {}, response: list([subscription()]) },
  createEventSubscription: {
    body: {
      url: 'https://api.acme.example/atrapa/events',
      event_types: ['invoice.extracted', 'invoice.details_ready'],
      description: 'Production backend',
    },
    status: 201,
    response: { ...subscription(), secret: `atrsec_${'A'.repeat(39)}x9Qa` },
  },
  deleteEventSubscription: { path: { subscription_id: ESUB }, response: subscription({ enabled: false, deleted: true }) },
  testEventSubscription: {
    path: { subscription_id: ESUB },
    status: 202,
    response: event({ type: 'event.test', user_id: null, data: { message: 'This is a test event from Atrapa.' } }),
  },
  listEvents: { query: { limit: 3, type: 'invoice.extracted', user_id: USR }, response: list([event()]) },
  getEvent: { path: { event_id: EVT }, response: { ...event(), deliveries: [delivery()] } },
  resendEvent: {
    path: { event_id: EVT },
    status: 202,
    response: { ...event(), deliveries: [delivery({ status: 'pending', next_attempt_at: '2026-12-15T10:05:00Z' })] },
  },
  getUsage: {
    query: { month: '2026-12' },
    response: {
      object: 'usage',
      month: '2026-12',
      invoices: 142,
      free_allowance: 100,
      billable_invoices: 42,
      ocr_scans: 140,
      syncs: 380,
      sync_blocked_reason: null,
    },
  },
};

function pathParamNames(path) {
  return [...path.matchAll(/\{([a-z_]+)\}/g)].map((m) => m[1]);
}

/** The JSON response schema of a status: its `$ref` string, or the inline schema (e.g. a `oneOf`). */
function responseSchema(op, status) {
  const schema = op.responses?.[String(status)]?.content?.['application/json']?.schema;
  if (!schema) return undefined;
  return schema.$ref ?? schema;
}

export function renderVectors(spec = loadSpec()) {
  const validator = createValidator(spec);
  const ops = publicOperations(spec);
  const missing = ops.filter((o) => !EXAMPLES[o.operationId] || !SDK_METHODS[o.operationId]).map((o) => o.operationId);
  if (missing.length > 0) throw new Error(`No example/SDK method for: ${missing.join(', ')}`);
  const extra = Object.keys(EXAMPLES).filter((id) => !ops.some((o) => o.operationId === id));
  if (extra.length > 0) throw new Error(`Examples for operations not in openapi.json: ${extra.join(', ')}`);

  const operations = ops.map(({ operationId, method, path, op }) => {
    const ex = EXAMPLES[operationId];
    const names = pathParamNames(path);
    const pathParams = ex.path ?? {};
    if (names.join(',') !== Object.keys(pathParams).join(',')) {
      throw new Error(`${operationId}: path params ${names.join(',')} vs example ${Object.keys(pathParams).join(',')}`);
    }
    const expanded = names.reduce((p, n) => p.replace(`{${n}}`, encodeURIComponent(pathParams[n])), path);
    const successStatus = Object.keys(op.responses).find((s) => /^[23]\d\d$/.test(s));
    const status = ex.status ?? Number(successStatus);
    if (String(status) !== successStatus) throw new Error(`${operationId}: status ${status} vs openapi ${successStatus}`);

    const query = ex.query ?? null;
    const body = ex.body ?? null;
    if (body !== null && !op.requestBody) throw new Error(`${operationId}: example has a body, openapi has none`);
    if (body === null && op.requestBody?.required) throw new Error(`${operationId}: openapi requires a body`);
    const idempotencyKey = method === 'POST' ? `idem-${operationId}` : null;

    validator.validateRequest({ operationId, method, path, op, pathParams, query: query ?? {}, body, idempotencyKey });

    const ref = responseSchema(op, status);
    const responseBody = ex.response;
    if (!ref) throw new Error(`${operationId}: no JSON schema for ${status}`);
    if (typeof ref === 'string') validator.validateRef(ref, responseBody, `${operationId} response`);
    else validator.validateSchema(ref, responseBody, `${operationId} response`);
    const headers = { 'x-request-id': `req_${operationId.toLowerCase().slice(0, 20).padEnd(12, '0')}`, 'RateLimit-Limit': '600', 'RateLimit-Remaining': '599', 'RateLimit-Reset': '42', 'Content-Type': 'application/json' };

    const sdk = SDK_METHODS[operationId];
    const queryStrings = query === null ? {} : Object.fromEntries(Object.entries(query).map(([k, v]) => [k, String(v)]));
    return {
      operation_id: operationId,
      method,
      path,
      sdk: { js: sdk, python: sdk.split('.').map(toSnake).join('.') },
      call: {
        path_params: pathParams,
        query,
        body,
        idempotency_key: idempotencyKey,
      },
      expected_request: {
        method,
        path: expanded,
        query: queryStrings,
        body,
        headers: { ...(ex.headers ?? {}), ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}) },
      },
      response: {
        status,
        headers,
        body: responseBody,
        schema: ref,
      },
      expected_result: responseBody,
    };
  });

  return {
    description:
      'One example per public /v1 operation of openapi.json, shared by the JS and Python SDK tests. ' +
      '`call` = SDK inputs, `expected_request` = what must go on the wire (path relative to the server URL ' +
      'https://…/atrapapp/api), `response` = the mocked reply (validated against `schema`), `expected_result` = what the SDK returns.',
    generator: 'scripts/gen-request-vectors.mjs of the Node.js SDK',
    api_key: `atr_live_TESTKEY0${'a'.repeat(32)}`,
    operations,
  };
}

export function renderVectorsText(spec) {
  return `${JSON.stringify(renderVectors(spec), null, 2)}\n`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const text = renderVectorsText();
  writeFileSync(VECTORS_PATH, text);
  console.log(`wrote ${VECTORS_PATH}`);
}
