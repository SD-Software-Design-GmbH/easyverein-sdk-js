import { readFile, writeFile } from 'node:fs/promises';
import { format, resolveConfig } from 'prettier';

const SPEC_URL = 'https://easyverein.com/api/v3.0/openapi.json';
const PATH_PREFIX = '/api/v3.0/';
const OUTPUT = new URL('../src/generated/resources.ts', import.meta.url);
const OWN_PARAMETERS = new Set(['limit', 'page', 'query', 'show_count', 'endpoint']);
const ADDED_FIELDS = {
  'contact-details-custom-field-assignment': { address_object: { type: 'integer' } },
  'event-custom-field-assignment': { event_object: { type: 'integer' } },
  'inventory-object-custom-field-assignment': { inventory_object: { type: 'integer' } },
  'member-custom-field-assignment': { user_object: { type: 'integer' } },
  'member-group-assignment': { user_object: { type: 'integer' } },
  participation: { participation_event: { type: 'integer' } },
};
const REQUIRED_FIELDS = {
  'contact-details-custom-field-assignment': ['address_object', 'custom_field'],
  member: ['contact_details', 'email_or_user_name'],
  'member-custom-field-assignment': ['user_object', 'custom_field'],
  'member-group': ['name', 'color'],
  'member-group-assignment': ['user_object', 'member_group'],
  participation: ['participation_event', 'participation_address'],
  task: ['name'],
};
const TIMESTAMP_FILTER = /^(created_at|updated_at)(__\w+)?$/;

async function loadSpec(source) {
  if (source) return JSON.parse(await readFile(source, 'utf8'));
  const response = await fetch(SPEC_URL);
  if (!response.ok) throw new Error(`${SPEC_URL} answered ${response.status}`);
  return response.json();
}

function enumValues(schema) {
  const values = Array.isArray(schema.enum) ? schema.enum : Object.values(schema.enum ?? {});
  return values.length > 0 && values.every((value) => ['string', 'number'].includes(typeof value))
    ? values
    : null;
}

function typeOf(schema = {}) {
  const values = enumValues(schema);
  if (values) return [...new Set(values)].map((value) => JSON.stringify(value)).join(' | ');
  if (schema.type === 'array') return `Array<${typeOf(schema.items)}>`;
  if (schema.type === 'object') {
    return schema.properties ? `{ ${properties(schema.properties)} }` : 'Record<string, unknown>';
  }
  return (
    { string: 'string', boolean: 'boolean', integer: 'number', number: 'number', double: 'number' }[
      schema.type
    ] ?? 'unknown'
  );
}

function properties(schemas, required = []) {
  return Object.keys(schemas)
    .sort()
    .map((name) =>
      required.includes(name)
        ? `${JSON.stringify(name)}: ${typeOf(schemas[name])};`
        : `${JSON.stringify(name)}?: ${typeOf(schemas[name])} | null;`,
    )
    .join('\n');
}

function filterType(name, schema) {
  if (TIMESTAMP_FILTER.test(name)) return 'string | Date';
  if (name.endsWith('__isnull')) return 'boolean';
  if (name.endsWith('__in')) return 'string | ReadonlyArray<string | number>';
  if (name === 'search' || name === 'ordering') return 'string';
  if (schema?.type === 'boolean') return 'boolean';
  if (schema?.type !== 'array' && enumValues(schema ?? {})) return typeOf(schema);
  return schema?.type === 'array' ? 'string | ReadonlyArray<string | number>' : 'string | number';
}

function filters(operation) {
  const types = new Map(
    (operation.parameters ?? [])
      .filter(({ in: location, name }) => location === 'query' && !OWN_PARAMETERS.has(name))
      .map(({ name, schema }) => [name, filterType(name, schema)]),
  );
  return [...types]
    .sort(([first], [second]) => (first < second ? -1 : 1))
    .map(([name, type]) => `${JSON.stringify(name)}?: ${type};`)
    .join('\n');
}

function body(operation, name, required) {
  if (!operation) return 'never';
  const schema = operation.requestBody?.content?.['application/json']?.schema;
  if (!schema?.properties) return 'Record<string, unknown>';
  return `{ ${properties({ ...schema.properties, ...ADDED_FIELDS[name] }, required)} }`;
}

function resources(paths) {
  return Object.keys(paths)
    .filter((path) => /^[a-z0-9-]+\/?$/.test(path.slice(PATH_PREFIX.length)) && paths[path].get)
    .map((path) => ({ name: path.slice(PATH_PREFIX.length).replace('/', ''), list: paths[path] }))
    .map(({ name, list }) => ({ name, list, detail: paths[`${PATH_PREFIX}${name}/{pk}`] }))
    .filter(({ detail }) => detail?.get)
    .sort((first, second) => (first.name < second.name ? -1 : 1));
}

const spec = await loadSpec(process.argv[2]);
const found = resources(spec.paths);
const source = `export interface Resources {
${found
  .map(
    ({ name, list, detail }) => `${JSON.stringify(name)}: {
      filter: { ${filters(list.get)} };
      create: ${body(list.post, name, REQUIRED_FIELDS[name])};
      update: ${body(detail.patch, name)};
    };`,
  )
  .join('\n')}
}
`;

const config = await resolveConfig(OUTPUT.pathname);
await writeFile(OUTPUT, await format(source, { ...config, parser: 'typescript' }));
console.log(`${found.length} resources written`);
