import { type HttpClient, type RequestOptions, seg } from './core.js';
import { AtrapaError } from './errors.js';
import { PageList } from './pagination.js';
import type {
  Connection,
  ConnectionList,
  ConnectionListParams,
  ConnectSession,
  ConnectSessionCreateParams,
  DeleteParams,
  Destination,
  DestinationCreateParams,
  DestinationList,
  DestinationListParams,
  Event,
  EventList,
  EventListParams,
  EventSubscription,
  EventSubscriptionCreateParams,
  EventSubscriptionCreateResult,
  EventSubscriptionList,
  EventSubscriptionListParams,
  EventWithDeliveries,
  Invoice,
  InvoiceFile,
  InvoiceFileLink,
  InvoiceList,
  InvoiceListParams,
  PlatformList,
  Usage,
  UsageParams,
  User,
  UserList,
  UserListParams,
} from './types.js';

type AnyList<T> = { object: 'list'; data: T[]; has_more: boolean; next_cursor: string | null };

/**
 * A request path, or a function building it. Paths with ids are built lazily inside the async helpers so
 * that an invalid id (`seg()` throws ValidationError) rejects the returned promise instead of throwing
 * synchronously; either way no request is sent.
 */
type PathArg = string | (() => string);
const resolvePath = (path: PathArg): string => (typeof path === 'function' ? path() : path);

async function getJson<T>(http: HttpClient, path: PathArg, query?: object, options?: RequestOptions): Promise<T> {
  const req = { method: 'GET', path: resolvePath(path), query: query as Record<string, never> | undefined } as const;
  return (await http.request<T>(req, options)).data;
}

async function postJson<T>(http: HttpClient, path: PathArg, body: unknown, options?: RequestOptions): Promise<T> {
  return (await http.request<T>({ method: 'POST', path: resolvePath(path), body }, options)).data;
}

async function deleteJson<T>(http: HttpClient, path: PathArg, options?: RequestOptions, params?: DeleteParams): Promise<T> {
  // `purge` goes on the wire only when true (the API's default is false).
  const query = params?.purge === true ? { purge: true } : undefined;
  return (await http.request<T>({ method: 'DELETE', path: resolvePath(path), query }, options)).data;
}

function pageList<T, P extends AnyList<T>>(
  http: HttpClient,
  path: string,
  params: { cursor?: string | undefined } & object,
  options?: RequestOptions,
): PageList<T, P> {
  const { cursor, ...rest } = params;
  return new PageList<T, P>((next) => getJson<P>(http, path, { ...rest, cursor: next }, options), cursor);
}

/** Resources keep the transport in a private field so their prototype only carries API methods. */
abstract class Resource {
  readonly #http: HttpClient;
  constructor(http: HttpClient) {
    this.#http = http;
  }
  protected get http(): HttpClient {
    return this.#http;
  }
}

export class ConnectSessions extends Resource {
  /** `POST /v1/connect/sessions` — upsert the end-user by `external_user_id` and get a connect URL. */
  create(params: ConnectSessionCreateParams, options?: RequestOptions): Promise<ConnectSession> {
    return postJson(this.http, '/connect/sessions', params, options);
  }
}

export class Platforms extends Resource {
  /** `GET /v1/platforms` — platforms an end-user can connect (one page; the API takes no cursor). */
  list(options?: RequestOptions): Promise<PlatformList> {
    return getJson(this.http, '/platforms', undefined, options);
  }
}

export class UserDestinations extends Resource {
  /** `GET /v1/users/{user_id}/destinations` */
  list(userId: string, params: DestinationListParams = {}, options?: RequestOptions): PageList<Destination, DestinationList> {
    return pageList<Destination, DestinationList>(this.http, `/users/${seg(userId, 'userId')}/destinations`, params, options);
  }

  /** `POST /v1/users/{user_id}/destinations` — add a webhook destination. */
  create(userId: string, params: DestinationCreateParams, options?: RequestOptions): Promise<Destination> {
    return postJson(this.http, () => `/users/${seg(userId, 'userId')}/destinations`, params, options);
  }

