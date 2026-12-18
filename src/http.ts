import { setTimeout as sleep } from 'node:timers/promises';
import { ApiKey } from './api-key.js';
import { toApiError } from './errors.js';
import type { KeyStore } from './key-store.js';

const HOST = 'https://easyverein.com';
const API_PATH = '/api/v3.0/';
const DEFAULT_WAIT_SECONDS = 60;
const MAX_ATTEMPTS = 5;
const KEY_EXCHANGE_TIMEOUT_MILLISECONDS = 2 * 60 * 1000;

export type ParameterValue =
  string | number | boolean | Date | null | undefined | ReadonlyArray<string | number>;

export interface RequestOptions {
  /** Query parameters. An empty value is an error, because the API would ignore the filter. */
  parameters?: Readonly<Record<string, ParameterValue>>;
  body?: unknown;
  signal?: AbortSignal;
}

export interface ClientOptions {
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
  readonly key: ApiKey;
  #clockOffsetMilliseconds = 0;
  readonly #timeoutMilliseconds: number;

  constructor({ apiKey, keyStore, timeoutMilliseconds = 60_000, onWarning = console.warn }: ClientOptions) {
    this.#timeoutMilliseconds = timeoutMilliseconds;
    this.key = new ApiKey({
      apiKey,
      keyStore,
      maximumWaitMilliseconds: timeoutMilliseconds,
      requestNewKey,
      warn: onWarning,
    });
  }

  get clockOffsetMilliseconds(): number {
    return this.#clockOffsetMilliseconds;
  }

  async json(method: string, path: string, options: RequestOptions = {}): Promise<unknown> {
    const response = await this.send(method, path, options);
    const text = await response.text();
    if (!text) return undefined;
    try {
      return JSON.parse(text);
    } catch (cause) {
      throw new Error(`${method} ${new URL(response.url || toUrl(path)).pathname} did not answer with JSON`, {
        cause,
      });
    }
  }

  async send(
    method: string,
    path: string,
    { parameters, body, signal }: RequestOptions = {},
  ): Promise<Response> {
    const url = toUrl(path, parameters);
    const isForm = body instanceof FormData;
    const contentType: Record<string, string> =
      body === undefined || isForm ? {} : { 'Content-Type': 'application/json' };
    const content = body === undefined || isForm ? body : JSON.stringify(body);
    let key = await this.key.current();

    for (let attempt = 1; ; attempt++) {
      const timeout = AbortSignal.timeout(this.#timeoutMilliseconds);
      const response = await fetch(url, {
        method,
        headers: { ...contentType, Accept: 'application/json', Authorization: `Bearer ${key}` },
        body: content,
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      this.#rememberServerTime(response);

      if (response.status === 429 && attempt < MAX_ATTEMPTS) {
        await response.body?.cancel();
        await sleep(waitSeconds(response) * 1000, undefined, { signal });
        continue;
      }
      if (response.status === 401 && attempt < MAX_ATTEMPTS) {
        const newerKey = await this.key.afterRejection(key);
        if (newerKey) {
          key = newerKey;
          await response.body?.cancel();
          continue;
        }
      }
      if (!response.ok) {
        throw toApiError({ status: response.status, method, url: url.href, body: await readBody(response) });
      }
      if (response.headers.get('token_refresh_needed')?.toLowerCase() === 'true')
        await this.key.expiresSoon(key);
      return response;
    }
  }

  #rememberServerTime(response: Response): void {
    const serverTime = Date.parse(response.headers.get('Date') ?? '');
    if (!Number.isNaN(serverTime)) this.#clockOffsetMilliseconds = serverTime - Date.now();
  }
}

async function requestNewKey(key: string): Promise<string> {
  const url = toUrl('refresh-token');
  const response = await fetch(url, {
    headers: { Accept: 'application/json', Authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(KEY_EXCHANGE_TIMEOUT_MILLISECONDS),
  });
  const body = await readBody(response);
  if (!response.ok) throw toApiError({ status: response.status, method: 'GET', url: url.href, body });

  const newKey = (body as { Bearer?: unknown } | undefined)?.Bearer;
  if (typeof newKey !== 'string') throw new Error('The answer contains no key');
  return newKey;
}

function waitSeconds(response: Response): number {
  const header = response.headers.get('Retry-After');
  const seconds = Number(header);
  return header === null || Number.isNaN(seconds) ? DEFAULT_WAIT_SECONDS : seconds;
}

export function toUrl(path: string, parameters: RequestOptions['parameters'] = {}): URL {
  if (!path) throw new TypeError('The path is empty');
  const url = new URL(path.replace(/^\/(?!\/|api\/)/, ''), `${HOST}${API_PATH}`);
  if (url.origin !== HOST) throw new TypeError(`The API key is only sent to ${HOST}`);

  for (const [name, value] of Object.entries(parameters)) {
    const text = value instanceof Date ? value.toISOString() : String(value ?? '');
    if (!text)
      throw new TypeError(`The parameter ${name} is empty. The API would ignore it and return all entries.`);
    url.searchParams.set(name, text);
  }
  return url;
}

export async function readBody(response: Response): Promise<unknown> {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
