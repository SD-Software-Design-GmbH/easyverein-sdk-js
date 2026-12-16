import { open, readFile, rename, rm, stat } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';

/** Keeps the API key between two runs of a program. Implement it to store the key in a database. */
export interface KeyStore {
  /** Returns the stored key. */
  load(): Promise<string>;
  /**
   * Replaces the stored key with the result of `exchange`.
   *
   * Only one program may do this at a time, so lock the key first. Check that you can write before you call
   * `exchange`, and save its result right away: the old key stops working as soon as `exchange` returns a new one.
   */
  update(exchange: (currentKey: string) => Promise<string>): Promise<void>;
}

const STALE_LOCK_MILLISECONDS = 2 * 60 * 1000;
const LOCK_RETRY_MILLISECONDS = 200;

/**
 * Keeps the API key in a file that contains nothing else. Several programs can share the file.
 *
 * Do not put it into a folder that a web server delivers.
 */
export function keyFile(path: string): KeyStore {
  const load = async () => {
    const key = (await readFile(path, 'utf8')).trim();
    if (!key) throw new Error(`${path} is empty`);
    return key;
  };

  return {
    load,
    update: (exchange) =>
      withLock(`${path}.lock`, async () => {
        const temporaryPath = `${path}.tmp`;
        const temporary = await open(temporaryPath, 'w', 0o600);
        try {
          const currentKey = await load();
          await temporary.writeFile(await exchange(currentKey));
          await temporary.sync();
        } catch (error) {
          await temporary.close();
          await rm(temporaryPath, { force: true });
          throw error;
        }
        await temporary.close();
        await rename(temporaryPath, path);
      }),
  };
}

async function withLock(lockPath: string, action: () => Promise<void>): Promise<void> {
  while (!(await createLock(lockPath))) await sleep(LOCK_RETRY_MILLISECONDS);
  try {
    await action();
  } finally {
    await rm(lockPath, { force: true });
  }
}

async function createLock(lockPath: string): Promise<boolean> {
  try {
    await (await open(lockPath, 'wx')).close();
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    const lock = await stat(lockPath).catch(() => null);
    if (lock && Date.now() - lock.mtimeMs > STALE_LOCK_MILLISECONDS) await rm(lockPath, { force: true });
    return false;
  }
}
