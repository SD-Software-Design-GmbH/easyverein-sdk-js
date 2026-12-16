import { chmod, open, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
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

const STALE_LOCK_MILLISECONDS = 10 * 60 * 1000;
const LOCK_RETRY_MILLISECONDS = 200;
const RENAME_ATTEMPTS = 5;

/**
 * Keeps the API key in a file that contains nothing else. Several programs of the same user can share the file.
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
    update: async (exchange) => {
      const target = await realpath(path);
      const temporaryPath = `${target}.tmp`;

      await withLock(`${target}.lock`, async () => {
        await finishInterruptedUpdate(temporaryPath, target);
        const currentKey = await load();
        const { mode } = await stat(target);
        await writeFile(temporaryPath, '', { mode: 0o600 });
        let newKey: string;
        try {
          newKey = await exchange(currentKey);
        } catch (error) {
          await rm(temporaryPath, { force: true });
          throw error;
        }
        if (newKey === currentKey) {
          await rm(temporaryPath, { force: true });
          return;
        }
        await writeDurably(temporaryPath, newKey);
        await chmod(temporaryPath, mode & 0o777);
        await replace(temporaryPath, target, newKey);
      });
    },
  };
}

async function finishInterruptedUpdate(temporaryPath: string, target: string): Promise<void> {
  const newKey = (await readFile(temporaryPath, 'utf8').catch(() => '')).trim();
  if (newKey) await replace(temporaryPath, target, newKey);
}

async function writeDurably(path: string, content: string): Promise<void> {
  const file = await open(path, 'w', 0o600);
  try {
    await file.writeFile(content);
    await file.sync();
  } finally {
    await file.close();
  }
}

async function replace(temporaryPath: string, target: string, newKey: string): Promise<void> {
  for (let attempt = 1; attempt <= RENAME_ATTEMPTS; attempt++) {
    try {
      await rename(temporaryPath, target);
      return;
    } catch {
      await sleep(LOCK_RETRY_MILLISECONDS);
    }
  }
  await writeDurably(target, newKey);
  await rm(temporaryPath, { force: true });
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
