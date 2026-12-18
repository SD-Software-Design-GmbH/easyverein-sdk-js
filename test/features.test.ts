import { afterEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ApiError,
  AuthenticationError,
  BulkError,
  Client,
  getUserToken,
  TwoFactorRequiredError,
  ValidationError,
  verifyPass,
} from '../src/index.js';
import { fakeApi, page } from './fake-api.js';

const client = new Client({ apiKey: 'key' });
const URL_PREFIX = 'https://easyverein.com/api/v3.0/';

afterEach(() => vi.unstubAllGlobals());

describe('user token', () => {
  it('signs in without a key and returns the token', async () => {
    const calls = fakeApi(() => ({ body: { token: 'user-token', expires_in: 2592000 } }));

    await expect(
      getUserToken({ club: 'TSV1 ', username: ' max@example.org', password: 'secret' }),
    ).resolves.toBe('user-token');
    expect(calls[0]).toMatchObject({
      method: 'POST',
      path: 'get-token',
      key: '',
      body: { username: 'TSV1_max@example.org', password: 'secret' },
    });
  });

  it('asks for the two-factor code and sends it', async () => {
    const calls = fakeApi((call) =>
      call.body && (call.body as { two_fa?: string }).two_fa
        ? { body: { token: 'user-token' } }
        : { body: { needs_two_fa: true, two_fa_type: 'totp' } },
    );
    const sign = { club: 'TSV1', username: 'max', password: 'secret' };

    const error = await getUserToken(sign).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(TwoFactorRequiredError);
    expect((error as TwoFactorRequiredError).type).toBe('totp');
    await expect(getUserToken({ ...sign, twoFactorCode: ' 123456 ' })).resolves.toBe('user-token');
    expect(calls[1]!.body).toMatchObject({ two_fa: '123456' });
  });

  it('reports a wrong password without showing it', async () => {
    fakeApi(() => ({ status: 401, body: { detail: 'Ungültige Anmeldedaten.' } }));

    const error = await getUserToken({ club: 'TSV1', username: 'max', password: 'secret' }).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(AuthenticationError);
    expect(String(error)).not.toContain('secret');
  });

  it('loads the own member with a user token', async () => {
    const calls = fakeApi(() => ({ body: { id: 7 } }));

    await expect(client.me({ fields: ['id'] })).resolves.toEqual({ id: 7 });
    expect(calls[0]).toMatchObject({ path: 'member/me', parameters: { query: '{id}' } });
  });
});

describe('bulk requests', () => {
  it('sends 100 entries per request and reports each result in order', async () => {
    const calls = fakeApi((call) => {
      const entries = (call.body as { entries: unknown[] }).entries;
      const results = entries.map((_, index) =>
        index === 1 ? { status: 400, data: ['Feld: family_name'] } : { status: 201, data: { success: true } },
      );
      return { status: results.some(({ status }) => status === 400) ? 400 : 201, body: results };
    });
    const entries = Array.from({ length: 150 }, (_, index) => ({
      first_name: `ZZ ${index}`,
      family_name: 'Test',
    }));

    const results = await client.bulkCreate('contact-details', entries);

    expect(calls.map(({ method, path }) => `${method} ${path}`)).toEqual([
      'POST contact-details/bulk-create',
      'POST contact-details/bulk-create',
    ]);
    expect(calls.map((call) => (call.body as { entries: unknown[] }).entries.length)).toEqual([100, 50]);
    expect(results).toHaveLength(150);
    expect(results[1]).toEqual({ status: 400, data: ['Feld: family_name'], entry: entries[1] });
    expect(results[101]!.status).toBe(400);
    expect(results.filter(({ status }) => status === 201)).toHaveLength(148);
  });

  it('needs the id of every entry to change', async () => {
    const calls = fakeApi(() => ({ body: [] }));

    await expect(client.bulkUpdate('member', [{ join_date: '2027-01-01' } as never])).rejects.toThrow(
      'needs its id',
    );
    expect(calls).toHaveLength(0);
  });

  it('reports an error of the whole request', async () => {
    fakeApi(() => ({ status: 400, body: { detail: 'kaputt' } }));

    const error = await client
      .bulkCreate('contact-details', [{ first_name: 'a', family_name: 'b' }])
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(BulkError);
    expect((error as BulkError).cause).toBeInstanceOf(ValidationError);
    expect((error as BulkError).failedIndex).toBe(0);
  });

  it('refuses endpoints without bulk requests', async () => {
    await expect(client.bulkCreate('task' as never, [])).rejects.toThrow('task has no bulk requests');
  });
});

