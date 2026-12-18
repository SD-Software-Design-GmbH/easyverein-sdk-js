import { ApiError } from './errors.js';
import { toQuery, type FieldSelection } from './fields.js';
import { FILTER_NAMES, type Resources } from './generated/resources.js';
import { Http, type ClientOptions, type RequestOptions } from './http.js';
import { toId, type Reference } from './ids.js';
import { ChangeRequests } from './change-requests.js';
import { Invoices } from './invoices.js';
import { Members } from './members.js';
import { Passes } from './passes.js';
import type { EntryOf, FieldsOf, Selected } from './select.js';

const PAGE_SIZE = 100;
const CHANGES_OVERLAP_MILLISECONDS = 10 * 60 * 1000;
const BULK_SIZE = 100;
const BULK_RESOURCES = [
  'member',
  'contact-details',
  'invoice',
  'event',
  'booking',
  'lending',
  'participation',
  'participation-price-group',
  'application-form-element',
  'member-group-assignment',
  'member-custom-field-assignment',
  'contact-details-custom-field-assignment',
  'event-custom-field-assignment',
  'inventory-object-custom-field-assignment',
  'select-option',
] as const;

/** The endpoints with `bulk-create` and `bulk-update`. */
export type BulkResourceName = (typeof BULK_RESOURCES)[number];

/** A bulk request stopped. `results` holds the entries that were already processed, in order. */
export class BulkError<Entry = unknown> extends Error {
  /** The results of the requests that went through before the error. */
  readonly results: Array<BulkResult<Entry>>;
  /** The position of the first entry that was not processed. */
  readonly failedIndex: number;

  constructor(cause: unknown, results: Array<BulkResult<Entry>>, failedIndex: number) {
    super(`The bulk request stopped at entry ${failedIndex}: ${String(cause)}`, { cause });
    this.name = 'BulkError';
    this.results = results;
    this.failedIndex = failedIndex;
  }
}

/** The result for one entry of a bulk request, in the order of the entries. */
export interface BulkResult<Entry> {
  /** `201` or `200` if it worked, otherwise the status of the error, for example `400`. */
  status: number;
  /** What the API answered for this entry: the error messages if it failed. */
  data: unknown;
  /** The entry that was sent. */
  entry: Entry;
}

/** The name of an endpoint, for example `member` or `contact-details`. */
export type ResourceName = keyof Resources & string;
/** The endpoints with a wastebasket. */
export type RestorableResourceName = {
  [Resource in ResourceName]: Resources[Resource]['restorable'] extends true ? Resource : never;
}[ResourceName];
/** The filters of an endpoint. */
export type Filter<Resource extends ResourceName> = Resources[Resource]['filter'];
/** The fields for a new entry. */
export type CreateData<Resource extends ResourceName> = Resources[Resource]['create'];
/** The fields that can be changed. */
export type UpdateData<Resource extends ResourceName> = Resources[Resource]['update'];
/** The fields to load from an endpoint. */
export type Fields<Resource extends ResourceName> = FieldsOf<EntryOf<Resource>>;

export interface ListOptions<Resource extends ResourceName, Selection> {
  /** Only entries that match all of these filters. */
  filter?: Filter<Resource>;
  /**
   * The fields to load. An object selects fields of a related entry:
   * `['id', { contact_details: ['name'] }]`. Without it, relations are URLs.
   */
  fields?: Selection;
  signal?: AbortSignal;
}

export type Result<Resource extends ResourceName, Selection> =
  Selection extends ReadonlyArray<unknown> ? Selected<EntryOf<Resource>, Selection> : EntryOf<Resource>;

interface Page {
  next: string | null;
  results: unknown[];
}

/**
 * Access to the easyVerein REST API.
 *
 * ```ts
 * const client = new Client({ keyStore: keyFile('easyverein.key') });
 * const members = await client.list('member', { filter: { is_application: false } });
 * ```
 *
 * Every request waits when the rate limit is reached and throws an {@link ApiError} if the API reports an error.
 *
 * @see https://docs.easyverein.com/api/
 */