  /** `DELETE /v1/users/{user_id}/destinations/{destination_id}`. Deleting twice answers 404 (`NotFoundError`). */
  delete(userId: string, destinationId: string, options?: RequestOptions): Promise<Destination> {
    return deleteJson(this.http, () => `/users/${seg(userId, 'userId')}/destinations/${seg(destinationId, 'destinationId')}`, options);
  }
}

export class Users extends Resource {
  readonly destinations: UserDestinations;
  constructor(http: HttpClient) {
    super(http);
    this.destinations = new UserDestinations(http);
  }

  /** `GET /v1/users` */
  list(params: UserListParams = {}, options?: RequestOptions): PageList<User, UserList> {
    return pageList<User, UserList>(this.http, '/users', params, options);
  }

  /** `GET /v1/users/{user_id}` */
  get(userId: string, options?: RequestOptions): Promise<User> {
    return getJson(this.http, () => `/users/${seg(userId, 'userId')}`, undefined, options);
  }

  /** `POST /v1/users/{user_id}/disable` */
  disable(userId: string, options?: RequestOptions): Promise<User> {
    return postJson(this.http, () => `/users/${seg(userId, 'userId')}/disable`, undefined, options);
  }

  /** `POST /v1/users/{user_id}/enable` */
  enable(userId: string, options?: RequestOptions): Promise<User> {
    return postJson(this.http, () => `/users/${seg(userId, 'userId')}/enable`, undefined, options);
  }

  /**
   * `DELETE /v1/users/{user_id}` — returns the user with status `deleted`. The stored invoice files are not
   * erased, but the end-user's invoices no longer appear in the lists or the API (404), so download what you need
   * first. `{ purge: true }` hard-deletes everything of the end-user (refused with 409 `purge_unavailable` unless
   * hard delete is enabled for the deployment). Deleting twice answers 404 (`NotFoundError`).
   */
  delete(userId: string, params: DeleteParams = {}, options?: RequestOptions): Promise<User> {
    return deleteJson(this.http, () => `/users/${seg(userId, 'userId')}`, options, params);
  }
}

export class Connections extends Resource {
  /** `GET /v1/connections` */
  list(params: ConnectionListParams = {}, options?: RequestOptions): PageList<Connection, ConnectionList> {
    return pageList<Connection, ConnectionList>(this.http, '/connections', params, options);
  }

  /** `GET /v1/connections/{connection_id}` */
  get(connectionId: string, options?: RequestOptions): Promise<Connection> {
    return getJson(this.http, () => `/connections/${seg(connectionId, 'connectionId')}`, undefined, options);
  }

  /** `POST /v1/connections/{connection_id}/sync` — 202, the sync runs in the background. */
  sync(connectionId: string, options?: RequestOptions): Promise<Connection> {
    return postJson(this.http, () => `/connections/${seg(connectionId, 'connectionId')}/sync`, undefined, options);
  }

  /** `POST /v1/connections/{connection_id}/disable` */
  disable(connectionId: string, options?: RequestOptions): Promise<Connection> {
    return postJson(this.http, () => `/connections/${seg(connectionId, 'connectionId')}/disable`, undefined, options);
  }

  /** `POST /v1/connections/{connection_id}/enable` */
  enable(connectionId: string, options?: RequestOptions): Promise<Connection> {
    return postJson(this.http, () => `/connections/${seg(connectionId, 'connectionId')}/enable`, undefined, options);
  }

  /**
   * `DELETE /v1/connections/{connection_id}` — returns status `deleted`; invoices are kept. `{ purge: true }`
   * hard-deletes the connection and its invoices (refused with 409 `purge_unavailable` unless hard delete is
   * enabled for the deployment). Deleting twice answers 404 (`NotFoundError`).
   */
  delete(connectionId: string, params: DeleteParams = {}, options?: RequestOptions): Promise<Connection> {
    return deleteJson(this.http, () => `/connections/${seg(connectionId, 'connectionId')}`, options, params);
  }
}

export class Invoices extends Resource {
  /** `GET /v1/invoices` */
  list(params: InvoiceListParams = {}, options?: RequestOptions): PageList<Invoice, InvoiceList> {
    return pageList<Invoice, InvoiceList>(this.http, '/invoices', params, options);
  }

