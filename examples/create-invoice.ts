import { openAsBlob } from 'node:fs';
import { Client, keyFile } from '@easyverein/sdk';

const client = new Client({ keyStore: keyFile('easyverein.key') });

const [contact] = await client.list('contact-details', { filter: { search: 'Mustermann' } });
if (!contact) throw new Error('There is no contact called Mustermann');

const invoice = await client.invoices.create({
  kind: 'revenue',
  contact,
  description: 'Mitgliedsbeitrag 2027',
  items: [
    { title: 'Mitgliedsbeitrag', quantity: 1, unitPrice: 60 },
    { title: 'Trikot', quantity: 2, unitPrice: 19.5 },
  ],
  pdf: await openAsBlob('invoice.pdf'),
});

console.log('Created draft', invoice.id, 'over', invoice.total_price);
