/**
 * Test data: one profile with a row in every table it can have one in, and a
 * value in every column. It is read off the schema, so a table or a column that a
 * later migration adds is filled too, and a test that walks the tables meets it
 * without anybody having to remember it.
 */
import {
  START_FEN,
  emptyCalculatorSession,
  emptyCanvasScene,
  foodRefText,
  reversi,
  serializeCalculatorSession,
  serializeCanvasScene,
  serializeHabitSchedule,
  serializeRecurrenceRule,
} from "@nexus/core";
import { emptyMiniappsData, uuidv7, type NexusDatabase } from "@nexus/db";

type Row = Record<string, unknown>;

interface Column {
  name: string;
  type: string;
  dflt_value: string | null;
}

interface Reference {
  from: string;
  table: string;
  to: string | null;
}

/** The tables that hold no records of a profile: the database's own facts, sync, and the search indexes, which are built from the rest. By name, so that a new table is walked until somebody says otherwise. */
const NOT_RECORDS = new Set([
  "meta", "sqlite_schema", "sqlite_sequence",
  "sync_account", "sync_cursor", "sync_journal", "sync_outbox", "sync_quarantine", "sync_row_state",
  "search_entries", "knowledge_chunks", "knowledge_cursors", "knowledge_vectors",
]);

const INSTANT = "2026-01-02T10:00:00.000Z";
const DAILY = serializeRecurrenceRule({ freq: { kind: "daily", interval: 1 }, end: { kind: "never" } });

/** The values a store reads back only in a shape of its own, or that the table allows only together. A null is a column that cannot have a value beside the others. */
const VALUES: Readonly<Record<string, Row>> = {
  arcade_scores: { variant: "beginner", best_score: null, best_lines: null },
  assistant_messages: {
    role: "tool",
    ordinal: 0,
    citations_json: JSON.stringify([{ kind: "pack", id: "p", title: "P", safety: true }]),
  },
  backup_settings: { last_error: null },
  boards_saves: {
    state: JSON.stringify(reversi.toJSON(reversi.initialState())),
    events: "[]",
    seats: JSON.stringify(["human", "computer"]),
    moves: 0,
  },
  boards_stats: { played: 3 },
  calc_sessions: { session: serializeCalculatorSession(emptyCalculatorSession()) },
  canvas_boards: { scene: serializeCanvasScene(emptyCanvasScene()) },
  cardgame_saves: { game: "klondike", variant: "draw1", moves_json: "[]" },
  cardgame_stats: { variant: "draw1" },
  cards: { kind: "cloze", cloze_text: "{{c1::da}}", cloze_ordinal: 1, problem_steps: null, due: INSTANT, last_review: INSTANT },
  chess_games: { pgn: "1. e4 *", result: "unfinished", time_control: "600+5" },
  chess_level_stats: { played: 3 },
  chess_resume: { start_fen: START_FEN, fen: START_FEN, moves: "[]", time_control: "600+5" },
  circuit_chassis: { wheel_track_cm: 12, wheel_width_cm: 2 },
  cookbook_food_matches: { name: "hleb", name_key: "hleb" },
  cookbook_ingredients: { unit: "head" },
  cookbook_recipes: {
    licence_id: null,
    licence_title: null,
    licence_author: null,
    licence_url: null,
    licence_attribution: null,
  },
  culture_tracks: { mime: "audio/mpeg", release_year: 1999 },
  dashboard_widgets: { config: "{}", widget_id: "tasks:today" },
  document_renewals: { previous_expiry: "2025-01-02" },
  elec_settings: { runner_choice: "wsl" },
  emergency_cards: { date_of_birth: "1990-01-02", allergies: "[]", conditions: "[]", medications: "[]" },
  emergency_contacts: { person_id: null },
  event_templates: {
    payload: JSON.stringify({
      title: "T", allDay: true, startTime: null, durationMinutes: null, location: null,
      description: null, category: null, reminderOffsets: [], recurrence: null,
    }),
  },
  events: { recurrence_exdates: '["2026-01-03"]' },
  fin_recurring: { next_run: "2027-01-02" },
  fin_transactions: { counter_account_id: null },
  fit_exercises: { equipment: "sopstvena-tezina", pattern: "vertikalno-privlacenje" },
  fit_foods: { category: "povrce" },
  focus_sessions: { ended_at: "2026-01-02T10:25:00.000Z" },
  habits: { schedule: serializeHabitSchedule({ kind: "quota", perWeek: 3 }) },
  lab_logs: { columns: '["t"]' },
  lab_offgrid: { devices: "[]" },
  lab_samples: { values_json: "[1]" },
  library_items: { wikidata_id: "Q42", season: null, episode: null, seasons_total: null, episodes_total: null },
  miniapps_state: { payload: JSON.stringify(emptyMiniappsData()) },
  notifications: { snoozed_until: INSTANT },
  note_snapshots: { plaintext: "" },
  note_templates: { content: '{"type":"doc"}' },
  ntf_settings: { quiet_from: "22:00", quiet_to: "07:00", morning_hour: "09:00" },
  pantry_items: { barcode: "12345678" },
  people: { year: 1990 },
  puzzles_saves: {
    puzzle: "nonogram",
    variant: "5x5",
    state_json: JSON.stringify({ width: 5, height: 5, marks: new Array(25).fill(0) }),
  },
  puzzles_stats: { variant: "easy", best_distance: null },
  recordings: { is_diary: 1, tags: '["a"]' },
  review_log: { due: INSTANT, review: INSTANT },
  study_plans: { weekday_minutes: "[60,60,60,60,60,60,60]" },
  task_lists: { view_config: null },
  task_templates: {
    payload: JSON.stringify({
      title: "T", description: null, priority: "low", dueOffsetDays: null,
      reminderOffsets: [], recurrence: null, tagNames: [], subtaskTitles: [],
    }),
  },
  tasks: { status: "done" },
  timers_countdowns: { remaining_seconds: null },
  tracked_documents: { reminder_offsets: "[30]" },
  vehicles: { vin: "A".repeat(17) },
};

