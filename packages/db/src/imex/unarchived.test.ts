import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, uuidv7 } from "../index.js";
import type { NexusDatabase, UnarchivedRow } from "../index.js";
import { putBackUnarchived, readUnarchived } from "./unarchived.js";

const NOW = "2026-02-01T00:00:00.000Z";

let dir: string;
let db: NexusDatabase;
let profile: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nexus-unarchived-"));
  db = openDatabase({ path: join(dir, "unarchived.db") });
  profile = createProfile();
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

function createProfile(): string {
  const id = uuidv7();
  db.raw.prepare("INSERT INTO profiles (id, kind, name, created_at) VALUES (?, 'personal', 'P', ?)").run(id, NOW);
  return id;
}

function addBook(id: string, owner = profile): void {
  db.raw
    .prepare("INSERT INTO library_items (id, profile_id, kind, title, creators_json, tags_json, status, created_at, updated_at) VALUES (?, ?, 'book', 'B', '[]', '[]', 'planned', ?, ?)")
    .run(id, owner, NOW, NOW);
}

function lend(id: string, book: string, to: string, returned: string | null = null): void {
  db.raw
    .prepare("INSERT INTO library_loans (id, item_id, to_name, lent_on, returned_on, created_at, updated_at) VALUES (?, ?, ?, '2026-01-01', ?, ?, ?)")
    .run(id, book, to, returned, NOW, NOW);
}

/** An archive carries the settings with their tier, and without the temperature. */
function addSettings(temperature: number | null, owner = profile): void {
  db.raw
    .prepare("INSERT INTO assistant_settings (profile_id, default_tier, temperature, updated_at) VALUES (?, 'speed', ?, ?)")
    .run(owner, temperature, NOW);
}

const loans = (): unknown[] => db.raw.prepare("SELECT to_name AS name, returned_on AS returned FROM library_loans ORDER BY name").all();
const settings = (): unknown => db.raw.prepare("SELECT default_tier AS tier, temperature FROM assistant_settings WHERE profile_id = ?").get(profile);

/** Empties what the replace of a profile empties, and gives back what was read before it. */
function emptied(): UnarchivedRow[] {
  const rows = readUnarchived(db.raw, profile);
  db.raw.exec("DELETE FROM library_loans; UPDATE assistant_settings SET temperature = NULL");
  return rows;
}

describe("what no archive carries", () => {
  it("is read of one profile alone, and only where there is something", () => {
    const other = createProfile();
    addBook("mine");
    addBook("theirs", other);
    lend("l1", "mine", "Ana");
    lend("l2", "theirs", "Eva");
    addSettings(0.8);
    addSettings(null, other);
    expect(readUnarchived(db.raw, profile)).toEqual([
      { table: "library_loans", module: "library", parentId: "mine", row: expect.objectContaining({ id: "l1", to_name: "Ana" }) },
      { table: "assistant_settings", module: "assistant", parentId: null, row: expect.objectContaining({ temperature: 0.8 }) },
    ]);
    expect(readUnarchived(db.raw, other).map(({ table }) => table)).toEqual(["library_loans"]);
  });

  it("goes back beside the record it belongs to, and nowhere when that is gone or another profile's", () => {
    const other = createProfile();
    for (const id of ["stays", "goes", "moves"]) {
      addBook(id);
      lend(`loan of ${id}`, id, id);
    }
    const rows = emptied();
    db.raw.exec("DELETE FROM library_items WHERE id = 'goes'");
    db.raw.prepare("UPDATE library_items SET profile_id = ? WHERE id = 'moves'").run(other);
    putBackUnarchived(db.raw, profile, rows);
    expect(loans()).toEqual([{ name: "stays", returned: null }]);
  });

  it("fills in what an archive leaves out of the settings, and touches no other field and no other profile", () => {
    const other = createProfile();
    addSettings(0.8);
    addSettings(null, other);
    const rows = emptied();
    db.raw.exec("UPDATE assistant_settings SET default_tier = 'balance'");
    putBackUnarchived(db.raw, profile, rows);
    expect(settings()).toEqual({ tier: "balance", temperature: 0.8 });
    expect(readUnarchived(db.raw, other)).toEqual([]);
  });

  it("never replaces what is there: the first row given wins", () => {
    addBook("book");
    lend("first", "book", "Ana");
    addSettings(0.8);
    const older = emptied();
    lend("first", "book", "Ana", "2026-01-20");
    lend("second", "book", "Eva");
    db.raw.exec("UPDATE assistant_settings SET temperature = 0.9");
    const newer = emptied();
    putBackUnarchived(db.raw, profile, [...newer, ...older]);
    expect(loans()).toEqual([{ name: "Ana", returned: "2026-01-20" }, { name: "Eva", returned: null }]);
    expect(settings()).toEqual({ tier: "speed", temperature: 0.9 });
  });

  it("leaves out an older loan of a book that somebody else has now", () => {
    addBook("book");
    lend("first", "book", "Ana");
    const older = emptied();
    lend("second", "book", "Eva");
    putBackUnarchived(db.raw, profile, older);
    expect(loans()).toEqual([{ name: "Eva", returned: null }]);
  });
});
