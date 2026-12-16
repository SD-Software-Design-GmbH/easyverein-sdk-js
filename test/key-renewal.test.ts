import { chmod, lstat, mkdtemp, readdir, readFile, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthenticationError, Client, keyFile } from '../src/index.js';
import { fakeApi, page, type Answer, type Call } from './fake-api.js';

const EXPIRING = { token_refresh_needed: 'True' };

describe('key renewal', () => {
  let folder: string;
  let path: string;
  let validKey: string;
  let exchanges: number;

  const answer = async ({ path: requested, key }: Call): Promise<Answer> => {
    if (key !== validKey) return { status: 401, body: { detail: 'expired' } };
    if (requested !== 'refresh-token') return { ...page([]), headers: key === 'old' ? EXPIRING : {} };
    exchanges++;
    validKey = 'new';
    await new Promise((resolve) => setTimeout(resolve, 30));
    return { body: { Bearer: 'new' } };
  };

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'sdk-'));
    path = join(folder, 'my.key');
    await writeFile(path, 'old\n');
    await chmod(path, 0o640);
    validKey = 'old';
    exchanges = 0;
  });

  it('saves the new key and uses it for the next request', async () => {
    const calls = fakeApi(answer);
    const client = new Client({ keyStore: keyFile(path) });

    await client.list('member');
    await client.list('member');

    expect(calls.map(({ key }) => key)).toEqual(['old', 'old', 'new']);
    expect(await readFile(path, 'utf8')).toBe('new');
    expect(await client.getApiKey()).toBe('new');
    expect((await stat(path)).mode & 0o777).toBe(0o640);
    expect(await readdir(folder)).toEqual(['my.key']);
  });

  it('renews only once for many requests and several programs', async () => {
    fakeApi(answer);
    const clients = Array.from({ length: 4 }, () => new Client({ keyStore: keyFile(path) }));

    await Promise.all(clients.flatMap((client) => Array.from({ length: 5 }, () => client.list('member'))));

    expect(exchanges).toBe(1);
    expect(await readFile(path, 'utf8')).toBe('new');
  });

  it('does not renew again when an answer to the old key arrives late', async () => {
    fakeApi(async (call) => {
      const result = await answer(call);
      if (call.path === 'task') await new Promise((resolve) => setTimeout(resolve, 100));
      return result;
    });
    const client = new Client({ keyStore: keyFile(path) });

    await Promise.all([client.list('member'), client.list('task')]);

    expect(exchanges).toBe(1);
  });

  it('continues with a key that another program has renewed', async () => {
    fakeApi(answer);
    const client = new Client({ keyStore: keyFile(path) });
    await client.getApiKey();
    validKey = 'new';
    await writeFile(path, 'new');

    await expect(client.list('member')).resolves.toEqual([]);
    expect(exchanges).toBe(0);
  });

  it('removes a lock that a crashed program has left behind', async () => {
    fakeApi(answer);
    await writeFile(`${path}.lock`, '');
    await utimes(`${path}.lock`, 0, 0);

    await new Client({ keyStore: keyFile(path) }).list('member');

    expect(await readFile(path, 'utf8')).toBe('new');
  });

  it('does not exchange the key when the folder is read-only', async () => {
    fakeApi(answer);
    const onWarning = vi.fn();
    await chmod(folder, 0o500);

    await expect(new Client({ keyStore: keyFile(path), onWarning }).list('member')).resolves.toEqual([]);

    await chmod(folder, 0o700);
    expect(exchanges).toBe(0);
    expect(onWarning).toHaveBeenCalledWith(expect.stringContaining('could not be renewed'));
  });

  it('keeps the answer and the old key when the renewal fails', async () => {
    fakeApi((call) => (call.path === 'refresh-token' ? { status: 500, body: {} } : answer(call)));
    const onWarning = vi.fn();

    await expect(new Client({ keyStore: keyFile(path), onWarning }).list('member')).resolves.toEqual([]);

    expect(await readFile(path, 'utf8')).toBe('old\n');
    expect(onWarning).toHaveBeenCalledOnce();
  });

  it('keeps working and warns without showing the key when the new key cannot be saved', async () => {
    fakeApi(answer);
    const onWarning = vi.fn();
    const keyStore = {
      load: async () => 'old',
      update: async (exchange: (key: string) => Promise<string>) => {
        await exchange('old');
        throw new Error('the database is gone');
      },
    };
    const client = new Client({ keyStore, onWarning });

    await client.list('member');
    await client.list('member');

    expect(await client.getApiKey()).toBe('new');
    expect(onWarning).toHaveBeenCalledWith(expect.stringMatching(/could not be saved.*the database is gone/));
    expect(onWarning.mock.calls.flat().join()).not.toContain('"new"');
  });

  it('saves the new key with the next request when saving failed once', async () => {
    fakeApi(answer);
    let stored = 'old';
    let failures = 1;
    const keyStore = {
      load: async () => stored,
      update: async (exchange: (key: string) => Promise<string>) => {
        const key = await exchange(stored);
        if (failures-- > 0) throw new Error('the database is gone');
        stored = key;
      },
    };
    const client = new Client({ keyStore, onWarning: vi.fn() });

    await client.list('member');
    expect(stored).toBe('old');
    await client.list('member');

    expect(stored).toBe('new');
    expect(exchanges).toBe(1);
  });

  it('never gives up an unsaved key because of a rejected request', async () => {
    let rejectOnce = false;
    fakeApi(async (call) => {
      if (rejectOnce && call.path === 'task') return { status: 401, body: {} };
      return answer(call);
    });
    const keyStore = {
      load: async () => 'old',
      update: async (exchange: (key: string) => Promise<string>) => {
        await exchange('old');
        throw new Error('the database is gone');
      },
    };
    const client = new Client({ keyStore, onWarning: vi.fn() });
    await client.list('member');
    rejectOnce = true;

    await expect(client.list('task')).rejects.toThrow(AuthenticationError);

    expect(await client.getApiKey()).toBe('new');
  });

  it('finds the new key when a program crashed before replacing the file', async () => {
    fakeApi(answer);
    validKey = 'new';
    await writeFile(`${path}.tmp`, 'new');

    await expect(new Client({ keyStore: keyFile(path) }).list('member')).resolves.toEqual([]);

    expect(await readFile(path, 'utf8')).toBe('new');
    expect(await readdir(folder)).toEqual(['my.key']);
  });

  it('finds a renewed key without write access', async () => {
    fakeApi(answer);
    const client = new Client({ keyStore: keyFile(path) });
    await client.getApiKey();
    validKey = 'new';
    await writeFile(path, 'new');
    await chmod(folder, 0o500);

    await expect(client.list('member')).resolves.toEqual([]);

    await chmod(folder, 0o700);
  });

  it('updates the file behind a symbolic link', async () => {
    fakeApi(answer);
    const link = join(folder, 'link.key');
    await symlink(path, link);

    await new Client({ keyStore: keyFile(link) }).list('member');

    expect(await readFile(path, 'utf8')).toBe('new');
    expect((await lstat(link)).isSymbolicLink()).toBe(true);
  });

  it('does not shorten the exchange to the timeout of requests', async () => {
    fakeApi(answer);

    await new Client({ keyStore: keyFile(path), timeoutMilliseconds: 10 }).list('member');
    await vi.waitFor(async () => expect(await readFile(path, 'utf8')).toBe('new'));

    expect(exchanges).toBe(1);
  });

  it('does not hold back an answer when the key store hangs', async () => {
    fakeApi(answer);
    const keyStore = { load: async () => 'old', update: () => new Promise<void>(() => {}) };

    await expect(new Client({ keyStore, timeoutMilliseconds: 50 }).list('member')).resolves.toEqual([]);
  });

  it('never shows a malformed key in an error', async () => {
    const calls = fakeApi(answer);
    await writeFile(path, 'secret\nnote');

    const error = await new Client({ keyStore: keyFile(path) }).list('member').catch((reason) => reason);

    expect(error.message).toContain('line breaks');
    expect(String(error.stack)).not.toContain('secret');
    expect(calls).toHaveLength(0);
  });

  it('never renews a fixed key, but warns once', async () => {
    fakeApi(answer);
    const onWarning = vi.fn();
    const client = new Client({ apiKey: 'old', onWarning });

    await client.list('member');
    await client.list('member');

    expect(exchanges).toBe(0);
    expect(onWarning).toHaveBeenCalledOnce();
  });

  it('reports a key that is wrong', async () => {
    fakeApi(answer);
    validKey = 'other';

    await expect(new Client({ keyStore: keyFile(path) }).list('member')).rejects.toThrow(AuthenticationError);
    await expect(new Client({ apiKey: 'old' }).list('member')).rejects.toThrow(AuthenticationError);
  });

  it('needs exactly one source for the key', () => {
    expect(() => new Client({})).toThrow(TypeError);
    expect(() => new Client({ apiKey: ' ' })).toThrow(TypeError);
    expect(() => new Client({ apiKey: 'old', keyStore: keyFile(path) })).toThrow(TypeError);
  });
});
