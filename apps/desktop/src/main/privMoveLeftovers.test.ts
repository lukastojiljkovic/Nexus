import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  NexusDatabase,
  NoteAttachmentStore,
  NoteStore,
  TaskAttachmentStore,
  openDatabase,
  rebuildSearchIndex,
} from "@nexus/db";
import { createKnowledgeService } from "./assistant/knowledge/index.js";
import { KnowledgeStore } from "./assistant/knowledge/store.js";
import { fixedEmbedder, insertEvent, insertNote, insertTask } from "./assistant/knowledge/testFixtures.js";
import { clearCopiesOfMovedNotes } from "./privMoveLeftovers.js";

const NOW = "2026-12-01T10:00:00.000Z";
const SIGNAL = new AbortController().signal;

let dir: string;
let db: NexusDatabase;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "nexus-moved-copies-"));
  db = openDatabase({ path: join(dir, "test.db") });
  for (const id of ["p1", "p2"]) {
    db.raw.prepare("INSERT INTO profiles (id, kind, name, created_at) VALUES (?, 'personal', ?, ?)").run(id, id, NOW);
  }
});

afterEach(async () => {
  db.close();
  await rm(dir, { recursive: true, force: true });
});

const attach = (store: NoteAttachmentStore | TaskAttachmentStore, ownerId: string, text: string): string => {
  const row = store.add(ownerId, { fileName: "a.txt", mime: "text/plain", sizeBytes: 9, sha256: "0".repeat(64) }, NOW);
  store.setExtractedText(row.id, text);
  return row.id;
};

function assistant(profileId: string) {
  return createKnowledgeService({
    db: db.raw,
    profileId,
    userData: dir,
    packPublicKeyPem: null,
    manualPages: [{ path: "assistant/manual/sr/uvod.md", text: "---\nid: uvod\ntitle: Uvod\n---\n# Uvod\n\nPriručnik." }],
    embedder: () => Promise.resolve(fixedEmbedder({ x: [1, 0] })),
    embedderId: () => Promise.resolve(null),
    autoIndex: false,
  });
}

/** What the 3.0.0 move into the private section did to a public note, after the sealed copy was written. */
function moveInAs300(profileId: string, noteId: string): void {
  new NoteStore(db.raw, profileId).hardDelete(noteId);
  rebuildSearchIndex(db.raw);
}

const rowsNaming = (index: "search_fts" | "knowledge_fts", word: string): number => {
  const sql = `SELECT count(*) AS n FROM ${index}_data WHERE instr(block, CAST(? AS BLOB)) > 0`;
  return (db.raw.prepare(sql).get(word) as { n: number }).n;
};

const everything = () => ({
  passages: db.raw.prepare("SELECT * FROM knowledge_chunks ORDER BY id").all(),
  vectors: db.raw.prepare("SELECT * FROM knowledge_vectors ORDER BY chunk_id").all(),
  cursors: db.raw.prepare("SELECT * FROM knowledge_cursors ORDER BY profile_id, source").all(),
  entries: db.raw.prepare("SELECT * FROM search_entries ORDER BY id").all(),
  notes: db.raw.prepare("SELECT * FROM notes ORDER BY id").all(),
  files: db.raw.prepare("SELECT * FROM note_attachments ORDER BY id").all(),
});

