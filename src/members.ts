import type { Client, CreateData } from './client.js';
import type { Member, MemberCustomFieldAssignment, MemberGroupAssignment } from './entries.js';
import { ApiError } from './errors.js';
import { toId, type Reference } from './ids.js';

export interface NewMember extends Omit<CreateData<'member'>, 'contact_details'> {
  contact: CreateData<'contact-details'>;
}

export class Members {
  constructor(private readonly client: Client) {}

  async create({ contact, ...member }: NewMember): Promise<Member> {
    const { id } = await this.client.create('contact-details', contact);
    try {
      return await this.client.create('member', { ...member, contact_details: id });
    } catch (error) {
      if (error instanceof ApiError) await this.client.delete('contact-details', id);
      throw error;
    }
  }

  acceptApplication(member: Reference, joinDate?: string): Promise<Member> {
    return this.client.update('member', member, {
      is_application: false,
      ...(joinDate && { join_date: joinDate }),
    });
  }

  async addToGroup(member: Reference, group: Reference, start: string): Promise<MemberGroupAssignment> {
    const assignment = await this.findGroupAssignment(member, group);
    if (!assignment) {
      return this.client.create('member-group-assignment', {
        user_object: toId(member),
        member_group: toId(group),
        start,
      });
    }
    return assignment.end
      ? this.client.update('member-group-assignment', assignment, { start, end: null })
      : assignment;
  }

  async removeFromGroup(
    member: Reference,
    group: Reference,
    end: string,
  ): Promise<MemberGroupAssignment | undefined> {
    const assignment = await this.findGroupAssignment(member, group);
    return assignment && this.client.update('member-group-assignment', assignment, { end });
  }

  async setCustomField(
    member: Reference,
    customField: Reference,
    value: string | number | boolean,
  ): Promise<MemberCustomFieldAssignment> {
    const ids = { user_object: toId(member), custom_field: toId(customField) };
    const assignments = await this.client.list('member-custom-field-assignment', { filter: ids });
    const assignment = assignments.find(
      (entry) => toId(entry.user_object) === ids.user_object && toId(entry.custom_field) === ids.custom_field,
    );
    const text = typeof value === 'boolean' ? (value ? 'True' : 'False') : String(value);
    return assignment
      ? this.client.update('member-custom-field-assignment', assignment, { value: text })
      : this.client.create('member-custom-field-assignment', { ...ids, value: text });
  }

  private async findGroupAssignment(
    member: Reference,
    group: Reference,
  ): Promise<MemberGroupAssignment | undefined> {
    const ids = { user_object: toId(member), member_group: toId(group) };
    const assignments = await this.client.list('member-group-assignment', { filter: ids });
    return assignments.find(
      (entry) => toId(entry.user_object) === ids.user_object && toId(entry.member_group) === ids.member_group,
    );
  }
}
