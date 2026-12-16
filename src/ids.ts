/** An entry, its id or its API URL. */
export type Reference = number | string | { readonly id: number | string };

/** Reads the id from an entry, an id or an API URL. */
export function toId(reference: Reference): number {
  const value = typeof reference === 'object' && reference !== null ? reference.id : reference;
  const digits = /^(?:https:\/\/easyverein\.com\/api\/.*\/)?(\d+)\/?$/.exec(String(value).trim())?.[1];
  const id = Number(digits);

  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new TypeError(`${JSON.stringify(reference)} is neither an id nor the URL of an entry`);
  }
  return id;
}