describe("clearCopiesOfMovedNotes", () => {
  it("clears what an earlier move left with the assistant and in both indexes", async () => {
    insertNote(db, { id: "n1", profileId: "p1", title: "Tajna", plaintext: "zebrica" });
    const fileId = attach(new NoteAttachmentStore(db.raw, "p1"), "n1", "zirafica");
    insertNote(db, { id: "n2", profileId: "p1", title: "Javna", plaintext: "javorak" });
    await assistant("p1").sync(SIGNAL);
    moveInAs300("p1", "n1");
    const left = (): unknown[] =>
      db.raw.prepare("SELECT DISTINCT source_id AS id FROM knowledge_chunks WHERE kind IN ('note', 'file') ORDER BY 1").all();
    expect(left()).toEqual([{ id: fileId }, { id: "n1" }, { id: "n2" }]);
    const words = () =>
      (["search_fts", "knowledge_fts"] as const).flatMap((index) => ["zebrica", "zirafica"].map((word) => rowsNaming(index, word)));
    expect(words()).not.toContain(0);

    clearCopiesOfMovedNotes(db.raw);

    expect(left()).toEqual([{ id: "n2" }]);
    expect(words()).toEqual([0, 0, 0, 0]);
    const hits = await assistant("p1").search({ text: "javorak", limit: 5, locale: "sr" }, SIGNAL);
    expect(hits.map((hit) => hit.citation.id)).toEqual(["n2"]);
  });

  it("clears the words of the passages also when their index was in the middle of a merge", async () => {
    // Nothing merges before the one step below, which stops after the first words, "0zebrica" among them.
    db.raw.prepare("INSERT INTO knowledge_fts (knowledge_fts, rank) VALUES ('automerge', 0), ('crisismerge', 1000)").run();
    insertNote(db, { id: "n1", profileId: "p1", title: "Tajna", plaintext: "0zebrica" });
    await assistant("p1").sync(SIGNAL);
    for (let note = 2; note < 9; note += 1) {
      const words = Array.from({ length: 900 }, (_, i) => `w${note}x${i}`);
      insertNote(db, { id: `n${note}`, profileId: "p1", title: "Javna", plaintext: words.join(" ") });
      await assistant("p1").sync(SIGNAL);
    }
    db.raw.prepare("INSERT INTO knowledge_fts (knowledge_fts, rank) VALUES ('merge', 1)").run();
    moveInAs300("p1", "n1");
    expect(rowsNaming("knowledge_fts", "0zebrica")).toBeGreaterThan(0);

    clearCopiesOfMovedNotes(db.raw);

    expect(rowsNaming("knowledge_fts", "0zebrica")).toBe(0);
    db.raw.prepare("INSERT INTO knowledge_fts (knowledge_fts) VALUES ('integrity-check')").run();
  });

  it("leaves everything else as it was: public and deleted notes, tasks, events, the manual, another profile", async () => {
    for (const profileId of ["p1", "p2"]) {
      const id = (name: string): string => `${name}-${profileId}`;
      insertNote(db, { id: id("public"), profileId, title: "Javna", plaintext: "javorak" });
      insertNote(db, { id: id("trashed"), profileId, title: "Obrisana", plaintext: "obrisanko" });
      insertTask(db, { id: id("task"), profileId, title: "Zadatak", description: "zadatko" });
      insertEvent(db, { id: id("event"), profileId, title: "Dogadjaj", description: "dogadjajko" });
      attach(new NoteAttachmentStore(db.raw, profileId), id("public"), "prilozak");
      attach(new NoteAttachmentStore(db.raw, profileId), id("trashed"), "obrisani prilozak");
      attach(new TaskAttachmentStore(db.raw, profileId), id("task"), "zadatkov prilozak");
      await assistant(profileId).sync(SIGNAL);
      // Deleted after the pass, so that its passages are still there for a restore from the trash.
      new NoteStore(db.raw, profileId).softDelete(id("trashed"), NOW);
    }
    const before = everything();
    expect(before.passages.length).toBeGreaterThanOrEqual(16);
    expect(before.vectors).toHaveLength(before.passages.length);

    clearCopiesOfMovedNotes(db.raw);

    expect(everything()).toEqual(before);
    for (const word of ["javorak", "zadatko", "dogadjajko", "prilozak"]) {
      expect((await assistant("p2").search({ text: word, limit: 5, locale: "sr" }, SIGNAL)).length).toBeGreaterThan(0);
    }
  });

  it("runs once, and again only after a run that failed", async () => {
    insertNote(db, { id: "n1", profileId: "p1", title: "Tajna", plaintext: "zebrica" });
    await assistant("p1").sync(SIGNAL);
    moveInAs300("p1", "n1");
    const passages = (): number => new KnowledgeStore(db.raw, "p1").countChunksForProfile();
    const before = passages();
    db.raw.exec("CREATE TEMP TRIGGER refuse BEFORE DELETE ON main.knowledge_chunks BEGIN SELECT RAISE(ABORT, 'refused'); END");
    expect(() => clearCopiesOfMovedNotes(db.raw)).toThrow("refused");
    db.raw.exec("DROP TRIGGER refuse");
    expect(passages()).toBe(before);

    clearCopiesOfMovedNotes(db.raw);
    expect(passages()).toBe(before - 1);

    insertNote(db, { id: "n2", profileId: "p1", title: "Nova", plaintext: "zebrica" });
    await assistant("p1").sync(SIGNAL);
    db.raw.prepare("DELETE FROM notes WHERE id = 'n2'").run();
    clearCopiesOfMovedNotes(db.raw);
    expect(passages()).toBe(before);
  });
});
