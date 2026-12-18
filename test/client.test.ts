import { describe, expect, it, vi } from 'vitest';
import { ApiError, Client, NotFoundError, RateLimitError, toId, ValidationError } from '../src/index.js';
import { fakeApi, page } from './fake-api.js';

const client = new Client({ apiKey: 'key' });
const URL_PREFIX = 'https://easyverein.com/api/v3.0/';

describe('requests', () => {
  it('loads all pages and sends filters and fields', async () => {
    const calls = fakeApi((_, index) =>
      index === 0 ? page([{ id: 1 }], `${URL_PREFIX}member?page=2`) : page([{ id: 2 }]),
    );

    const members = await client.list('member', {
      filter: { id__in: [1, 2], is_application: false, created_at__gte: new Date(0) },
      fields: ['id', { contact_details: ['name'] }],
    });

    expect(members).toEqual([{ id: 1 }, { id: 2 }]);
    expect(calls[0]!.parameters).toEqual({
      id__in: '1,2',
      is_application: 'false',
      created_at__gte: '1970-01-01T00:00:00.000Z',
      query: '{id,contact_details{name}}',
      limit: '100',
    });
    expect(calls[1]!.parameters).toEqual({ page: '2' });
  });

  it('counts without loading the entries', async () => {
    const calls = fakeApi(() => ({ body: { count: 42, next: null, results: [{ id: 1 }] } }));

    await expect(client.count('member', { filter: { is_application: true } })).resolves.toBe(42);
    expect(calls[0]!.parameters).toEqual({
      is_application: 'true',
      limit: '1',
      show_count: 'true',
      query: '{id}',
    });
  });

  it('refuses to count with a filter the endpoint does not know, and without a count', async () => {
    const calls = fakeApi(() => page([]));
    const filter: object = { email_or_user_name: 'erika' };

    await expect(client.count('member', { filter })).rejects.toThrow(
      'member has no filter email_or_user_name',
    );
    expect(calls).toHaveLength(0);
    await expect(client.count('member')).rejects.toThrow('member does not report a count');
  });

  it('stops loading pages when the loop ends', async () => {
    const calls = fakeApi(() => page([{ id: 1 }], `${URL_PREFIX}member?page=2`));

    for await (const member of client.iterate('member')) {
      expect(member.id).toBe(1);
      break;
    }

    expect(calls).toHaveLength(1);
  });

  it.each([[''], [undefined], [[]]])(
    'refuses the filter value %j, which the API would ignore',
    async (email) => {
      const calls = fakeApi(() => page([]));

      await expect(client.list('member', { filter: { email: email as string } })).rejects.toThrow(
        'email is empty',
      );
      expect(calls).toHaveLength(0);
    },
  );

  it('refuses a filter that the endpoint does not know', async () => {
    const calls = fakeApi(() => page([]));
    const filter: object = { email_or_user_name: 'erika' };

    await expect(client.list('member', { filter })).rejects.toThrow(
      'member has no filter email_or_user_name',
    );
    expect(calls).toHaveLength(0);
  });

  it('ends when the last page disappears while loading', async () => {
    fakeApi((_, index) =>
      index === 0 ? page([{ id: 1 }], `${URL_PREFIX}member?page=2`) : { status: 404, body: {} },
    );

    await expect(client.list('member')).resolves.toEqual([{ id: 1 }]);
    await expect(client.get('member', 1)).rejects.toThrow(NotFoundError);
  });

  it('explains an entry without a file and an answer that is not JSON', async () => {
    vi.stubGlobal('fetch', async () => new Response('<html>'));

    await expect(client.download('')).rejects.toThrow('has no file');
    await expect(client.request('GET', '/member')).rejects.toThrow(
      '/api/v3.0/member did not answer with JSON',
    );
  });

  it('sends the key only to easyVerein', async () => {
    const calls = fakeApi(() => page([], 'https://example.org/api/v3.0/member?page=2'));

    await expect(client.download('https://example.org/file')).rejects.toThrow(TypeError);
    await expect(client.list('member')).rejects.toThrow(TypeError);
    expect(calls).toHaveLength(1);
  });

  it('waits as long as the API asks for', async () => {
    const calls = fakeApi((_, index) =>
      index === 0 ? { status: 429, headers: { 'Retry-After': '1' } } : page([]),
    );
    const start = Date.now();

    await client.list('member');

    expect(calls).toHaveLength(2);
    expect(Date.now() - start).toBeGreaterThanOrEqual(990);
  });

  it('gives up when waiting does not help', async () => {
    const calls = fakeApi(() => ({ status: 429, headers: { 'Retry-After': '0.001' } }));

    await expect(client.list('member')).rejects.toThrow(RateLimitError);
    expect(calls).toHaveLength(5);
  });

  it('uses PATCH in the wastebasket to restore an entry', async () => {
    const calls = fakeApi(() => ({ body: {} }));

    await client.restore('member', 12);

    expect(calls[0]).toMatchObject({ method: 'PATCH', path: 'wastebasket/member/12', body: {} });
  });
});

describe('errors', () => {
  it('explains rejected fields', async () => {
    fakeApi(() => ({ status: 400, body: { name: ['is required'], items: [{ title: ['is too long'] }] } }));

    const error = await client.create('member-group', { name: '', color: '' }).catch((reason) => reason);

    expect(error).toBeInstanceOf(ValidationError);
    expect(error.fieldErrors).toEqual({ name: ['is required'], 'items[0].title': ['is too long'] });
    expect(error.message).toBe(
      'POST /api/v3.0/member-group failed with 400: name: is required; items[0].title: is too long',
    );
  });

  it('keeps messages without a field', async () => {
    fakeApi(() => ({ status: 400, body: "['This name is taken']" }));

    const error = await client.create('task', { name: 'Test' }).catch((reason) => reason);

    expect(error.fieldErrors).toEqual({});
    expect(error.message).toContain('failed with 400: This name is taken');
  });

  it('distinguishes missing entries from other errors', async () => {
    fakeApi((_, index) => ({ status: index === 0 ? 404 : 502, body: { detail: 'Not found' } }));

    await expect(client.get('member', 1)).rejects.toThrow(NotFoundError);
    await expect(client.get('member', 1)).rejects.toSatisfy(
      (error) => error instanceof ApiError && !(error instanceof NotFoundError) && error.status === 502,
    );
  });
});

describe('toId', () => {
  it('refuses the URL of another endpoint', () => {
    expect(toId(`${URL_PREFIX}member/12`, 'member')).toBe(12);
    expect(() => toId(`${URL_PREFIX}member/12`, 'contact-details')).toThrow('entry of member');
  });

  it.each([[12], ['12'], [`${URL_PREFIX}member/12`], [`${URL_PREFIX}member/12/`], [{ id: 12 }]])(
    'reads %j',
    (value) => {
      expect(toId(value)).toBe(12);
    },
  );

  it.each([
    [0],
    [-1],
    [1.5],
    [''],
    ['12a'],
    [NaN],
    ['https://example.org/12'],
    [undefined as never],
    [null as never],
  ])('refuses %j', (value) => {
    expect(() => toId(value)).toThrow(TypeError);
  });
});