export class Client {
  /** Common tasks around members. */
  readonly members = new Members(this);
  /** Common tasks around invoices. */
  readonly invoices = new Invoices(this);
  /** Change requests of members for bank details and custom fields. */
  readonly changeRequests = new ChangeRequests(this);
  /** Checks wallet passes of members. */
  readonly passes = new Passes(this);
  readonly #http: Http;

  constructor(options: ClientOptions) {
    this.#http = new Http(options);
  }

  /** Loads all entries, over all pages. */
  async list<Resource extends ResourceName, const Selection extends Fields<Resource> | undefined = undefined>(
    resource: Resource,
    options: ListOptions<Resource, Selection> = {},
  ): Promise<Array<Result<Resource, Selection>>> {
    const entries: Array<Result<Resource, Selection>> = [];
    for await (const entry of this.iterate(resource, options)) entries.push(entry);
    return entries;
  }

  /**
   * Loads the entries page by page while you loop over them with `for await`, for lists that are too long for {@link list}.
   *
   * Do not change or delete the entries inside the loop. If they no longer match the filter, the next page starts later
   * and entries are skipped. Use {@link list} for that.
   */
  async *iterate<
    Resource extends ResourceName,
    const Selection extends Fields<Resource> | undefined = undefined,
  >(
    resource: Resource,
    { filter, fields, signal }: ListOptions<Resource, Selection> = {},
  ): AsyncGenerator<Result<Resource, Selection>, void, undefined> {
    checkFilter(resource, filter);
    const parameters = { ...filter, limit: PAGE_SIZE, ...selectionParameters(fields) };
    let page = (await this.#http.json('GET', resource, { parameters, signal })) as Page;
    for (;;) {
      yield* page.results as Array<Result<Resource, Selection>>;
      if (!page.next) return;
      const next = await this.#nextPage(page.next, signal);
      if (!next) return;
      page = next;
    }
  }

  /** Counts the entries that match the filter, without loading them. */
  async count<Resource extends ResourceName>(
    resource: Resource,
    { filter, signal }: Pick<ListOptions<Resource, undefined>, 'filter' | 'signal'> = {},
  ): Promise<number> {
    checkFilter(resource, filter);
    const parameters = { ...filter, limit: 1, show_count: true, query: '{id}' };
    const answer = (await this.#http.json('GET', resource, { parameters, signal })) as { count?: unknown };
    if (typeof answer.count !== 'number') throw new TypeError(`${resource} does not report a count`);
    return answer.count;
  }

  /** Loads one entry. */
  async get<Resource extends ResourceName, const Selection extends Fields<Resource> | undefined = undefined>(
    resource: Resource,
    entry: Reference,
    { fields }: { fields?: Selection } = {},
  ): Promise<Result<Resource, Selection>> {
    const parameters = selectionParameters(fields);
    return (await this.#http.json('GET', `${resource}/${toId(entry, resource)}`, { parameters })) as Result<
      Resource,
      Selection
    >;
  }

  /** Creates an entry. For members and invoices, {@link members} and {@link invoices} are easier. */
  async create<Resource extends ResourceName>(
    resource: Resource,
    data: CreateData<Resource>,
  ): Promise<EntryOf<Resource>> {
    return (await this.#http.json('POST', resource, { body: data })) as EntryOf<Resource>;
  }

  /** Changes only the given fields of an entry. */
  async update<Resource extends ResourceName>(
    resource: Resource,
    entry: Reference,
    data: UpdateData<Resource>,
  ): Promise<EntryOf<Resource>> {
    return (await this.#http.json('PATCH', `${resource}/${toId(entry, resource)}`, {
      body: data,
    })) as EntryOf<Resource>;
  }

  /** Deletes an entry. Where the endpoint has a wastebasket, {@link restore} brings it back. */
  async delete(resource: ResourceName, entry: Reference): Promise<void> {
    await this.#http.send('DELETE', `${resource}/${toId(entry, resource)}`);
  }

  /** Brings an entry back from the wastebasket. */
  async restore(resource: RestorableResourceName, entry: Reference): Promise<void> {
    await this.#http.send('PATCH', `wastebasket/${resource}/${toId(entry, resource)}`, { body: {} });
  }

  /**
   * Loads what was created or changed since a point in time. Pass `nextSince` the next time.
   *
   * The runs overlap by ten minutes so that nothing is missed. An entry can therefore come twice, so update what you
   * already have instead of adding it again. Each endpoint is separate: a new address changes `contact-details`, not
   * `member`. Deleted entries are not included.
   *
   * @see https://docs.easyverein.com/api/delta-sync
   */
  async changes<
    Resource extends ResourceName,
    const Selection extends Fields<Resource> | undefined = undefined,
  >(
    resource: Resource,
    since: Date,
    { filter, ...options }: ListOptions<Resource, Selection> = {},
  ): Promise<{ entries: Array<Result<Resource, Selection>>; nextSince: Date }> {
    const started = Date.now();
    const entries = await this.list(resource, {
      ...options,
      filter: { ...filter, updated_at__gte: since } as Filter<Resource>,
    });
    const serverTime = started + this.#http.clockOffsetMilliseconds;
    return { entries, nextSince: new Date(serverTime - CHANGES_OVERLAP_MILLISECONDS) };
  }

  /**
   * Loads what was moved to the wastebasket since a point in time. Pass `nextSince` the next time.
   *
   * Entries deleted for good no longer appear anywhere. To find those, compare all ids, see the documentation.
   *
   * @see https://docs.easyverein.com/api/delta-sync#geloschte-eintrage
   */
  async deleted(
    resource: RestorableResourceName,
    since: Date,
  ): Promise<{ entries: Array<{ id: number; [field: string]: unknown }>; nextSince: Date }> {
    if (!FILTER_NAMES[resource]?.split(' ').includes('updated_at__gte')) {
      throw new TypeError(`${resource} cannot be filtered by time, so deleted entries cannot be told apart`);
    }
    const started = Date.now();
    const entries: Array<{ id: number; [field: string]: unknown }> = [];
    let page = (await this.#http.json('GET', `wastebasket/${resource}/`, {
      parameters: { updated_at__gte: since, limit: PAGE_SIZE },
    })) as Page;
    for (;;) {
      entries.push(...(page.results as typeof entries));
      if (!page.next) break;
      const next = await this.#nextPage(page.next, undefined);
      if (!next) break;
      page = next;
    }
    const serverTime = started + this.#http.clockOffsetMilliseconds;
    return { entries, nextSince: new Date(serverTime - CHANGES_OVERLAP_MILLISECONDS) };
  }

