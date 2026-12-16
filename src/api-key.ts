import type { KeyStore } from './key-store.js';

const VALID_KEY = /^[\x21-\x7e]+$/;

export interface ApiKeyOptions {
  apiKey?: string;
  keyStore?: KeyStore;
  maximumWaitMilliseconds: number;
  requestNewKey: (key: string) => Promise<string>;
  warn: (message: string) => void;
}

export class ApiKey {
  #key: string | undefined;
  #renewal: Promise<void> | undefined;
  #isUnsaved = false;
  #hasWarned = false;
  readonly #options: ApiKeyOptions;

  constructor(options: ApiKeyOptions) {
    const apiKey = options.apiKey?.trim();
    if (Boolean(apiKey) === Boolean(options.keyStore)) throw new TypeError('Pass either apiKey or keyStore');
    this.#key = apiKey && checked(apiKey);
    this.#options = options;
  }

  async current(): Promise<string> {
    if (this.#isUnsaved) this.#start(() => this.#save());
    await this.#waitForRenewal();
    return (this.#key ??= checked(await this.#options.keyStore!.load()));
  }

  async expiresSoon(usedKey: string): Promise<void> {
    if (!this.#options.keyStore) {
      if (!this.#hasWarned) {
        this.#options.warn(
          'The API key expires soon. Pass a keyStore instead of apiKey to renew it automatically.',
        );
      }
      this.#hasWarned = true;
      return;
    }
    if (this.#key === usedKey) this.#start(() => this.#renew());
    await this.#waitForRenewal();
  }

  async afterRejection(rejectedKey: string): Promise<string | undefined> {
    await this.#waitForRenewal();
    const { keyStore } = this.#options;
    if (this.#key === rejectedKey && keyStore && !this.#isUnsaved) {
      this.#key = checked(await keyStore.load());
      if (this.#key === rejectedKey) {
        await keyStore.update(async (storedKey) => storedKey).catch(() => undefined);
        this.#key = checked(await keyStore.load());
      }
    }
    return this.#key === rejectedKey ? undefined : this.#key;
  }

  #start(action: () => Promise<void>): void {
    this.#renewal ??= action().finally(() => {
      this.#renewal = undefined;
    });
  }

  async #waitForRenewal(): Promise<void> {
    if (!this.#renewal) return;
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, this.#options.maximumWaitMilliseconds);
    });
    await Promise.race([this.#renewal, limit]);
    clearTimeout(timer);
  }

  async #renew(): Promise<void> {
    const { keyStore, requestNewKey, warn } = this.#options;
    try {
      await keyStore!.update(async (storedKey) => {
        const key = checked(storedKey);
        const newKey = key === this.#key ? checked(await requestNewKey(key)) : key;
        this.#isUnsaved = newKey !== key;
        this.#key = newKey;
        return newKey;
      });
      this.#isUnsaved = false;
    } catch (error) {
      warn(
        this.#isUnsaved
          ? `The API key was renewed, but the new one could not be saved yet. The old one no longer works. The next request tries to save it again. ${error}`
          : `The API key could not be renewed. ${error}`,
      );
    }
  }

  async #save(): Promise<void> {
    const key = this.#key!;
    try {
      await this.#options.keyStore!.update(async () => key);
      this.#isUnsaved = false;
    } catch {
      this.#isUnsaved = true;
    }
  }
}

function checked(key: string): string {
  const trimmed = key.trim();
  if (!VALID_KEY.test(trimmed)) throw new TypeError('The API key is empty or contains spaces or line breaks');
  return trimmed;
}