describe('deleted entries', () => {
  it('reads the wastebasket since a point in time, over all pages', async () => {
    const calls = fakeApi((_, index) =>
      index === 0 ? page([{ id: 1 }], `${URL_PREFIX}wastebasket/member/?page=2`) : page([{ id: 2 }]),
    );

    const deleted = await client.deleted('member', new Date('2026-12-01T00:00:00Z'));

    expect(deleted.entries).toEqual([{ id: 1 }, { id: 2 }]);
    expect(calls[0]).toMatchObject({
      path: 'wastebasket/member/',
      parameters: { updated_at__gte: '2026-12-01T00:00:00.000Z', limit: '100' },
    });
    expect(deleted.nextSince).toBeInstanceOf(Date);
  });
});

describe('change requests', () => {
  it('lists both kinds with their endpoint and accepts or denies them', async () => {
    const calls = fakeApi((call) =>
      call.path === 'contact-details-change-request'
        ? page([{ id: 1, field_name: 'iban' }])
        : call.path === 'member-custom-field-assignment-change-request'
          ? page([{ id: 2 }])
          : {},
    );

    const requests = await client.changeRequests.list({ since: new Date('2026-12-01T00:00:00Z') });
    await client.changeRequests.accept(requests[0]!);
    await client.changeRequests.deny(`${URL_PREFIX}member-custom-field-assignment-change-request/2/`);

    expect(requests.map(({ id, resource }) => `${resource} ${id}`)).toEqual([
      'contact-details-change-request 1',
      'member-custom-field-assignment-change-request 2',
    ]);
    expect(calls[0]!.parameters).toMatchObject({ created_at__gte: '2026-12-01T00:00:00.000Z' });
    expect(calls.slice(2).map(({ method, path }) => `${method} ${path}`)).toEqual([
      'GET contact-details-change-request/1/accept/',
      'GET member-custom-field-assignment-change-request/2/deny/',
    ]);
  });

  it('refuses what is not a change request', async () => {
    await expect(client.changeRequests.accept(`${URL_PREFIX}member/2/`)).rejects.toThrow('change request');
  });
});

describe('wallet passes', () => {
  const answer = { valid: true, card: { name: 'Mitgliedsausweis', fields: [] } };

  it.each([
    ['https://easyverein.com/public/TSV1/passes/verify/12:abc-DEF_9/', '12:abc-DEF_9'],
    ['12:abc-DEF_9', '12:abc-DEF_9'],
  ])('checks a pass from %s', async (scan, token) => {
    const calls = fakeApi(() => ({ body: answer }));

    await expect(client.passes.verify(scan, { fields: ['id', 'member'] })).resolves.toEqual(answer);
    expect(calls[0]).toMatchObject({ path: `pass/verify/${token}/`, key: 'key' });
    expect(calls[0]!.parameters).toEqual({ query: '{id,member}' });
  });

  it('reports a forged or deleted pass as invalid', async () => {
    fakeApi(() => ({ status: 404, body: { detail: 'Nicht gefunden.' } }));

    await expect(client.passes.verify('12:forged')).resolves.toEqual({ valid: false, card: null });
    await expect(verifyPass('12:forged')).resolves.toEqual({ valid: false, card: null });
  });

  it('checks a pass without a key for public scanners', async () => {
    const calls = fakeApi(() => ({ body: answer }));

    await expect(verifyPass('https://easyverein.com/public/TSV1/passes/verify/12:abc/')).resolves.toEqual(
      answer,
    );
    expect(calls[0]!.key).toBe('');
  });

  it.each([
    '',
    'https://easyverein.com/public/TSV1/passes/',
    'a b',
    '..',
    '.',
    '%2e%2e',
    'https://x/passes/verify/../',
    '50%off',
    '%ff',
    'https://easyverein.com/public/TSV1/passes/verify/12:abc/extra',
    'x /passes/verify/12:abc',
  ])('refuses %j', async (scan) => {
    await expect(verifyPass(scan)).rejects.toThrow('verification link');
  });
});

