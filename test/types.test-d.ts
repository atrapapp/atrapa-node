import { describe, expectTypeOf, it } from 'vitest';
import {
  Atrapa,
  type AtrapaEvent,
  type Connection,
  type ConnectSession,
  constructEvent,
  type Destination,
  type Event,
  type EventConnectionSyncCompletedData,
  type EventSubscriptionCreateResult,
  type EventSubscription,
  type EventSubscriptionWithSecret,
  type EventWithDeliveries,
  type Invoice,
  type InvoiceDetails,
  type InvoiceFile,
  type InvoiceFileLink,
  type InvoiceVendor,
  type ListPage,
  type PageList,
  type PlatformId,
  type PlatformList,
  type Usage,
  type User,
  verifyEventSignature,
} from '../src/index.js';

declare const atrapa: Atrapa;
const USR = 'usr_00000000000000000000000000001111';

describe('public types', () => {
  it('resource methods return the openapi shapes', () => {
    expectTypeOf(atrapa.connectSessions.create).returns.resolves.toEqualTypeOf<ConnectSession>();
    expectTypeOf(atrapa.users.get).returns.resolves.toEqualTypeOf<User>();
    expectTypeOf(atrapa.users.disable).returns.resolves.toEqualTypeOf<User>();
    expectTypeOf(atrapa.users.destinations.create).returns.resolves.toEqualTypeOf<Destination>();
    expectTypeOf(atrapa.connections.sync).returns.resolves.toEqualTypeOf<Connection>();
    expectTypeOf(atrapa.invoices.get).returns.resolves.toEqualTypeOf<Invoice>();
    expectTypeOf(atrapa.invoices.file).returns.resolves.toEqualTypeOf<InvoiceFile>();
    expectTypeOf(atrapa.eventSubscriptions.create).returns.resolves.toEqualTypeOf<EventSubscriptionCreateResult>();
    expectTypeOf<EventSubscriptionCreateResult>().toEqualTypeOf<EventSubscriptionWithSecret | EventSubscription>();
    expectTypeOf(atrapa.users.delete).returns.resolves.toEqualTypeOf<User>();
    expectTypeOf(atrapa.connections.delete).returns.resolves.toEqualTypeOf<Connection>();
    expectTypeOf(atrapa.eventSubscriptions.test).returns.resolves.toEqualTypeOf<Event>();
    expectTypeOf(atrapa.events.resend).returns.resolves.toEqualTypeOf<EventWithDeliveries>();
    expectTypeOf(atrapa.usage.get).returns.resolves.toEqualTypeOf<Usage>();
    expectTypeOf(atrapa.platforms.list).returns.resolves.toEqualTypeOf<PlatformList>();
  });

  it('lists are awaitable pages and async iterables of items', async () => {
    const list = atrapa.invoices.list({ user_id: 'self', details_status: 'ready' });
    expectTypeOf(list).toExtend<PageList<Invoice>>();
    expectTypeOf(await list).toExtend<ListPage<Invoice>>();
    for await (const inv of list) expectTypeOf(inv).toEqualTypeOf<Invoice>();
    for await (const u of atrapa.users.list()) expectTypeOf(u).toEqualTypeOf<User>();
    for await (const d of atrapa.users.destinations.list(USR)) expectTypeOf(d).toEqualTypeOf<Destination>();
  });

  it('request params are checked against openapi', () => {
    // @ts-expect-error status must be one of the enum values
    void atrapa.users.list({ status: 'archived' });
    // @ts-expect-error return_url is required
    void atrapa.connectSessions.create({ external_user_id: 'x' });
    // @ts-expect-error microsoft_advertising is out of v1
    void atrapa.connectSessions.create({ external_user_id: 'x', return_url: 'https://a.example', platforms: ['microsoft_advertising'] });
    // @ts-expect-error meta_ads is not offered
    void atrapa.connectSessions.create({ external_user_id: 'x', return_url: 'https://a.example', platforms: ['meta_ads'] });
    // @ts-expect-error only webhook destinations can be created through /v1
    void atrapa.users.destinations.create(USR, { type: 'email', webhook_url: 'https://a.example' });
    // @ts-expect-error unknown filter
    void atrapa.connections.list({ owner: 'me' });
    // Date-time filters take an ISO string or a Date (sent as toISOString()).
    void atrapa.invoices.list({ created_after: new Date(), created_before: '2026-12-01T00:00:00Z' });
    // @ts-expect-error a number is not a date-time
    void atrapa.invoices.list({ created_after: 1 });
    expectTypeOf<PlatformId>().toEqualTypeOf<'gmail' | 'outlook' | 'amazon_business' | 'imap' | 'mock'>();
    // @ts-expect-error purge is a boolean
    void atrapa.users.delete(USR, { purge: 'yes' });
    void atrapa.connections.delete(USR, { purge: true }, { timeoutMs: 1 });
  });

  it('spec changes of 2026-12-15 are visible in the types', async () => {
    expectTypeOf<InvoiceFile>().toEqualTypeOf<{ url: string; expires_at: string | null }>();
    expectTypeOf<InvoiceFileLink>().toEqualTypeOf<{ url: string; expires_at: string }>();
    expectTypeOf<InvoiceDetails['document_type']>().toEqualTypeOf<'invoice' | 'receipt' | 'credit_note' | 'unknown'>();
    expectTypeOf<InvoiceDetails['tax_amount']>().toEqualTypeOf<number | null>();
    expectTypeOf<InvoiceDetails['retention_amount']>().toEqualTypeOf<number | null>();
    expectTypeOf<InvoiceDetails['retention_rate']>().toEqualTypeOf<number | null>();
    expectTypeOf<InvoiceVendor['postal_code']>().toEqualTypeOf<string | null>();
    expectTypeOf<Connection['disable_pending']>().toEqualTypeOf<boolean>();
    const created = await atrapa.eventSubscriptions.create({ url: 'https://a.example' } as never);
    if ('secret' in created) expectTypeOf(created.secret).toEqualTypeOf<string>();
    expectTypeOf<Event>().toEqualTypeOf<AtrapaEvent>();
  });

  it('constructEvent returns a discriminated union narrowed by `type`', () => {
    const event = constructEvent({ payload: '', header: '', secret: '' });
    expectTypeOf(event).toEqualTypeOf<AtrapaEvent>();
    expectTypeOf(verifyEventSignature).returns.toEqualTypeOf<boolean>();
    switch (event.type) {
      case 'invoice.details_ready':
        expectTypeOf(event.data.invoice).toEqualTypeOf<Invoice>();
        break;
      case 'connection.disconnected':
        expectTypeOf(event.data.connection).toEqualTypeOf<Connection>();
        break;
      case 'connection.sync_completed':
        expectTypeOf(event.data).toEqualTypeOf<EventConnectionSyncCompletedData>();
        expectTypeOf(event.data.initial).toEqualTypeOf<boolean | undefined>();
        expectTypeOf(event.data.connection).toEqualTypeOf<Connection>();
        break;
      case 'usage.limit_reached':
        expectTypeOf(event.data.sync_blocked).toEqualTypeOf<boolean>();
        break;
      case 'event.test':
        expectTypeOf(event.data.message).toEqualTypeOf<string>();
        break;
      default:
        expectTypeOf(event.type).toEqualTypeOf<'connection.connected' | 'invoice.extracted'>();
    }
  });
});