  /** `GET /v1/invoices/{invoice_id}` — with `details` and `details_status`. */
  get(invoiceId: string, options?: RequestOptions): Promise<Invoice> {
    return getJson(this.http, () => `/invoices/${seg(invoiceId, 'invoiceId')}`, undefined, options);
  }

  /**
   * `GET /v1/invoices/{invoice_id}/file` — a signed URL of the file (valid 1 hour) and its expiry. The SDK
   * asks for JSON (`Accept: application/json`) and never follows a redirect, so your API key is never sent
   * to the storage host. Should the API still answer 3xx, its `Location` is returned with `expires_at: null`.
   * Download the file with a separate plain HTTP GET that does not carry the API key.
   */
  async file(invoiceId: string, options?: RequestOptions): Promise<InvoiceFile> {
    const res = await this.http.request<InvoiceFileLink | undefined>(
      { method: 'GET', path: `/invoices/${seg(invoiceId, 'invoiceId')}/file`, acceptRedirect: true },
      options,
    );
    const fail = (what: string): never => {
      throw new AtrapaError(`Expected ${what} from GET /invoices/{id}/file, got HTTP ${res.status}.`, {
        status: res.status,
        headers: res.headers,
        requestId: res.headers.get('x-request-id') ?? undefined,
        raw: res.data,
      });
    };
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      return location ? { url: location, expires_at: null } : fail('a redirect with a Location header');
    }
    const data: unknown = res.data;
    if (!data || typeof data !== 'object' || typeof (data as { url?: unknown }).url !== 'string') {
      return fail('a JSON body with `url`');
    }
    const link = data as { url: string; expires_at?: unknown };
    return { url: link.url, expires_at: typeof link.expires_at === 'string' ? link.expires_at : null };
  }
}

export class EventSubscriptions extends Resource {
  /** `GET /v1/event-subscriptions` */
  list(
    params: EventSubscriptionListParams = {},
    options?: RequestOptions,
  ): PageList<EventSubscription, EventSubscriptionList> {
    return pageList<EventSubscription, EventSubscriptionList>(this.http, '/event-subscriptions', params, options);
  }

  /**
   * `POST /v1/event-subscriptions` — the response carries the signing `secret` once. A replay of the same
   * `Idempotency-Key` (including the SDK's own retry after a lost response) returns the subscription WITHOUT
   * `secret`: check `'secret' in result`; if it is missing, delete the subscription and create a new one.
   */
  create(params: EventSubscriptionCreateParams, options?: RequestOptions): Promise<EventSubscriptionCreateResult> {
    return postJson(this.http, '/event-subscriptions', params, options);
  }

  /** `DELETE /v1/event-subscriptions/{subscription_id}`. Deleting twice answers 404 (`NotFoundError`). */
  delete(subscriptionId: string, options?: RequestOptions): Promise<EventSubscription> {
    return deleteJson(this.http, () => `/event-subscriptions/${seg(subscriptionId, 'subscriptionId')}`, options);
  }

  /** `POST /v1/event-subscriptions/{subscription_id}/test` — queues an `event.test` for this subscription. */
  test(subscriptionId: string, options?: RequestOptions): Promise<Event> {
    return postJson(this.http, () => `/event-subscriptions/${seg(subscriptionId, 'subscriptionId')}/test`, undefined, options);
  }
}

export class Events extends Resource {
  /** `GET /v1/events` */
  list(params: EventListParams = {}, options?: RequestOptions): PageList<Event, EventList> {
    return pageList<Event, EventList>(this.http, '/events', params, options);
  }

  /** `GET /v1/events/{event_id}` — with its deliveries. */
  get(eventId: string, options?: RequestOptions): Promise<EventWithDeliveries> {
    return getJson(this.http, () => `/events/${seg(eventId, 'eventId')}`, undefined, options);
  }

  /** `POST /v1/events/{event_id}/resend` */
  resend(eventId: string, options?: RequestOptions): Promise<EventWithDeliveries> {
    return postJson(this.http, () => `/events/${seg(eventId, 'eventId')}/resend`, undefined, options);
  }
}

export class UsageResource extends Resource {
  /** `GET /v1/usage` — `month` is `YYYY-MM` (UTC), default the current month. */
  get(params: UsageParams = {}, options?: RequestOptions): Promise<Usage> {
    return getJson(this.http, '/usage', params, options);
  }
}
