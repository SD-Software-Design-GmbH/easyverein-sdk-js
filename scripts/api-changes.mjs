import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const SPEC_URL = 'https://easyverein.com/api/v3.0/openapi.json';
const CHANGELOG = new URL('../CHANGELOG.md', import.meta.url);
const FIRST_DATE = '2026-12-15';
const INTRO = `# Changelog

## API changes

Changes of the easyVerein API that concern this SDK, taken from the [API changelog](https://docs.easyverein.com/api/changelog). The types are updated with each of them.
`;
const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&#x27;': "'" };

async function loadSpec(source) {
  if (source) return JSON.parse(readFileSync(source, 'utf8'));
  const response = await fetch(SPEC_URL);
  if (!response.ok) throw new Error(`${SPEC_URL} answered ${response.status}`);
  return response.json();
}

function plain(fragment) {
  return fragment
    .replace(/\[<span id="(?:new|breaking)">[^<]*<\/span>\]\s*/g, '')
    .replace(/<\/?code>/g, '`')
    .replace(/<[^>]+>/g, '')
    .replace(/&(?:amp|lt|gt|quot|#39|#x27);/g, (entity) => ENTITIES[entity])
    .replace(/\s+/g, ' ')
    .trim();
}

function changes(spec) {
  const known = new Set(
    Object.keys(spec.paths)
      .map((path) => /^\/api\/v3\.0\/([a-z0-9-]+)\/?$/.exec(path)?.[1])
      .filter(Boolean),
  );
  const days = {};
  for (const block of (spec.info?.description ?? '').split('<h2>Changes ').slice(1)) {
    const date = /^(\d{2})\.(\d{2})\.(\d{4}):<\/h2>/.exec(block);
    if (!date) continue;
    const lines = [];
    for (const [, name, items] of block.matchAll(/<h4>([^<:]+):?<\/h4>\s*<ul>([\s\S]*?)<\/ul>/g)) {
      const endpoint = name.trim();
      if (!known.has(endpoint)) continue;
      for (const [, item] of items.matchAll(/<li>([\s\S]*?)<\/li>/g)) {
        const mark = item.includes('id="breaking"')
          ? '**Breaking:** '
          : item.includes('id="new"')
            ? '**New:** '
            : '';
        lines.push(`- \`${endpoint}\`: ${mark}${plain(item)}`);
      }
    }
    if (lines.length > 0) days[`${date[3]}-${date[2]}-${date[1]}`] = lines;
  }
  return days;
}

const spec = await loadSpec(process.argv[2]);
const existing = existsSync(CHANGELOG) ? readFileSync(CHANGELOG, 'utf8') : INTRO;
const knownDays = new Set([...existing.matchAll(/^### (\d{4}-\d{2}-\d{2})$/gm)].map(([, day]) => day));
const newest = [...knownDays].sort().at(-1);
const newDays = Object.entries(changes(spec))
  .filter(([day]) => !knownDays.has(day) && day >= FIRST_DATE && (!newest || day > newest))
  .sort(([first], [second]) => (first < second ? 1 : -1));
if (newDays.length === 0) {
  console.log('No new API changes');
} else {
  const section = newDays.map(([day, lines]) => `### ${day}\n\n${lines.join('\n')}\n`).join('\n');
  const index = existing.indexOf('\n### ');
  const head = index === -1 ? existing : existing.slice(0, index);
  const tail = index === -1 ? '' : existing.slice(index);
  writeFileSync(CHANGELOG, `${head.trimEnd()}\n\n${section}${tail}`);
  console.log(section);
}