  /**
   * Creates many entries with few requests, 100 per request. Each request counts once for the rate limit.
   *
   * The API does not create all or nothing: check `status` of each result, failed entries are not created.
   */
  async bulkCreate<Resource extends BulkResourceName>(
    resource: Resource,
    entries: ReadonlyArray<CreateData<Resource>>,
  ): Promise<Array<BulkResult<CreateData<Resource>>>> {
    return this.#bulk('POST', resource, 'bulk-create', entries);
  }

  /** Changes many entries with few requests, like {@link bulkCreate}. Every entry needs its `id`. */
  async bulkUpdate<Resource extends BulkResourceName>(
    resource: Resource,
    entries: ReadonlyArray<UpdateData<Resource> & { id: number }>,
  ): Promise<Array<BulkResult<UpdateData<Resource> & { id: number }>>> {
    if (entries.some((entry) => !entry.id)) throw new TypeError('Every entry needs its id');
    return this.#bulk('PATCH', resource, 'bulk-update', entries);
  }

  /** Loads the member the token belongs to. Only works with a user token, not with an API key. */
  async me<const Selection extends Fields<'member'> | undefined = undefined>({
    fields,
  }: { fields?: Selection } = {}): Promise<Result<'member', Selection>> {
    return (await this.#http.json('GET', 'member/me', {
      parameters: selectionParameters(fields),
    })) as Result<'member', Selection>;
  }

  /** Uploads a file into a field of an existing entry, for example `profile_picture` of a member. */
  async upload<Resource extends ResourceName>(
    resource: Resource,
    entry: Reference,
    field: string,
    file: Blob,
    fileName: string,
  ): Promise<EntryOf<Resource>> {
    const form = new FormData();
    form.set(field, file, fileName);
    return (await this.#http.json('PATCH', `${resource}/${toId(entry, resource)}`, {
      body: form,
    })) as EntryOf<Resource>;
  }

  /** Downloads the file behind a file field, for example `path` of an invoice. */
  async download(url: string): Promise<Blob> {
    if (!url) throw new TypeError('The entry has no file');
    return (await this.#http.send('GET', url)).blob();
  }

  /** Sends any other request, for example `client.request('GET', 'member/12/additional-info')`. */
  async request<Answer = unknown>(method: string, path: string, options?: RequestOptions): Promise<Answer> {
    return (await this.#http.json(method, path, options)) as Answer;
  }

  /** The current API key. Differs from the first one after a renewal. */
  getApiKey(): Promise<string> {
    return this.#http.key.current();
  }

  async #bulk<Entry>(
    method: 'POST' | 'PATCH',
    resource: BulkResourceName,
    action: string,
    entries: ReadonlyArray<Entry>,
  ): Promise<Array<BulkResult<Entry>>> {
    if (!(BULK_RESOURCES as readonly string[]).includes(resource)) {
      throw new TypeError(`${resource} has no bulk requests`);
    }
    const results: Array<BulkResult<Entry>> = [];
    for (let start = 0; start < entries.length; start += BULK_SIZE) {
      const chunk = entries.slice(start, start + BULK_SIZE);
      try {
        let answer: unknown;
        try {
          answer = await this.#http.json(method, `${resource}/${action}`, { body: { entries: chunk } });
        } catch (error) {
          if (!(error instanceof ApiError && isBulkAnswer(error.body, chunk.length))) throw error;
          answer = error.body;
        }
        if (!isBulkAnswer(answer, chunk.length)) {
          throw new Error(`${resource}/${action} did not answer with one result per entry`);
        }
        answer.forEach(({ status, data }, index) => results.push({ status, data, entry: chunk[index]! }));
      } catch (error) {
        throw new BulkError(error, results, start);
      }
    }
    return results;
  }

  async #nextPage(url: string, signal: AbortSignal | undefined): Promise<Page | undefined> {
    try {
      return (await this.#http.json('GET', url, { signal })) as Page;
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return undefined;
      throw error;
    }
  }
}

function isBulkAnswer(answer: unknown, length: number): answer is Array<{ status: number; data: unknown }> {
  return (
    Array.isArray(answer) &&
    answer.length === length &&
    answer.every(
      (result: unknown) =>
        typeof result === 'object' &&
        result !== null &&
        Number.isInteger((result as { status?: unknown }).status),
    )
  );
}

function checkFilter(resource: ResourceName, filter: object = {}): void {
  const known = FILTER_NAMES[resource]?.split(' ') ?? [];
  const unknown = Object.keys(filter).filter((name) => !known.includes(name));
  if (unknown.length > 0) {
    throw new TypeError(
      `${resource} has no filter ${unknown.join(', ')}. The API would ignore it and return all entries.`,
    );
  }
}

function selectionParameters(fields: unknown): { query?: string } {
  return fields ? { query: toQuery(fields as FieldSelection) } : {};
}
