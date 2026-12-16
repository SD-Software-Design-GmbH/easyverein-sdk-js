import { Client, keyFile } from '@easyverein/sdk';

const client = new Client({ keyStore: keyFile('easyverein.key') });

const members = await client.list('member', {
  filter: { is_application: false, has_left: false },
  fields: ['membership_number', { contact_details: ['name', 'primary_email'] }],
});

for (const { membership_number, contact_details } of members) {
  console.log(membership_number, contact_details.name, contact_details.primary_email);
}
