import { Client, keyFile, ValidationError } from '@easyverein/sdk';

const client = new Client({ keyStore: keyFile('easyverein.key') });

try {
  const member = await client.members.create({
    contact: { first_name: 'Erika', family_name: 'Mustermann', private_email: 'erika@example.org' },
    email_or_user_name: 'erika@example.org',
    join_date: '2027-01-01',
  });

  const [group] = await client.list('member-group', { filter: { name: 'Jugend' } });
  if (group) await client.members.addToGroup(member, group, '2027-01-01');

  console.log('Created member', member.id);
} catch (error) {
  if (!(error instanceof ValidationError)) throw error;
  console.error('Not created:', error.message);
}
