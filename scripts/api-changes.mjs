import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SPEC_URL = 'https://easyverein.com/api/v3.0/openapi.json';
const CHANGELOG = process.env.CHANGELOG_PATH ?? fileURLToPath(new URL('../CHANGELOG.md', import.meta.url));
const FIRST_DATE = process.env.CHANGELOG_FIRST_DATE ?? '2026-12-15';
const SECTION = '## API changes';
const INTRO =
  'Changes of the easyVerein API, taken from the ' +
  '[API changelog](https://docs.easyverein.com/api/changelog). The types follow each of them.';
const TOKEN = /<(\/?)([a-zA-Z0-9]+)([^>]*)>|([^<]+)/g;
const DATE = /Changes (\d{2})\.(\d{2})\.(\d{4})/;
const MARK = /^\[(new|breaking)\]\s*/i;
const BREAKING = /\[breaking\]\s*/gi;
const ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  lcub: '{',
  rcub: '}',
  auml: 'ä',
  ouml: 'ö',
  uuml: 'ü',
  Auml: 'Ä',
  Ouml: 'Ö',
  Uuml: 'Ü',
  szlig: 'ß',
};

async function loadSpec(source) {
  if (source) return JSON.parse(readFileSync(source, 'utf8'));
  const response = await fetch(SPEC_URL);
  if (!response.ok) throw new Error(`${SPEC_URL} answered ${response.status}`);
  return response.json();
}

function unescape(text) {
  return text.replace(/&(#[0-9]+|#[xX][0-9a-fA-F]+|[a-zA-Z]+);/g, (match, name) => {
    if (/^#x/i.test(name)) return String.fromCodePoint(parseInt(name.slice(2), 16));
    if (name.startsWith('#')) return String.fromCodePoint(Number(name.slice(1)));
    return ENTITIES[name] ?? match;
  });
}

const clean = (text) => text.replace(/\s+/g, ' ').trim();

function protect(text) {
  return text
    .split('`')
    .map((part, index) => (index % 2 === 0 ? part.replaceAll('<', '&lt;').replaceAll('>', '&gt;') : part))
    .join('`');
}

function entries(description) {
  const found = [];
  let day = '';
  let endpoint = '';
  let newEndpoint = false;
  let capture = null;
  let buffer = '';
  let depth = 0;
  let endpointDepth = -1;
  let item = null;
  for (const [, closing, rawTag, , text] of description.matchAll(TOKEN)) {
    const tag = (rawTag ?? '').toLowerCase();
    if (text !== undefined) {
      if (capture !== null) buffer += unescape(text);
      else if (item !== null) item.push(unescape(text));
      continue;
    }
    if ((tag === 'h2' || tag === 'h4') && !closing) {
      capture = tag;
      buffer = '';
    } else if ((tag === 'h2' || tag === 'h4') && closing && capture === tag) {
      const heading = clean(buffer);
      capture = null;
      if (tag === 'h2') {
        const match = DATE.exec(heading);
        day = match ? `${match[3]}-${match[2]}-${match[1]}` : '';
        endpoint = '';
      } else {
        const marked = MARK.exec(heading);
        newEndpoint = Boolean(marked && marked[1].toLowerCase() === 'new');
        endpoint = heading.replace(MARK, '').replace(/:$/, '').trim();
        endpointDepth = depth;
      }
    } else if (tag === 'ul') {
      depth += closing ? -1 : 1;
    } else if (tag === 'li' && !closing && item === null && endpoint && day && depth === endpointDepth + 1) {
      item = [];
    } else if (tag === 'li' && closing && item !== null && depth === endpointDepth + 1) {
      const value = clean(item.join(''));
      item = null;
      if (!value) continue;
      let mark = '';
      if (/\[breaking\]/i.test(value)) mark = '**Breaking:** ';
      else if (MARK.test(value)) mark = '**New:** ';
      const content = clean(value.replace(MARK, '').replace(BREAKING, ''));
      const label = newEndpoint ? `\`${endpoint}\` (new endpoint)` : `\`${endpoint}\``;
      found.push([day, `- ${label}: ${mark}${protect(content)}`]);
    } else if (tag === 'code' && item !== null) {
      item.push('`');
    } else if ((tag === 'br' || tag === 'li' || tag === 'p') && item !== null) {
      item.push(' ');
    }
  }
  return found;
}

function readSection(text) {
  const index = text.indexOf(SECTION);
  const head = (index === -1 ? text : text.slice(0, index)).trimEnd() || '# Changelog';
  const days = new Map();
  let current = null;
  for (const line of index === -1 ? [] : text.slice(index + SECTION.length).split('\n')) {
    const match = /^### (\d{4}-\d{2}-\d{2})$/.exec(line.trim());
    if (match) {
      if (!days.has(match[1])) days.set(match[1], []);
      current = days.get(match[1]);
    } else if (current && line.startsWith('- ')) {
      current.push(line);
    }
  }
  return { head, days };
}

function update(text, description) {
  const { head, days } = readSection(text);
  let added = 0;
  for (const [day, line] of entries(description)) {
    if (day < FIRST_DATE) continue;
    if (!days.has(day)) days.set(day, []);
    const lines = days.get(day);
    if (!lines.includes(line)) {
      lines.push(line);
      added++;
    }
  }
  const body = [...days.keys()]
    .sort()
    .reverse()
    .map((day) => `### ${day}\n\n${days.get(day).join('\n')}\n`)
    .join('\n');
  return { text: `${head}\n\n${SECTION}\n\n${INTRO}\n\n${body}`.trimEnd() + '\n', added };
}

const spec = await loadSpec(process.argv[2]);
const existing = existsSync(CHANGELOG) ? readFileSync(CHANGELOG, 'utf8') : '';
const { text, added } = update(existing, spec.info?.description ?? '');
if (text !== existing) writeFileSync(CHANGELOG, text);
console.log(`${added} new API changes`);
