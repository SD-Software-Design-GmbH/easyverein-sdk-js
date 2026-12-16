import { Client, keyFile, ValidationError } from '@easyverein/sdk';

const client = new Client({ keyStore: keyFile('easyverein.key') });

const members = await client.list('member', {
  filter: { is_application: false, has_left: false },
  fields: ['id', 'membership_number', { contact_details: ['name', 'primary_email'] }],
});
for (const member of members) console.log(member.membership_number, member.contact_details.name);

try {
  const member = await client.members.create({
    contact: { first_name: 'Erika', family_name: 'Mustermann', private_email: 'erika@example.org' },
    email_or_user_name: 'erika@example.org',
    join_date: '2027-01-01',
  });
  console.log('Created member', member.id);
} catch (error) {
  if (!(error instanceof ValidationError)) throw error;
  console.error(error.message);
}
