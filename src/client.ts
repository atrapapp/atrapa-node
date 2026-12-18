import { type ClientOptions, HttpClient } from './core.js';
import {
  Connections,
  ConnectSessions,
  Events,
  EventSubscriptions,
  Invoices,
  Platforms,
  UsageResource,
  Users,
} from './resources.js';

/**
 * Atrapa API client (server-side only).
 *
 * ```ts
 * const atrapa = new Atrapa({ apiKey: process.env.ATRAPA_API_KEY });
 * const session = await atrapa.connectSessions.create({ external_user_id: 'u_42', return_url: 'https://app.example.com/done' });
 * for await (const invoice of atrapa.invoices.list({ user_id: 'self' })) console.log(invoice.id);
 * ```
 */
export class Atrapa {
  readonly connectSessions: ConnectSessions;
  readonly platforms: Platforms;
  readonly users: Users;
  readonly connections: Connections;
  readonly invoices: Invoices;
  readonly eventSubscriptions: EventSubscriptions;
  readonly events: Events;
  readonly usage: UsageResource;
  readonly #http: HttpClient;

  constructor(options: ClientOptions = {}) {
    this.#http = new HttpClient(options);
    this.connectSessions = new ConnectSessions(this.#http);
    this.platforms = new Platforms(this.#http);
    this.users = new Users(this.#http);
    this.connections = new Connections(this.#http);
    this.invoices = new Invoices(this.#http);
    this.eventSubscriptions = new EventSubscriptions(this.#http);
    this.events = new Events(this.#http);
    this.usage = new UsageResource(this.#http);
  }

  /** Base URL in use (no trailing slash). */
  get baseUrl(): string {
    return this.#http.baseUrl;
  }

  /** @internal Transport, exposed for tests (deterministic jitter). */
  get _http(): HttpClient {
    return this.#http;
  }
}
