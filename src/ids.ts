/** An entry, its id or its API URL. */
export type Reference = number | string | { readonly id: number | string };

const REFERENCE = /^(?:https:\/\/easyverein\.com\/api\/[^/]+\/(?:wastebasket\/)?([a-z0-9-]+)\/)?(\d+)\/?$/;

/** Reads the id from an entry, an id or an API URL. With `resource`, the URL of another endpoint is an error. */
export function toId(reference: Reference, resource?: string): number {
  const value = typeof reference === 'object' && reference !== null ? reference.id : reference;
  const [, urlResource, digits] = REFERENCE.exec(String(value).trim()) ?? [];
  const id = Number(digits);

  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new TypeError(`${JSON.stringify(reference)} is neither an id nor the URL of an entry`);
  }
  if (resource && urlResource && urlResource !== resource) {
    throw new TypeError(`${value} is the URL of an entry of ${urlResource}, not of ${resource}`);
  }
  return id;
}
