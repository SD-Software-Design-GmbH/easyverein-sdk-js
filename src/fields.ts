/** Field names, and for related entries an object with their fields: `['id', { contact_details: ['name'] }]`. */
export type FieldSelection = ReadonlyArray<string | { readonly [relation: string]: FieldSelection }>;

const FIELD_NAME = /^[a-z][a-z0-9_]*$/i;

export function toQuery(selection: FieldSelection): string {
  if (selection.length === 0) throw new TypeError('The field selection is empty');
  const parts = selection.flatMap((entry) =>
    typeof entry === 'string'
      ? [checkName(entry)]
      : Object.entries(entry).map(([relation, nested]) => `${checkName(relation)}${toQuery(nested)}`),
  );
  return `{${parts.join(',')}}`;
}

function checkName(name: string): string {
  if (!FIELD_NAME.test(name)) throw new TypeError(`"${name}" is not a field name`);
  return name;
}
