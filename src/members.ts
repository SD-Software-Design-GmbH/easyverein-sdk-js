import type { Client, CreateData } from './client.js';
import type { Member, MemberCustomFieldAssignment, MemberGroupAssignment } from './entries.js';
import { ApiError } from './errors.js';
import { toId, type Reference } from './ids.js';

export interface NewMember extends Omit<CreateData<'member'>, 'contact_details'> {
  /** Name, address and email of the member. */
  contact: CreateData<'contact-details'>;
}

export class Members {
  constructor(private readonly client: Client) {}

  /**
   * Creates the contact and the member. If the API rejects the member, the contact is moved to the wastebasket.
   *
   * With `is_application: true` this creates a membership application.
   */
  async create({ contact, ...member }: NewMember): Promise<Member> {
    const { id } = await this.client.create('contact-details', contact);
    try {
      return await this.client.create('member', { ...member, contact_details: id });
    } catch (error) {
      if (error instanceof ApiError && error.status < 500) await this.#removeContact(id, error);
      throw error;
    }
  }

  /** Accepts a membership application. easyVerein then assigns the next free membership number. */
  acceptApplication(member: Reference, joinDate?: string): Promise<Member> {
    return this.client.update('member', member, {
      is_application: false,
      ...(joinDate && { join_date: joinDate }),
    });
  }

  /**
   * Adds a member to a group. Dates have the format `YYYY-MM-DD`.
   *
   * A member who is already in the group stays in it, one who has left it joins again.
   */
  async addToGroup(member: Reference, group: Reference, start: string): Promise<MemberGroupAssignment> {
    const assignment = await this.findGroupAssignment(member, group);
    if (!assignment) {
      return this.client.create('member-group-assignment', {
        user_object: toId(member, 'member'),
        member_group: toId(group, 'member-group'),
        start,
      });
    }
    if (!assignment.end) return assignment;
    return this.client.update('member-group-assignment', assignment, {
      end: null,
      ...(assignment.end <= today() && { start }),
    });
  }

  /** Ends the membership in a group. Does nothing if the member is not in the group or leaves it before `end`. */
  async removeFromGroup(
    member: Reference,
    group: Reference,
    end: string,
  ): Promise<MemberGroupAssignment | undefined> {
    const assignment = await this.findGroupAssignment(member, group);
    return assignment && (!assignment.end || assignment.end > end)
      ? this.client.update('member-group-assignment', assignment, { end })
      : assignment;
  }

  /** Sets the value of a custom field, whether the member already has one or not. Dates are `YYYY-MM-DD`. */
  async setCustomField(
    member: Reference,
    customField: Reference,
    value: string | number | boolean,
  ): Promise<MemberCustomFieldAssignment> {
    const ids = { user_object: toId(member, 'member'), custom_field: toId(customField, 'custom-field') };
    const assignments = await this.client.list('member-custom-field-assignment', { filter: ids });
    const assignment = assignments.find(
      (entry) => toId(entry.user_object) === ids.user_object && toId(entry.custom_field) === ids.custom_field,
    );
    const text = typeof value === 'boolean' ? (value ? 'True' : 'False') : String(value);
    return assignment
      ? this.client.update('member-custom-field-assignment', assignment, { value: text })
      : this.client.create('member-custom-field-assignment', { ...ids, value: text });
  }

  async #removeContact(id: number, reason: ApiError): Promise<void> {
    try {
      await this.client.delete('contact-details', id);
    } catch {
      reason.message += ` (contact-details ${id} could not be removed)`;
    }
  }

  private async findGroupAssignment(
    member: Reference,
    group: Reference,
  ): Promise<MemberGroupAssignment | undefined> {
    const ids = { user_object: toId(member, 'member'), member_group: toId(group, 'member-group') };
    const assignments = await this.client.list('member-group-assignment', { filter: ids });
    return assignments.find(
      (entry) => toId(entry.user_object) === ids.user_object && toId(entry.member_group) === ids.member_group,
    );
  }
}

function today(): string {
  return new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
}
