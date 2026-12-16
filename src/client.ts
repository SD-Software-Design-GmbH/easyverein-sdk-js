import { toQuery, type FieldSelection } from './fields.js';
import type { Resources } from './generated/resources.js';
import { Http, type HttpOptions, type RequestOptions } from './http.js';
import { toId, type Reference } from './ids.js';
import { Invoices } from './invoices.js';
import { Members } from './members.js';
import type { EntryOf, Selected } from './select.js';

const PAGE_SIZE = 100;
const CHANGES_OVERLAP_MILLISECONDS = 10 * 60 * 1000;

export type ResourceName = keyof Resources & string;
export type Filter<Resource extends ResourceName> = Resources[Resource]['filter'];
export type CreateData<Resource extends ResourceName> = Resources[Resource]['create'];
export type UpdateData<Resource extends ResourceName> = Resources[Resource]['update'];

export interface ListOptions<Resource extends ResourceName, Selection extends FieldSelection | undefined> {
  filter?: Filter<Resource>;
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

export class Client {
  readonly members = new Members(this);
  readonly invoices = new Invoices(this);
  readonly #http: Http;

  constructor(options: HttpOptions) {
    this.#http = new Http(options);
  }

  async list<Resource extends ResourceName, const Selection extends FieldSelection | undefined = undefined>(
    resource: Resource,
    options: ListOptions<Resource, Selection> = {},
  ): Promise<Array<Result<Resource, Selection>>> {
    const entries: Array<Result<Resource, Selection>> = [];
    for await (const entry of this.iterate(resource, options)) entries.push(entry);
    return entries;
  }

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

  async create<Resource extends ResourceName>(
    resource: Resource,
    data: CreateData<Resource>,
  ): Promise<EntryOf<Resource>> {
    return (await this.#http.json('POST', resource, { body: data })) as EntryOf<Resource>;
  }

  async update<Resource extends ResourceName>(
    resource: Resource,
    entry: Reference,
    data: UpdateData<Resource>,
  ): Promise<EntryOf<Resource>> {
    return (await this.#http.json('PATCH', `${resource}/${toId(entry)}`, {
      body: data,
    })) as EntryOf<Resource>;
  }

  async delete(resource: ResourceName, entry: Reference): Promise<void> {
    await this.#http.json('DELETE', `${resource}/${toId(entry)}`);
  }

  async restore(resource: ResourceName, entry: Reference): Promise<void> {
    await this.#http.json('PATCH', `wastebasket/${resource}/${toId(entry)}`, { body: {} });
  }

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

  async download(url: string): Promise<Blob> {
    return (await this.#http.send('GET', url)).blob();
  }

  async request<Answer = unknown>(method: string, path: string, options?: RequestOptions): Promise<Answer> {
    return (await this.#http.json(method, path, options)) as Answer;
  }

  getApiKey(): Promise<string> {
    return this.#http.currentKey();
  }
}
