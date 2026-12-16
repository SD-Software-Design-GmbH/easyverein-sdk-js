import { readFile, writeFile } from 'node:fs/promises';
import { Client, keyFile } from '@easyverein/sdk';

const STATE_FILE = 'last-sync.txt';

const client = new Client({ keyStore: keyFile('easyverein.key') });
const lastSync = await readFile(STATE_FILE, 'utf8').catch(() => '2000-01-01T00:00:00Z');
const since = new Date(lastSync);

const members = await client.changes('member', since);
const contacts = await client.changes('contact-details', since);
console.log(members.entries.length, 'members and', contacts.entries.length, 'contacts have changed');

await writeFile(STATE_FILE, members.nextSince.toISOString());
