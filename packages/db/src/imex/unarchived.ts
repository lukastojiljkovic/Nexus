import type Database from "better-sqlite3-multiple-ciphers";

type DatabaseHandle = Database.Database;

/** One row an archive says nothing about, or the columns of a row it leaves out. */
export interface UnarchivedRow {
  table: string;
  /** The module it is shown in: an archive module or a kit module's id. */
  module: string;
  /** The archived record it belongs to, or null when it belongs to the profile itself. */
  parentId: string | null;
  row: Readonly<Record<string, unknown>>;
}

interface Unarchived {
  table: string;
  module: string;
  /** The column that names the archived record it belongs to, or null when there is none. */
  parent: string | null;
  /** Which rows are the profile's. Asked of a row about to be written too, so one whose record is gone is not. */
  scope: string;
  /** For a row the archive does carry: the columns it leaves out, each with the default it comes back with. Absent when the whole row is left out. */
  columns?: Readonly<Record<string, string>>;
}

const OF_PROFILE = "profile_id = @profile";
/** Whether the record that `key` names is the profile's. A question about one row, so it is one lookup and never a list of all records. */
const belongsTo = (records: string, key: string): string =>
  `EXISTS (SELECT 1 FROM ${records} AS record WHERE record.id = ${key} AND record.${OF_PROFILE})`;

/**
 * What a profile holds that no archive carries, and that replacing the profile
 * therefore empties. The first three go with the records they belong to, through
 * the foreign key; the others are emptied where those records are written.
 */
const UNARCHIVED: readonly Unarchived[] = [
  {
    table: "library_loans",
    module: "library",
    parent: "item_id",
    scope: belongsTo("library_items", "library_loans.item_id"),
  },
  {
    table: "culture_plan_tickets",
    module: "culture",
    parent: "plan_id",
    scope: belongsTo("culture_plans", "culture_plan_tickets.plan_id"),
  },
  {
    table: "cookbook_collection_recipes",
    module: "cookbook",
    // The shelves are in no archive either, but nothing empties them.
    parent: "recipe_id",
    scope: `${belongsTo("cookbook_recipes", "cookbook_collection_recipes.recipe_id")}
        AND ${belongsTo("cookbook_collections", "cookbook_collection_recipes.collection_id")}`,
  },
  { table: "wiki_history", module: "wiki", parent: null, scope: OF_PROFILE },
  { table: "ntf_settings", module: "notifications", parent: null, scope: OF_PROFILE, columns: { appetite_asked: "0" } },
  {
    table: "assistant_settings",
    module: "assistant",
    parent: null,
    scope: OF_PROFILE,
    columns: {
      chat_model_id: "NULL",
      context_tokens: "NULL",
      temperature: "NULL",
      top_p: "NULL",
      top_k: "NULL",
      repeat_penalty: "NULL",
      idle_unload_minutes: "15",
      auto_compact: "1",
    },
  },
];

/**
 * What of `UNARCHIVED` the profile holds now, beside its deleted records too. A row
 * whose left-out columns are all at their defaults holds nothing.
 */
export function readUnarchived(db: DatabaseHandle, profileId: string): UnarchivedRow[] {
  return UNARCHIVED.flatMap(({ table, module, parent, scope, columns }) => {
    const names = columns === undefined ? "*" : Object.keys(columns).join(", ");
    const held = Object.entries(columns ?? {}).map(([name, unset]) => `${name} IS NOT ${unset}`).join(" OR ") || "1";
    const rows = db.prepare(`SELECT ${names} FROM ${table} WHERE ${scope} AND (${held})`).all({ profile: profileId });
    return (rows as Record<string, unknown>[]).map((row) => ({
      table,
      module,
      parentId: parent === null ? null : String(row[parent]),
      row,
    }));
  });
}

/**
 * Writes `rows` back into a profile that has just been replaced: those whose
 * record it still has, and never over what is there already, so of two rows for
 * one place the first given stays.
 */
export function putBackUnarchived(db: DatabaseHandle, profileId: string, rows: readonly UnarchivedRow[]): void {
  for (const { table, scope, columns } of UNARCHIVED) {
    const own = rows.filter((one) => one.table === table).map(({ row }) => row);
    if (own.length === 0) continue;
    const names = Object.keys(own[0]!);
    const write = db.prepare(
      columns === undefined
        ? `INSERT INTO ${table} (${names.join(", ")})
           SELECT * FROM (SELECT ${names.map((name) => `@${name} AS ${name}`).join(", ")}) AS ${table} WHERE ${scope}
           ON CONFLICT DO NOTHING`
        : `UPDATE ${table}
           SET ${Object.entries(columns).map(([name, unset]) => `${name} = iif(${name} IS ${unset}, @${name}, ${name})`).join(", ")}
           WHERE ${scope}`,
    );
    for (const row of own) write.run({ ...row, profile: profileId });
  }
}