describe('more edge cases', () => {
  it('keeps the results of finished blocks when a later block fails', async () => {
    fakeApi((_, index) =>
      index === 0
        ? { status: 201, body: Array.from({ length: 100 }, () => ({ status: 201, data: { success: true } })) }
        : { status: 403, body: { detail: 'Keine Rechte' } },
    );
    const entries = Array.from({ length: 150 }, (_, index) => ({
      first_name: `ZZ ${index}`,
      family_name: 'Test',
    }));

    const error = (await client
      .bulkCreate('contact-details', entries)
      .catch((caught: unknown) => caught)) as BulkError;

    expect(error).toBeInstanceOf(BulkError);
    expect(error.results).toHaveLength(100);
    expect(error.failedIndex).toBe(100);
  });

  it.each([[['Ungültige Daten']], [[{ status: null }]], [[{}]]])(
    'does not mistake %j for the results of the entries',
    async (body) => {
      fakeApi(() => ({ status: 400, body }));

      const error = await client
        .bulkCreate('contact-details', [{ first_name: 'a', family_name: 'b' }])
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(BulkError);
      expect((error as BulkError).cause).toBeInstanceOf(ApiError);
    },
  );

  it('recognizes two-factor sign-in whatever the status', async () => {
    fakeApi(() => ({ status: 401, body: { needs_two_fa: true, two_fa_type: 'email' } }));

    await expect(getUserToken({ club: 'TSV1', username: 'max', password: 'secret' })).rejects.toBeInstanceOf(
      TwoFactorRequiredError,
    );
  });

  it('sends no empty two-factor code and accepts a number', async () => {
    const calls = fakeApi(() => ({ body: { token: 'user-token' } }));

    await getUserToken({ club: 'TSV1', username: 'max', password: 'secret', twoFactorCode: '   ' });
    await getUserToken({ club: 'TSV1', username: 'max', password: 'secret', twoFactorCode: 123456 });

    expect(calls[0]!.body).not.toHaveProperty('two_fa');
    expect(calls[1]!.body).toMatchObject({ two_fa: '123456' });
  });

  it('refuses deleted entries of endpoints that cannot be filtered by time', async () => {
    const calls = fakeApi(() => page([]));

    await expect(client.deleted('interval', new Date())).rejects.toThrow('cannot be filtered by time');
    expect(calls).toHaveLength(0);
  });

  it('loads change requests of one kind only', async () => {
    const calls = fakeApi(() => page([]));

    await client.changeRequests.list({ resource: 'contact-details-change-request' });

    expect(calls.map(({ path }) => path)).toEqual(['contact-details-change-request']);
  });

  it('hides the token of a pass in errors and refuses answers that are no pass check', async () => {
    fakeApi(() => ({ status: 500, body: {} }));
    const error = await client.passes.verify('12:secretsignature').catch((caught: unknown) => caught);
    expect(String(error)).not.toContain('secretsignature');

    fakeApi(() => ({ body: { results: [] } }));
    await expect(client.passes.verify('12:abc')).rejects.toThrow('not the result of a pass check');
  });
});

describe('API changelog', () => {
  it('writes the same changelog as the Python SDK for the shared fixture', () => {
    const folder = mkdtempSync(join(tmpdir(), 'changelog-'));
    const path = join(folder, 'CHANGELOG.md');
    writeFileSync(path, readFileSync('test/fixtures/changelog-existing.md'));
    const run = () =>
      execFileSync(process.execPath, ['scripts/api-changes.mjs', 'test/fixtures/changelog-spec.json'], {
        env: { ...process.env, CHANGELOG_PATH: path },
      }).toString();

    expect(run()).toContain('5 new API changes');
    expect(readFileSync(path, 'utf8')).toBe(readFileSync('test/fixtures/changelog-expected.md', 'utf8'));
    expect(run()).toContain('0 new API changes');
  });
});