/** What a column holds, by what the table's own rule says and then by the way the schema names things. Never its default, which a lost value comes back as. */
function valueOf({ name, type, dflt_value: unset }: Column, sql: string): unknown {
  const rule = (pattern: string): string | undefined => new RegExp(`\\b${name}\\b\\s*${pattern}`).exec(sql)?.[1];
  const allowed = rule("IN\\s*\\(([^)]*)\\)")?.split(",").map((value) => value.trim());
  const other = allowed?.find((value) => value !== unset);
  if (other !== undefined) return other.startsWith("'") ? other.slice(1, -1) : Number(other);
  if (type === "INTEGER" || type === "REAL") {
    const least = Number(rule("(?:BETWEEN|>=)\\s*([\\d.]+)") ?? (type === "REAL" ? 0.8 : 1));
    return String(least) === unset ? least + 1 : least;
  }
  if (type === "BLOB") return Buffer.from([0, 0]);
  if (/(^|_)at$/.test(name)) return INSTANT;
  if (/(_on|date|day|_start|_end)$/.test(name)) return "2026-01-02";
  if (/_time$/.test(name)) return "10:00";
  if (/(^|_)id$/.test(name)) return uuidv7();
  if (/currency$/.test(name)) return "RSD";
  if (/mime$/.test(name)) return "image/png";
  if (/(sha256|hash)$/.test(name)) return "ab".repeat(32);
  if (/(^|_)(link|url)$/.test(name)) return "https://example.org/";
  if (/rank$/.test(name)) return "i1";
  if (/color$/.test(name)) return "zlato";
  if (/exercise_ref$/.test(name)) return "catalogue:zgibovi";
  if (/food_ref$/.test(name)) return foodRefText({ kind: "catalogue", id: "hleb" });
  if (/recurrence$/.test(name)) return DAILY;
  if (/tags_json$/.test(name)) return '["a"]';
  if (/_offsets$/.test(name)) return "[30]";
  if (/_json$/.test(name)) return "[]";
  return `x ${name}`;
}

/** The tables a profile has records in. */
export function recordTables(db: NexusDatabase): string[] {
  const tables = db.raw.prepare("SELECT name FROM pragma_table_list WHERE schema = 'main' AND type = 'table'").all() as { name: string }[];
  return tables.map(({ name }) => name).filter((name) => !NOT_RECORDS.has(name)).sort();
}

/** Gives the profile a row in every table that has none of its own yet, the parents first. */
export function seedEveryTable(db: NexusDatabase, profileId: string): void {
  const made = new Map<string, Row>([["profiles", { id: profileId }]]);
  const insert = (table: string, row: Row): void => {
    const names = Object.keys(row);
    db.raw
      .prepare(`INSERT INTO "${table}" (${names.map((name) => `"${name}"`).join(", ")}) VALUES (${names.map((name) => `@${name}`).join(", ")})`)
      .run(row);
  };
  const seed = (table: string): Row => {
    const existing = made.get(table);
    if (existing !== undefined) return existing;
    const references = db.raw.pragma(`foreign_key_list("${table}")`) as Reference[];
    const { sql } = db.raw.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as { sql: string };
    const rules = sql.replace(/--.*$/gm, "");
    const row: Row = {};
    const named = new Set<string>();
    for (const column of db.raw.pragma(`table_info("${table}")`) as Column[]) {
      const given = VALUES[table]?.[column.name];
      const reference = references.find(({ from }) => from === column.name);
      if (given !== undefined) row[column.name] = given;
      else if (column.name === "profile_id") row.profile_id = profileId;
      else if (column.name === "deleted_at" || reference?.table === table) row[column.name] = null;
      else if (reference === undefined) row[column.name] = valueOf(column, rules);
      else {
        const parent = seed(reference.table);
        const key = reference.to ?? "id";
        // The two ends of a link are two rows.
        const second = named.has(reference.table);
        row[column.name] = second ? uuidv7() : parent[key];
        if (second) insert(reference.table, { ...parent, [key]: row[column.name] });
        named.add(reference.table);
      }
      const value = row[column.name];
      if (value !== null && column.dflt_value === (typeof value === "string" ? `'${value}'` : String(value))) {
        throw new Error(`${table}.${column.name} was given its default, which a lost value comes back as: say another one in VALUES.`);
      }
    }
    insert(table, row);
    made.set(table, row);
    return row;
  };
  for (const table of recordTables(db)) seed(table);
  // The one name of a row that the schema does not know to be one.
  db.raw.prepare("UPDATE dashboard_settings SET active_set_id = (SELECT id FROM dashboard_sets) WHERE profile_id = ?").run(profileId);
}
