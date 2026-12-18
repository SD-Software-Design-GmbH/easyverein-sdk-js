import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { format, resolveConfig } from 'prettier';

const SPEC_URL = 'https://easyverein.com/api/v3.0/openapi.json';
const PATH_PREFIX = '/api/v3.0/';
const OUTPUT = new URL('../src/generated/resources.ts', import.meta.url);
const OWN_PARAMETERS = new Set(['limit', 'page', 'query', 'show_count', 'endpoint']);
const ADDED_FIELDS = {
  'contact-details-custom-field-assignment': {
    address_object: { type: 'integer' },
    value: { type: 'string' },
  },
  'event-custom-field-assignment': { event_object: { type: 'integer' }, value: { type: 'string' } },
  'inventory-object-custom-field-assignment': {
    inventory_object: { type: 'integer' },
    value: { type: 'string' },
  },
  'member-custom-field-assignment': { user_object: { type: 'integer' }, value: { type: 'string' } },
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

let components = {};

function resolve(schema = {}, seen = new Set()) {
  if (!schema.$ref) return schema;
  const name = schema.$ref.split('/').pop();
  if (seen.has(name)) return {};
  seen.add(name);
  const { $ref: _, ...rest } = schema;
  return { ...resolve(components[name], seen), ...rest };
}

function enumValues(schema) {
  const values = Array.isArray(schema.enum) ? schema.enum : Object.values(schema.enum ?? {});
  return values.length > 0 && values.every((value) => ['string', 'number'].includes(typeof value))
    ? values
    : null;
}

function typeOf(raw = {}, output = false, depth = 0) {
  const schema = resolve(raw);
  if (depth > 4) return 'unknown';
  const nullable = schema.nullable ? ' | null' : '';
  const variants = schema.oneOf ?? schema.anyOf;
  if (variants) {
    const types = new Set(variants.map((variant) => typeOf(variant, output, depth + 1)));
    return [...types].join(' | ') + nullable;
  }
  if (schema.allOf?.length === 1) return typeOf(schema.allOf[0], output, depth + 1) + nullable;
  const values = enumValues(schema);
  if (values) return [...new Set(values)].map((value) => JSON.stringify(value)).join(' | ') + nullable;
  if (schema.type === 'array') return `Array<${typeOf(schema.items, output, depth + 1)}>` + nullable;
  if (schema.type === 'object' || schema.properties) {
    return schema.properties
      ? `{ ${properties(schema.properties, [], output, depth + 1)} }` + nullable
      : 'Record<string, unknown>' + nullable;
  }
  if (output && schema.type === 'string' && schema.format === 'uri') return 'Link<string>' + nullable;
  const number = output ? 'number' : 'number | string';
  return (
    ({
      string: 'string',
      boolean: 'boolean',
      integer: number,
      number,
      double: number,
    }[schema.type] ?? 'unknown') + nullable
  );
}

function label(name, schema) {
  const { title, summary } = resolve(schema);
  const text = title ?? summary;
  const repeatsName = text?.toLowerCase().replace(/[\s_]/g, '') === name.replaceAll('_', '');
  return text && !repeatsName ? `/** ${text.replaceAll('*/', '').replace(/\s+/g, ' ').trim()} */\n` : '';
}

function properties(schemas, required = [], output = false, depth = 0) {
  return Object.keys(schemas)
    .sort()
    .map((name) => {
      const type = typeOf(schemas[name], output, depth);
      if (output || required.includes(name))
        return `${label(name, schemas[name])}${JSON.stringify(name)}: ${type};`;
      return `${label(name, schemas[name])}${JSON.stringify(name)}?: ${type.endsWith(' | null') ? type : `${type} | null`};`;
    })
    .join('\n');
}

function filterType(name, schema) {
  if (TIMESTAMP_FILTER.test(name)) return 'string | Date';
  if (name.endsWith('__isnull')) return 'boolean';
  if (name.endsWith('__in')) return 'string | ReadonlyArray<string | number>';
  if (name === 'search' || name === 'ordering') return 'string';
  if (schema?.type === 'boolean') return 'boolean';
  if (schema?.type !== 'array' && enumValues(resolve(schema ?? {}))) return typeOf(schema);
  return schema?.type === 'array' ? 'string | ReadonlyArray<string | number>' : 'string | number';
}

function filters(operation) {
  const types = new Map(
    (operation.parameters ?? [])
      .filter(({ in: location, name }) => location === 'query' && !OWN_PARAMETERS.has(name))
      .map(({ name, schema }) => [name, filterType(name, schema)]),
  );
  return [...types].sort(([first], [second]) => (first < second ? -1 : 1));
}

function body(operation, name, required) {
  if (!operation) return 'never';
  const schema = resolve(operation.requestBody?.content?.['application/json']?.schema);
  if (!schema?.properties) return 'Record<string, unknown>';
  const writable = Object.fromEntries(
    Object.entries(schema.properties).filter(([, property]) => !resolve(property).readOnly),
  );
  return `{ ${properties({ ...writable, ...ADDED_FIELDS[name] }, required)} }`;
}

function answer(operation) {
  const schema = resolve(operation?.responses?.['200']?.content?.['application/json']?.schema);
  if (!schema?.properties) return '{ id: number; [field: string]: unknown }';
  return `{ ${properties(schema.properties, [], true)} }`;
}

function detailPath(paths, name, suffix = '') {
  return ['{id}/', '{id}', '{pk}/', '{pk}']
    .map((id) => `${PATH_PREFIX}${suffix}${name}/${id}`)
    .find((path) => paths[path]);
}

function resources(paths) {
  return Object.keys(paths)
    .filter((path) => /^[a-z0-9-]+\/?$/.test(path.slice(PATH_PREFIX.length)) && paths[path].get)
    .map((path) => ({ name: path.slice(PATH_PREFIX.length).replace('/', ''), list: paths[path] }))
    .map(({ name, list }) => ({ name, list, detail: paths[detailPath(paths, name)] }))
    .filter(({ detail }) => detail?.get)
    .sort((first, second) => (first.name < second.name ? -1 : 1));
}

const spec = await loadSpec(process.argv[2]);
components = spec.components?.schemas ?? {};
const found = resources(spec.paths);
const source = `/* Generated by "npm run generate" from ${SPEC_URL}, do not edit. */
import type { Link } from '../select.js';

export interface Resources {
${found
  .map(
    ({ name, list, detail }) => `${JSON.stringify(name)}: {
      filter: { ${filters(list.get)
        .map(([filter, type]) => `${JSON.stringify(filter)}?: ${type};`)
        .join('\n')} };
      create: ${body(list.post, name, REQUIRED_FIELDS[name])};
      update: ${body(detail.patch, name)};
      restorable: ${Boolean(spec.paths[detailPath(spec.paths, name, 'wastebasket/')]?.patch)};
    };`,
  )
  .join('\n')}
}

/** What the API returns for an entry, as described in the OpenAPI document. */
export interface Answers {
${found.map(({ name, detail }) => `${JSON.stringify(name)}: ${answer(detail.get)};`).join('\n')}
}

export const FILTER_NAMES: { readonly [Resource in keyof Resources]: string } = {
${found
  .map(
    ({ name, list }) =>
      `${JSON.stringify(name)}: ${JSON.stringify(
        filters(list.get)
          .map(([filter]) => filter)
          .join(' '),
      )},`,
  )
  .join('\n')}
};
`;

const config = await resolveConfig(fileURLToPath(OUTPUT));
await writeFile(OUTPUT, await format(source, { ...config, parser: 'typescript' }));
console.log(`${found.length} resources written`);
