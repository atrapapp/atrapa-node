import { AtrapaError } from './errors.js';

/** Shape of every list response (`object: "list"`). */
export interface ListPage<T> {
  object: 'list';
  data: T[];
  has_more: boolean;
  next_cursor: string | null;
}

/**
 * Returned by every paginated `list()` method. `await` it for one page (the raw list object), or
 * iterate it with `for await` to walk every item across pages (cursor pagination, newest first).
 * Nothing is requested until you do one of the two.
 */
export class PageList<T, P extends ListPage<T> = ListPage<T>> implements PromiseLike<P>, AsyncIterable<T> {
  readonly #fetchPage: (cursor: string | undefined) => Promise<P>;
  readonly #firstCursor: string | undefined;
  #first: Promise<P> | undefined;

  constructor(fetchPage: (cursor: string | undefined) => Promise<P>, firstCursor?: string) {
    this.#fetchPage = fetchPage;
    this.#firstCursor = firstCursor;
  }

  /**
   * The first page, fetched once and shared by every `await` (also concurrent ones). Only a success is kept:
   * after a failure the next `await` / iteration asks again (same as the Python SDK).
   */
  #firstPage(): Promise<P> {
    if (this.#first === undefined) {
      const pending = this.#fetchPage(this.#firstCursor);
      this.#first = pending;
      pending.catch(() => {
        if (this.#first === pending) this.#first = undefined;
      });
    }
    return this.#first;
  }

  then<R1 = P, R2 = never>(
    onFulfilled?: ((value: P) => R1 | PromiseLike<R1>) | null,
    onRejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null,
  ): Promise<R1 | R2> {
    return this.#firstPage().then(onFulfilled, onRejected);
  }

  /**
   * Every page, starting with the first (stops when `has_more` is false or `next_cursor` is null). Throws
   * `AtrapaError` (code `pagination_loop`) when the API repeats a cursor, or answers `has_more: true` with
   * an empty page twice in a row, instead of looping forever.
   */
  async *pages(): AsyncGenerator<P, void, undefined> {
    const seen = new Set<string>();
    if (this.#firstCursor) seen.add(this.#firstCursor);
    let emptyInARow = 0;
    let page = await this.#firstPage();
    for (;;) {
      yield page;
      const next = page.has_more ? page.next_cursor : null;
      if (!next) return;
      emptyInARow = page.data.length === 0 ? emptyInARow + 1 : 0;
      if (emptyInARow >= 2) {
        throw new AtrapaError('Pagination stopped: the API returned has_more=true with an empty page twice in a row.', {
          code: 'pagination_loop',
        });
      }
      if (seen.has(next)) {
        throw new AtrapaError('Pagination stopped: the API returned a cursor it had already returned.', {
          code: 'pagination_loop',
        });
      }
      seen.add(next);
      page = await this.#fetchPage(next);
    }
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<T, void, undefined> {
    for await (const page of this.pages()) {
      for (const item of page.data) yield item;
    }
  }
}
