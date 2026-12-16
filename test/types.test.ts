import { expectTypeOf, it } from 'vitest';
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
  };

  expectTypeOf(invalid).toBeFunction();
});
