import type { Client } from './client.js';
import { toId } from './ids.js';

const RESOURCES = [
  'contact-details-change-request',
  'member-custom-field-assignment-change-request',
] as const;
const URL_RESOURCE = /\/api\/[^/]+\/([a-z-]+-change-request)\/\d+\/?$/;

/** The endpoint of a change request: bank details or a custom field. */
export type ChangeRequestResource = (typeof RESOURCES)[number];

/** An open change request of a member, with the endpoint it belongs to. */
export type ChangeRequest = Record<string, unknown> & { id: number; resource: ChangeRequestResource };

/**
 * Change requests of members that an admin accepts or denies, as `client.changeRequests`.
 *
 * @see https://docs.easyverein.com/api/change-requests
 */
export class ChangeRequests {
  constructor(private readonly client: Client) {}

  /**
   * Loads the open change requests for bank details and custom fields.
   *
   * `since` keeps only those created since then. `resource` loads only one kind, for admin roles that may see
   * only contacts or only members.
   */
  async list({ since, resource: only }: { since?: Date; resource?: ChangeRequestResource } = {}): Promise<
    ChangeRequest[]
  > {
    const lists = await Promise.all(
      RESOURCES.filter((resource) => !only || resource === only).map(async (resource) => {
        const entries = await this.client.request<{ results: Array<{ id: number }>; next: string | null }>(
          'GET',
          resource,
          { parameters: { limit: 100, ...(since && { created_at__gte: since }) } },
        );
        const all = [...entries.results];
        for (let next = entries.next; next;) {
          const page = await this.client.request<typeof entries>('GET', next);
          all.push(...page.results);
          next = page.next;
        }
        return all.map((entry) => ({ ...entry, resource }));
      }),
    );
    return lists.flat();
  }

  /** Accepts a change request. easyVerein takes over the value and deletes the request. */
  async accept(request: ChangeRequest | string): Promise<void> {
    await this.client.request('GET', `${pathOf(request)}/accept/`);
  }

  /** Denies a change request. */
  async deny(request: ChangeRequest | string): Promise<void> {
    await this.client.request('GET', `${pathOf(request)}/deny/`);
  }
}

function pathOf(request: ChangeRequest | string): string {
  const resource = typeof request === 'string' ? URL_RESOURCE.exec(request)?.[1] : request.resource;
  if (!resource || !(RESOURCES as readonly string[]).includes(resource)) {
    throw new TypeError('Pass a change request from list() or its API URL');
  }
  return `${resource}/${toId(typeof request === 'string' ? request : request.id, resource)}`;
}
