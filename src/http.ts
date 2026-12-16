import { setTimeout as sleep } from 'node:timers/promises';
import { toApiError } from './errors.js';
import type { KeyStore } from './key-store.js';

const HOST = 'https://easyverein.com';
const API_PATH = '/api/v3.0/';
const DEFAULT_WAIT_SECONDS = 60;
const MAX_ATTEMPTS = 5;

export type ParameterValue =
  string | number | boolean | Date | null | undefined | ReadonlyArray<string | number>;

export interface RequestOptions {
  /** Query parameters. An empty value is an error, because the API would ignore the filter. */
  parameters?: Readonly<Record<string, ParameterValue>>;
  body?: unknown;
  signal?: AbortSignal;
}

export interface HttpOptions {
  /** A fixed API key. It is never renewed and stops working after 30 days. */
  apiKey?: string;
  /** A place that keeps the API key, for example {@link keyFile}. The client renews the key there. */
  keyStore?: KeyStore;
  /** How long a request may take. Defaults to 60 seconds. */
  timeoutMilliseconds?: number;
  /** Receives warnings about the API key. Defaults to `console.warn`. */
  onWarning?: (message: string) => void;
}

export class Http {
  private key: string | undefined;
  private renewal: Promise<void> | undefined;
  private hasWarnedAboutExpiry = false;
  private readonly keyStore: KeyStore | undefined;
  private readonly timeoutMilliseconds: number;
  private readonly warn: (message: string) => void;

  constructor({ apiKey, keyStore, timeoutMilliseconds = 60_000, onWarning = console.warn }: HttpOptions) {
    if (Boolean(apiKey?.trim()) === Boolean(keyStore)) throw new TypeError('Pass either apiKey or keyStore');
    this.key = apiKey?.trim();
    this.keyStore = keyStore;
    this.timeoutMilliseconds = timeoutMilliseconds;
    this.warn = onWarning;
  }

  async currentKey(): Promise<string> {
    await this.renewal;
    return (this.key ??= await this.keyStore!.load());
  }

  async json(method: string, path: string, options: RequestOptions = {}): Promise<unknown> {
    const text = await (await this.send(method, path, options)).text();
    return text ? JSON.parse(text) : undefined;
  }

  async send(
    method: string,
    path: string,
    { parameters, body, signal }: RequestOptions = {},
  ): Promise<Response> {
    const url = toUrl(path, parameters);
    const isForm = body instanceof FormData;
    const headers: Record<string, string> =
      body === undefined || isForm ? {} : { 'Content-Type': 'application/json' };
    const content = body === undefined || isForm ? body : JSON.stringify(body);
    let key = await this.currentKey();

    for (let attempt = 1; ; attempt++) {
      const timeout = AbortSignal.timeout(this.timeoutMilliseconds);
      const response = await fetch(url, {
        method,
        headers: { ...headers, Accept: 'application/json', Authorization: `Bearer ${key}` },
        body: content,
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });

      if (response.status === 429 && attempt < MAX_ATTEMPTS) {
        await response.body?.cancel();
        const seconds = Number(response.headers.get('Retry-After')) || DEFAULT_WAIT_SECONDS;
        await sleep(seconds * 1000, undefined, { signal });
        continue;
      }
      if (response.status === 401 && attempt < MAX_ATTEMPTS) {
        const newerKey = await this.findNewerKey(key);
        if (newerKey) {
          key = newerKey;
          await response.body?.cancel();
          continue;
        }
      }
      if (!response.ok) {
        throw toApiError({
          status: response.status,
          method,
          url: url.href,
          body: await readErrorBody(response),
        });
      }
      if (response.headers.get('token_refresh_needed') === 'True') await this.handleExpiry(key);
      return response;
    }
  }

  private async findNewerKey(rejectedKey: string): Promise<string | undefined> {
    await this.renewal;
    if (this.key === rejectedKey && this.keyStore) {
      await this.keyStore
        .update(async (storedKey) => {
          this.key = storedKey;
          return storedKey;
        })
        .catch(() => undefined);
    }
    return this.key === rejectedKey ? undefined : this.key;
  }

  private async handleExpiry(usedKey: string): Promise<void> {
    if (!this.keyStore) {
      if (!this.hasWarnedAboutExpiry) {
        this.warn('The API key expires soon. Pass a keyStore instead of apiKey to renew it automatically.');
      }
      this.hasWarnedAboutExpiry = true;
      return;
    }
    if (this.key !== usedKey) return;
    this.renewal ??= this.renew(this.keyStore).finally(() => {
      this.renewal = undefined;
    });
    await this.renewal;
  }

  private async renew(keyStore: KeyStore): Promise<void> {
    let isExchanged = false;
    try {
      await keyStore.update(async (storedKey) => {
        if (storedKey === this.key) {
          const newKey = await this.requestNewKey(storedKey);
          isExchanged = newKey !== storedKey;
          this.key = newKey;
        } else {
          this.key = storedKey;
        }
        return this.key;
      });
    } catch (error) {
      this.warn(
        isExchanged
          ? `The API key was renewed, but the new one could not be saved. The old one no longer works. Save the result of getApiKey() before this program ends. ${error}`
          : `The API key could not be renewed, the next request tries again. ${error}`,
      );
    }
  }

  private async requestNewKey(key: string): Promise<string> {
    const url = toUrl('refresh-token');
    const response = await fetch(url, {
      headers: { Accept: 'application/json', Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(this.timeoutMilliseconds),
    });
    const body = await readErrorBody(response);
    if (!response.ok) throw toApiError({ status: response.status, method: 'GET', url: url.href, body });

    const newKey = (body as { Bearer?: unknown } | undefined)?.Bearer;
    if (typeof newKey !== 'string' || !newKey) throw new Error('The answer contains no key');
    return newKey;
  }
}

function toUrl(path: string, parameters: RequestOptions['parameters'] = {}): URL {
  const url = new URL(path, `${HOST}${API_PATH}`);
  if (url.origin !== HOST) throw new TypeError(`The API key is only sent to ${HOST}`);

  for (const [name, value] of Object.entries(parameters)) {
    const text = value instanceof Date ? value.toISOString() : String(value ?? '');
    if (!text)
      throw new TypeError(`The parameter ${name} is empty. The API would ignore it and return all entries.`);
    url.searchParams.set(name, text);
  }
  return url;
}

async function readErrorBody(response: Response): Promise<unknown> {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
