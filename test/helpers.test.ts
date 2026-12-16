import { afterEach, describe, expect, it, vi } from 'vitest';
import { Client, ValidationError } from '../src/index.js';
import { fakeApi, page, type Answer, type Call } from './fake-api.js';

const client = new Client({ apiKey: 'key' });
const api = (path: string) => `https://easyverein.com/api/v3.0/${path}`;
const summary = (calls: Call[]) => calls.map(({ method, path, body }) => [method, path, body]);

describe('members', () => {
  afterEach(() => vi.useRealTimers());

  it('creates the contact first and links it', async () => {
    const calls = fakeApi(({ path }) => ({ body: { id: path === 'member' ? 7 : 5 } }));

    const member = await client.members.create({
      contact: { first_name: 'Erika' },
      email_or_user_name: 'erika',
    });

    expect(member.id).toBe(7);
    expect(summary(calls)).toEqual([
      ['POST', 'contact-details', { first_name: 'Erika' }],
      ['POST', 'member', { email_or_user_name: 'erika', contact_details: 5 }],
    ]);
  });

  it('removes the contact when the member is rejected', async () => {
    const calls = fakeApi(({ path }) =>
      path === 'member' ? { status: 400, body: {} } : { body: { id: 5 } },
    );

    await expect(client.members.create({ contact: {}, email_or_user_name: 'erika' })).rejects.toThrow(
      ValidationError,
    );

    expect(calls.at(-1)).toMatchObject({ method: 'DELETE', path: 'contact-details/5' });
  });

  it('keeps the contact after a server error, because the member may exist', async () => {
    const calls = fakeApi(({ path }) =>
      path === 'member' ? { status: 504, body: {} } : { body: { id: 5 } },
    );

    await expect(client.members.create({ contact: {}, email_or_user_name: 'erika' })).rejects.toThrow('504');

    expect(calls.some(({ method }) => method === 'DELETE')).toBe(false);
  });

  it('reports the original error when the contact cannot be removed', async () => {
    fakeApi(({ path }) =>
      path === 'contact-details'
        ? { body: { id: 5 } }
        : { status: path === 'member' ? 400 : 403, body: 'no' },
    );

    const error = await client.members
      .create({ contact: {}, email_or_user_name: 'erika' })
      .catch((reason) => reason);

    expect(error).toBeInstanceOf(ValidationError);
    expect(error.message).toContain('contact-details 5 could not be removed');
  });

  it('keeps the contact when it is unknown whether the member was created', async () => {
    const calls = fakeApi(({ path }) => {
      if (path === 'member') throw new TypeError('connection lost');
      return { body: { id: 5 } };
    });

    await expect(client.members.create({ contact: {}, email_or_user_name: 'erika' })).rejects.toThrow(
      'connection lost',
    );

    expect(calls.some(({ method }) => method === 'DELETE')).toBe(false);
  });

  describe('groups', () => {
    const assignment = (end: string | null, member = 7) => ({
      id: 3,
      user_object: api(`member/${member}`),
      member_group: api('member-group/9'),
      end,
    });
    const answerWith =
      (...assignments: unknown[]) =>
      ({ method }: Call): Answer =>
        method === 'GET' ? page(assignments) : { body: { id: 3 } };

    it('creates an assignment', async () => {
      const calls = fakeApi(answerWith());

      await client.members.addToGroup(7, 9, '2027-01-01');

      expect(calls[0]!.parameters).toMatchObject({ user_object: '7', member_group: '9' });
      expect(calls[1]).toMatchObject({
        method: 'POST',
        path: 'member-group-assignment',
        body: { user_object: 7, member_group: 9, start: '2027-01-01' },
      });
    });

    it('leaves a current member as it is', async () => {
      const calls = fakeApi(answerWith(assignment(null)));

      await client.members.addToGroup(7, 9, '2027-01-01');

      expect(calls).toHaveLength(1);
    });

    it.each([
      ['lets a former member join again', '2026-12-15', { start: '2027-01-01', end: null }],
      ['cancels an end in the future and keeps the start', '2026-12-31', { end: null }],
    ])('%s', async (_, end, body) => {
      vi.useFakeTimers({ now: new Date('2026-12-16T12:00:00+01:00'), toFake: ['Date'] });
      const calls = fakeApi(answerWith(assignment(end)));

      await client.members.addToGroup(7, 9, '2027-01-01');

      expect(summary(calls)[1]).toEqual(['PATCH', 'member-group-assignment/3', body]);
    });

    it('never changes the assignment of somebody else', async () => {
      const calls = fakeApi(answerWith(assignment(null, 8)));

      await client.members.removeFromGroup(7, 9, '2027-01-01');

      expect(calls).toHaveLength(1);
    });

    it('moves an end date only to an earlier day', async () => {
      const calls = fakeApi(answerWith(assignment('2030-12-31')));

      await client.members.removeFromGroup(7, 9, '2027-01-01');

      expect(calls[1]!.body).toEqual({ end: '2027-01-01' });
    });

    it('does not move an end date that is already reached', async () => {
      const calls = fakeApi(answerWith(assignment('2020-01-01')));

      await client.members.removeFromGroup(7, 9, '2027-01-01');

      expect(calls).toHaveLength(1);
    });
  });

  it.each([
    [
      'changes',
      [{ id: 4, user_object: api('member/7'), custom_field: api('custom-field/2') }],
      'PATCH',
      { value: 'True' },
    ],
    ['creates', [], 'POST', { user_object: 7, custom_field: 2, value: 'True' }],
    [
      'ignores other fields and creates',
      [{ id: 4, user_object: api('member/7'), custom_field: api('custom-field/1') }],
      'POST',
      { user_object: 7, custom_field: 2, value: 'True' },
    ],
  ])('%s the value of a custom field', async (_, existing, method, body) => {
    const calls = fakeApi((call) => (call.method === 'GET' ? page(existing) : { body: {} }));

    await client.members.setCustomField(7, 2, true);

    expect(calls[1]).toMatchObject({ method, body });
  });
});

