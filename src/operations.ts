// One entry per public operation of openapi.json. `test/parity.test.ts` asserts this table, the
// client's methods, openapi.json and test-vectors/requests.json all agree (one method per
// operation, nothing extra), so a route added to or removed from openapi.json fails the tests.

export type HttpMethod = 'GET' | 'POST' | 'DELETE';

export interface OperationSpec {
  method: HttpMethod;
  /** Path as written in openapi.json (relative to the server URL, starts with /v1). */
  path: string;
  /** Dotted method name on the client, e.g. `users.destinations.list`. */
  sdk: string;
}

export const OPERATIONS = {
  createConnectSession: { method: 'POST', path: '/v1/connect/sessions', sdk: 'connectSessions.create' },
  listPlatforms: { method: 'GET', path: '/v1/platforms', sdk: 'platforms.list' },
  listUsers: { method: 'GET', path: '/v1/users', sdk: 'users.list' },
  getUser: { method: 'GET', path: '/v1/users/{user_id}', sdk: 'users.get' },
  deleteUser: { method: 'DELETE', path: '/v1/users/{user_id}', sdk: 'users.delete' },
  disableUser: { method: 'POST', path: '/v1/users/{user_id}/disable', sdk: 'users.disable' },
  enableUser: { method: 'POST', path: '/v1/users/{user_id}/enable', sdk: 'users.enable' },
  listUserDestinations: { method: 'GET', path: '/v1/users/{user_id}/destinations', sdk: 'users.destinations.list' },
  createUserDestination: { method: 'POST', path: '/v1/users/{user_id}/destinations', sdk: 'users.destinations.create' },
  deleteUserDestination: {
    method: 'DELETE',
    path: '/v1/users/{user_id}/destinations/{destination_id}',
    sdk: 'users.destinations.delete',
  },
  listConnections: { method: 'GET', path: '/v1/connections', sdk: 'connections.list' },
  getConnection: { method: 'GET', path: '/v1/connections/{connection_id}', sdk: 'connections.get' },
  deleteConnection: { method: 'DELETE', path: '/v1/connections/{connection_id}', sdk: 'connections.delete' },
  syncConnection: { method: 'POST', path: '/v1/connections/{connection_id}/sync', sdk: 'connections.sync' },
  disableConnection: { method: 'POST', path: '/v1/connections/{connection_id}/disable', sdk: 'connections.disable' },
  enableConnection: { method: 'POST', path: '/v1/connections/{connection_id}/enable', sdk: 'connections.enable' },
  listInvoices: { method: 'GET', path: '/v1/invoices', sdk: 'invoices.list' },
  getInvoice: { method: 'GET', path: '/v1/invoices/{invoice_id}', sdk: 'invoices.get' },
  getInvoiceFile: { method: 'GET', path: '/v1/invoices/{invoice_id}/file', sdk: 'invoices.file' },
  listEventSubscriptions: { method: 'GET', path: '/v1/event-subscriptions', sdk: 'eventSubscriptions.list' },
  createEventSubscription: { method: 'POST', path: '/v1/event-subscriptions', sdk: 'eventSubscriptions.create' },
  deleteEventSubscription: {
    method: 'DELETE',
    path: '/v1/event-subscriptions/{subscription_id}',
    sdk: 'eventSubscriptions.delete',
  },
  testEventSubscription: {
    method: 'POST',
    path: '/v1/event-subscriptions/{subscription_id}/test',
    sdk: 'eventSubscriptions.test',
  },
  listEvents: { method: 'GET', path: '/v1/events', sdk: 'events.list' },
  getEvent: { method: 'GET', path: '/v1/events/{event_id}', sdk: 'events.get' },
  resendEvent: { method: 'POST', path: '/v1/events/{event_id}/resend', sdk: 'events.resend' },
  getUsage: { method: 'GET', path: '/v1/usage', sdk: 'usage.get' },
} as const satisfies Record<string, OperationSpec>;

export type OperationId = keyof typeof OPERATIONS;
