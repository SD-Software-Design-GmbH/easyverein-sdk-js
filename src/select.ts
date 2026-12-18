import type { Entries } from './entries.js';
import type { FieldSelection } from './fields.js';
import type { Answers } from './generated/resources.js';

declare const target: unique symbol;

/** The URL of a related entry. */
export type Link<Resource extends string> = string & { readonly [target]?: Resource };

/** What the API returns for an entry when no fields are selected. */
export type EntryOf<Resource extends string> = Resource extends keyof Entries
  ? Entries[Resource]
  : Resource extends keyof Answers
    ? Answers[Resource]
    : { id: number; [field: string]: unknown };

type TargetOf<Value> =
  NonNullable<Value> extends ReadonlyArray<infer Item>
    ? TargetOf<Item>
    : NonNullable<Value> extends { readonly [target]?: infer Resource extends string }
      ? Resource
      : never;

type RelationsOf<Entry> = {
  [Name in keyof Entry]: TargetOf<Entry[Name]> extends never ? never : Name;
}[keyof Entry];

/** The fields that can be selected for an entry. */
export type FieldsOf<Entry> = string extends keyof Entry
  ? FieldSelection
  : ReadonlyArray<
      | (keyof Entry & string)
      | { readonly [Name in RelationsOf<Entry>]?: FieldsOf<EntryOf<TargetOf<Entry[Name]>>> }
    >;

type FieldNames<Selection> = Selection extends ReadonlyArray<infer Item> ? Extract<Item, string> : never;
type Relations<Selection> = Selection extends ReadonlyArray<infer Item> ? Exclude<Item, string> : never;
type RelationNames<Selection> =
  Relations<Selection> extends infer Relation ? (Relation extends object ? keyof Relation : never) : never;
type NestedSelection<Selection, Name extends PropertyKey> =
  Extract<Relations<Selection>, Record<Name, unknown>> extends Record<Name, infer Nested> ? Nested : never;

type FieldValue<Entry, Name> = Name extends keyof Entry ? Entry[Name] : unknown;

type Expand<Value, Selection> = unknown extends Value
  ? any
  : Value extends ReadonlyArray<infer Item>
    ? Array<Expand<Item, Selection>>
    : Value extends Link<infer Resource>
      ? Selected<EntryOf<Resource>, Selection>
      : Value;

/** What the API returns for an entry with the selected fields. */
export type Selected<Entry, Selection> = {
  [Name in FieldNames<Selection>]: FieldValue<Entry, Name>;
} & {
  [Name in RelationNames<Selection>]: Expand<FieldValue<Entry, Name>, NestedSelection<Selection, Name>>;
};