describe('invoices', () => {
  const invoice = {
    kind: 'revenue',
    contact: 5,
    description: 'Fee',
    items: [
      { title: 'Fee', quantity: 1, unitPrice: 0.1 },
      { title: 'Shirt', quantity: 3, unitPrice: 19.99 },
    ],
  } as const;

  it('calculates the total, attaches the PDF and stays a draft', async () => {
    const calls = fakeApi(() => ({ body: { id: 8 } }));

    await client.invoices.create({ ...invoice, pdf: new Blob(['%PDF']) });

    expect(calls[0]!.body).toEqual({
      kind: 'revenue',
      related_address: 5,
      description: 'Fee',
      invoice_items: [
        { title: 'Fee', quantity: 1, unit_price: 0.1 },
        { title: 'Shirt', quantity: 3, unit_price: 19.99 },
      ],
      total_price: '60.07',
      is_draft: true,
    });
    expect((calls[1]!.body as FormData).get('path')).toBeInstanceOf(Blob);
    expect(calls[2]).toMatchObject({ method: 'GET', path: 'invoice/8' });
  });

  it.each([
    [[1.5, 0.33], [1.5, 0.33], '0.99'],
    [[1, 1.005], [1, 0], '1.01'],
    [[3, 0.1], [1, 0.2], '0.50'],
    [[0.015, 137], [1, 0], '2.06'],
  ])('rounds the total like easyVerein, not every item: %j and %j', async (first, second, expected) => {
    const calls = fakeApi(() => ({ body: { id: 8 } }));
    const items = [first, second].map(([quantity, unitPrice]) => ({
      title: 'Item',
      quantity: quantity as number,
      unitPrice: unitPrice as number,
    }));

    await client.invoices.create({ ...invoice, items });

    expect(calls[0]!.body).toMatchObject({ total_price: expected });
  });

  it('removes the draft when the PDF is rejected', async () => {
    const calls = fakeApi(({ method }) =>
      method === 'PATCH' ? { status: 400, body: {} } : { body: { id: 8 } },
    );

    await expect(client.invoices.create({ ...invoice, pdf: new Blob(['?']) })).rejects.toThrow(
      ValidationError,
    );

    expect(calls.at(-1)).toMatchObject({ method: 'DELETE', path: 'invoice/8' });
  });

  it('finishes the invoice only after the PDF is attached', async () => {
    const calls = fakeApi(() => ({ body: { id: 8 } }));

    await client.invoices.create({ ...invoice, pdf: new Blob(['%PDF']), finalize: true });

    expect(calls.map(({ method }) => method)).toEqual(['POST', 'PATCH', 'PATCH']);
    expect(calls[2]!.body).toEqual({ is_draft: false });
  });
});

describe('changes', () => {
  it('asks for updated entries and overlaps the next run', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-16T12:00:00Z'), toFake: ['Date'] });
    const calls = fakeApi(() => page([{ id: 1 }]));

    const { entries, nextSince } = await client.changes('member', new Date('2026-12-15T12:00:00Z'));

    vi.useRealTimers();
    expect(entries).toHaveLength(1);
    expect(calls[0]!.parameters.updated_at__gte).toBe('2026-12-15T12:00:00.000Z');
    expect(nextSince.toISOString()).toBe('2026-12-16T11:50:00.000Z');
  });
});
