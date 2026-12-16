import { toQuery, type FieldSelection } from './fields.js';
import type { Resources } from './generated/resources.js';
import { Http, type HttpOptions, type RequestOptions } from './http.js';
import { toId, type Reference } from './ids.js';
import { Invoices } from './invoices.js';
import { Members } from './members.js';
import type { EntryOf, Selected } from './select.js';

const PAGE_SIZE = 100;
const CHANGES_OVERLAP_MILLISECONDS = 10 * 60 * 1000;

/** The name of an endpoint, for example `member` or `contact-details`. */
export type ResourceName = keyof Resources & string;
/** The filters an endpoint knows. Unknown filters are a type error, because the API ignores them silently. */
export type Filter<Resource extends ResourceName> = Resources[Resource]['filter'];
export type CreateData<Resource extends ResourceName> = Resources[Resource]['create'];
export type UpdateData<Resource extends ResourceName> = Resources[Resource]['update'];

export interface ListOptions<Resource extends ResourceName, Selection extends FieldSelection | undefined> {
  /** Only entries that match all of these filters. */
  filter?: Filter<Resource>;
  /**
   * The fields to load. An object selects fields of a related entry:
   * `['id', { contact_details: ['name'] }]`. Without it, relations are URLs.
   */
  fields?: Selection;
  signal?: AbortSignal;
}

export type Result<Resource extends ResourceName, Selection> = Selection extends FieldSelection
  ? Selected<EntryOf<Resource>, Selection>
  : EntryOf<Resource>;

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
  readonly #http: Http;

  constructor(options: HttpOptions) {
    this.#http = new Http(options);
  }

  /** Loads all entries, over all pages. Use {@link iterate} for very long lists. */
  async list<Resource extends ResourceName, const Selection extends FieldSelection | undefined = undefined>(
    resource: Resource,
    options: ListOptions<Resource, Selection> = {},
  ): Promise<Array<Result<Resource, Selection>>> {
    const entries: Array<Result<Resource, Selection>> = [];
    for await (const entry of this.iterate(resource, options)) entries.push(entry);
    return entries;
  }

  /** Loads the entries page by page while you loop over them with `for await`. */
  async *iterate<
    Resource extends ResourceName,
    const Selection extends FieldSelection | undefined = undefined,
  >(
    resource: Resource,
    { filter, fields, signal }: ListOptions<Resource, Selection> = {},
  ): AsyncGenerator<Result<Resource, Selection>, void, undefined> {
    const parameters = { ...filter, limit: PAGE_SIZE, ...(fields && { query: toQuery(fields) }) };
    let page = (await this.#http.json('GET', resource, { parameters, signal })) as Page;
    for (;;) {
      yield* page.results as Array<Result<Resource, Selection>>;
      if (!page.next) return;
      page = (await this.#http.json('GET', page.next, { signal })) as Page;
    }
  }

  /** Loads one entry. */
  async get<Resource extends ResourceName, const Selection extends FieldSelection | undefined = undefined>(
    resource: Resource,
    entry: Reference,
    { fields }: { fields?: Selection } = {},
  ): Promise<Result<Resource, Selection>> {
    const parameters = fields && { query: toQuery(fields) };
    return (await this.#http.json('GET', `${resource}/${toId(entry)}`, { parameters })) as Result<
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
    return (await this.#http.json('PATCH', `${resource}/${toId(entry)}`, {
      body: data,
    })) as EntryOf<Resource>;
  }

  /** Moves an entry to the wastebasket. */
  async delete(resource: ResourceName, entry: Reference): Promise<void> {
    await this.#http.json('DELETE', `${resource}/${toId(entry)}`);
  }

  /** Brings an entry back from the wastebasket. */
  async restore(resource: ResourceName, entry: Reference): Promise<void> {
    await this.#http.json('PATCH', `wastebasket/${resource}/${toId(entry)}`, { body: {} });
  }

  /**
   * Loads what was created or changed since a point in time. Pass `nextSince` the next time.
   *
   * Each endpoint is separate: a new address changes `contact-details`, not `member`. Deleted entries are not included.
   *
   * @see https://docs.easyverein.com/api/delta-sync
   */
  async changes<
    Resource extends ResourceName,
    const Selection extends FieldSelection | undefined = undefined,
  >(
    resource: Resource,
    since: Date,
    { filter, ...options }: ListOptions<Resource, Selection> = {},
  ): Promise<{ entries: Array<Result<Resource, Selection>>; nextSince: Date }> {
    const nextSince = new Date(Date.now() - CHANGES_OVERLAP_MILLISECONDS);
    const entries = await this.list(resource, {
      ...options,
      filter: { ...filter, updated_at__gte: since } as Filter<Resource>,
    });
    return { entries, nextSince };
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
    return (await this.#http.json('PATCH', `${resource}/${toId(entry)}`, {
      body: form,
    })) as EntryOf<Resource>;
  }

  /** Downloads the file behind a file field, for example `path` of an invoice. */
  async download(url: string): Promise<Blob> {
    return (await this.#http.send('GET', url)).blob();
  }

  /** Sends any other request, for example `client.request('GET', 'member/12/additional-info')`. */
  async request<Answer = unknown>(method: string, path: string, options?: RequestOptions): Promise<Answer> {
    return (await this.#http.json(method, path, options)) as Answer;
  }

  /** The current API key. Differs from the first one after a renewal. */
  getApiKey(): Promise<string> {
    return this.#http.currentKey();
  }
}
