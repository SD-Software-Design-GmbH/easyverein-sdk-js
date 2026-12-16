import type { Entries } from './entries.js';
import type { FieldSelection } from './fields.js';

declare const target: unique symbol;

export type Link<Resource extends string> = string & { readonly [target]?: Resource };

export type EntryOf<Resource extends string> = Resource extends keyof Entries
  ? Entries[Resource]
  : { id: number; [field: string]: unknown };

type FieldNames<Selection extends FieldSelection> = Extract<Selection[number], string>;
type Relations<Selection extends FieldSelection> = Exclude<Selection[number], string>;
type RelationNames<Selection extends FieldSelection> =
  Relations<Selection> extends infer Relation ? (Relation extends object ? keyof Relation : never) : never;
type NestedSelection<Selection extends FieldSelection, Name extends PropertyKey> =
  Extract<Relations<Selection>, Record<Name, unknown>> extends Record<
    Name,
    infer Nested extends FieldSelection
  >
    ? Nested
    : never;

type FieldValue<Entry, Name> = Name extends keyof Entry ? Entry[Name] : unknown;

type Expand<Value, Selection extends FieldSelection> = unknown extends Value
  ? any
  : Value extends ReadonlyArray<infer Item>
    ? Array<Expand<Item, Selection>>
    : Value extends Link<infer Resource>
      ? Selected<EntryOf<Resource>, Selection>
      : Value;

export type Selected<Entry, Selection extends FieldSelection> = {
  [Name in FieldNames<Selection>]: FieldValue<Entry, Name>;
} & {
  [Name in RelationNames<Selection>]: Expand<FieldValue<Entry, Name>, NestedSelection<Selection, Name>>;
};
