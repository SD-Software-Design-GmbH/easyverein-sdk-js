import { expectTypeOf, it } from 'vitest';
import type { Entries } from '../src/entries.js';
import type { Answers } from '../src/generated/resources.js';
import type { Client, Link } from '../src/index.js';

declare const client: Client;

it('derives the result from the selected fields', () => {
  const selected = () =>
    client.list('member', {
      filter: { is_application: false, created_at__gte: new Date() },
      fields: [
        'id',
        'join_date',
        { contact_details: ['name'], member_groups: ['start', { member_group: ['name'] }] },
      ],
    });
  type Row = Awaited<ReturnType<typeof selected>>[number];

  expectTypeOf<Row['id']>().toEqualTypeOf<number>();
  expectTypeOf<Row['join_date']>().toEqualTypeOf<string | null>();
  expectTypeOf<Row['contact_details']['name']>().toEqualTypeOf<string>();
  expectTypeOf<Row['member_groups'][number]['member_group']['name']>().toEqualTypeOf<string>();
});

it('keeps relations that can be empty', () => {
  const selected = () => client.get('contact-details', 1, { fields: [{ member: ['membership_number'] }] });

  type Related = Awaited<ReturnType<typeof selected>>['member'];

  expectTypeOf<Extract<Related, null>>().toEqualTypeOf<null>();
  expectTypeOf<NonNullable<Related>['membership_number']>().toEqualTypeOf<string>();
});

it('selects fields of related entries for answers from the OpenAPI document', () => {
  const selected = () => client.list('location', { fields: ['id', { org: ['name'] }] });

  expectTypeOf<Awaited<ReturnType<typeof selected>>[number]['id']>().toEqualTypeOf<number>();
});

it('returns relations as links without a selection', () => {
  const plain = () => client.get('member', 1);

  expectTypeOf<Awaited<ReturnType<typeof plain>>['contact_details']>().toEqualTypeOf<
    Link<'contact-details'>
  >();
});

it('rejects unknown resources, filters and fields of the request body', () => {
  const invalid = () => {
    // @ts-expect-error
    void client.list('members');
    // @ts-expect-error
    void client.list('member', { filter: { isApplication: true } });
    // @ts-expect-error
    void client.create('member', { contact_details: 1 });
    // @ts-expect-error
    void client.list('member', { fields: ['membership_nummer'] });
    // @ts-expect-error
    void client.list('member', { fields: [{ contact_details: ['nam'] }] });
    // @ts-expect-error
    void client.list('member', { fields: [{ membership_number: ['name'] }] });
    // @ts-expect-error
    void client.restore('invoice-item', 1);
    void client.get('member', 1).then((contact) => {
      // @ts-expect-error
      return client.invoices.create({ kind: 'revenue', contact, description: '', items: [] });
    });
  };

  expectTypeOf(invalid).toBeFunction();
});

it('knows the same fields as the OpenAPI document for the hand-written answers', () => {
  type Mismatch = {
    [Resource in keyof Entries]: [keyof Entries[Resource]] extends [keyof Answers[Resource]]
      ? [keyof Answers[Resource]] extends [keyof Entries[Resource]]
        ? never
        : Exclude<keyof Answers[Resource], keyof Entries[Resource]>
      : Exclude<keyof Entries[Resource], keyof Answers[Resource]>;
  }[keyof Entries];

  expectTypeOf<Mismatch>().toEqualTypeOf<never>();
});

it('types the answers of endpoints from the OpenAPI document', () => {
  const location = () => client.get('location', 1);
  type Location = Awaited<ReturnType<typeof location>>;

  expectTypeOf<Location['id']>().toEqualTypeOf<number>();
  expectTypeOf<Location['name']>().toEqualTypeOf<string>();
});
