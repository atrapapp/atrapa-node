// Friendly names for the generated OpenAPI types (src/generated/openapi.ts is generated; this file is not).
import type { components, operations } from './generated/openapi.js';

type Schemas = components['schemas'];
type QueryOf<Op extends keyof operations> = NonNullable<operations[Op]['parameters']['query']>;

export type { components, operations, paths, webhooks } from './generated/openapi.js';

export type PlatformId = Schemas['PlatformId'];
export type Platform = Schemas['Platform'];
export type PlatformList = Schemas['PlatformList'];

export type UserStatus = Schemas['UserStatus'];
export type User = Schemas['User'];
export type UserList = Schemas['UserList'];

export type ConnectionStatus = Schemas['ConnectionStatus'];
export type Connection = Schemas['Connection'];
export type ConnectionList = Schemas['ConnectionList'];

export type ConnectSessionCreateParams = Schemas['ConnectSessionCreate'];
export type ConnectSession = Schemas['ConnectSession'];

export type DestinationType = Schemas['DestinationType'];
export type Destination = Schemas['Destination'];
export type DestinationList = Schemas['DestinationList'];
export type DestinationCreateParams = Schemas['DestinationCreate'];

export type DetailsStatus = Schemas['DetailsStatus'];
export type Invoice = Schemas['Invoice'];
export type InvoiceList = Schemas['InvoiceList'];
export type InvoiceDetails = Schemas['InvoiceDetails'];
export type InvoiceLineItem = Schemas['InvoiceLineItem'];
export type InvoiceParty = Schemas['InvoiceParty'];
export type InvoiceVendor = Schemas['InvoiceVendor'];
export type InvoiceDocumentType = InvoiceDetails['document_type'];
/** `GET …/invoices/{id}/file` with `Accept: application/json` (what the SDK asks for). */
export type InvoiceFileLink = Schemas['InvoiceFileLink'];

export type EventType = Schemas['EventType'];
/**
 * An event: a union discriminated on `type` (`switch (event.type)` narrows `data`). Same as `AtrapaEvent`.
 */
export type Event = Schemas['Event'];
export type EventList = Schemas['EventList'];
export type EventWithDeliveries = Schemas['EventWithDeliveries'];
export type Delivery = Schemas['Delivery'];
export type EventSubscription = Schemas['EventSubscription'];
export type EventSubscriptionList = Schemas['EventSubscriptionList'];
export type EventSubscriptionWithSecret = Schemas['EventSubscriptionWithSecret'];
/**
 * Result of `eventSubscriptions.create()`: with `secret` when the subscription was created, WITHOUT it when
 * the API replayed an earlier request with the same `Idempotency-Key` (the secret is shown once only).
 * Check `'secret' in result`.
 */
export type EventSubscriptionCreateResult = EventSubscriptionWithSecret | EventSubscription;
export type EventSubscriptionCreateParams = Schemas['EventSubscriptionCreate'];

export type EventConnectionData = Schemas['EventConnectionData'];
/** `data` of `connection.sync_completed`: the connection, and `initial` (true only for its first finished sync). */
export type EventConnectionSyncCompletedData = Schemas['EventConnectionSyncCompletedData'];
export type EventInvoiceData = Schemas['EventInvoiceData'];
export type EventLimitReachedData = Schemas['EventLimitReachedData'];
export type EventTestData = Schemas['EventTestData'];

export type ConnectionConnectedEvent = Schemas['Event_ConnectionConnected'];
export type ConnectionDisconnectedEvent = Schemas['Event_ConnectionDisconnected'];
export type ConnectionSyncCompletedEvent = Schemas['Event_ConnectionSyncCompleted'];
export type InvoiceExtractedEvent = Schemas['Event_InvoiceExtracted'];
export type InvoiceDetailsReadyEvent = Schemas['Event_InvoiceDetailsReady'];
export type UsageLimitReachedEvent = Schemas['Event_UsageLimitReached'];
export type EventTestEvent = Schemas['Event_EventTest'];

/** A signed event delivered to your event subscription: narrow it with `switch (event.type)`. */
export type AtrapaEvent = Event;

export type Usage = Schemas['Usage'];

/** Body of every non-2xx response. */
export type ErrorBody = Schemas['Error'];
export type ErrorType = ErrorBody['error']['type'];

export type UserListParams = QueryOf<'listUsers'>;
export type DestinationListParams = QueryOf<'listUserDestinations'>;
export type ConnectionListParams = QueryOf<'listConnections'>;
/**
 * `created_after` / `created_before` take an ISO 8601 date-time string with an offset, or a `Date` (sent in UTC
 * with milliseconds, e.g. `2026-12-01T00:00:00.000Z`; an invalid `Date` throws `ValidationError` `invalid_query`).
 */
export type InvoiceListParams = Omit<QueryOf<'listInvoices'>, 'created_after' | 'created_before'> & {
  created_after?: string | Date;
  created_before?: string | Date;
};
export type EventSubscriptionListParams = QueryOf<'listEventSubscriptions'>;
export type EventListParams = QueryOf<'listEvents'>;
export type UsageParams = QueryOf<'getUsage'>;

/** Query parameters of `users.delete()` / `connections.delete()`. */
export interface DeleteParams {
  /**
   * `true`: hard delete (see the API reference). The API refuses it with 409 `purge_unavailable` unless hard
   * delete is enabled for the deployment. Sent only when true.
   */
  purge?: boolean | undefined;
}

/**
 * Result of `invoices.file()`: a signed URL of the file (valid 1 hour) and when it expires. `expires_at` is
 * null only when the API answered with a redirect instead of JSON (then the SDK returns its `Location`).
 * Download it with a plain HTTP GET that does NOT carry your API key.
 */
export interface InvoiceFile {
  url: string;
  expires_at: string | null;
}
