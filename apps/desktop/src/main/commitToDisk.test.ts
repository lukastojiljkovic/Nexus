import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, type NexusDatabase } from "@nexus/db";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { commitToDisk } from "./commitToDisk.js";

const NORMAL = 1;
const FULL = 2;

let dir: string;
let db: NexusDatabase;
const synchronous = (): unknown => db.raw.pragma("synchronous", { simple: true });
const count = (): unknown => db.raw.prepare("SELECT count(*) FROM t").pluck().get();
const add = (): void => void db.raw.prepare("INSERT INTO t VALUES (1)").run();

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nexus-commit-"));
  db = openDatabase({ path: join(dir, "nexus.db") });
  db.raw.exec("CREATE TABLE t (a)");
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("a commit that has to be on the disk", () => {
  it("is synced, and the next one is left to the system again as before", () => {
    expect(synchronous()).toBe(NORMAL);
    expect(commitToDisk(db.raw, () => (add(), synchronous()))).toBe(FULL);
    expect([synchronous(), count(), db.raw.inTransaction]).toEqual([NORMAL, 1, false]);
  });

  it("is taken back whole when it fails", () => {
    const failing = (): never => {
      add();
      throw new Error("the disk is full");
    };
    expect(() => commitToDisk(db.raw, failing)).toThrow("the disk is full");
    expect([synchronous(), count(), db.raw.inTransaction]).toEqual([NORMAL, 0, false]);
  });
});
