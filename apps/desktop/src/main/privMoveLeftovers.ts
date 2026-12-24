import type Database from "better-sqlite3-multiple-ciphers";
import { mergeSearchIndex } from "@nexus/db";
import { dropPassagesWithoutRecord, mergeKnowledgeIndex } from "./assistant/knowledge/store.js";

/**
 * Clears what is left of notes that have no row any more, because they went into
 * the private section: the assistant's passages of them and of their files, and
 * their words in the data of the two full-text indexes, which a delete alone
 * leaves there. A note in the trash has its row and keeps both.
 */
export function clearWordsOfGoneNotes(db: Database.Database): void {
  dropPassagesWithoutRecord(db);
  mergeKnowledgeIndex(db);
  mergeSearchIndex(db);
}

/** The `meta` key that says this has been done for the database. */
const DONE = "moved_note_copies_cleared";

/**
 * Clears what a move into the private section left in the database before 3.0.1:
 * the assistant's passages of the note and of its files, and their words in the
 * two full-text indexes (`privMove.ts` clears them itself now).
 *
 * Only a passage whose note or attachment has no row at all is dropped, and the
 * merge of an index leaves the words of present rows only. Once per database, in
 * one transaction with its mark, so a run that fails is repeated at the next
 * unlock. It has to run before the user can start a restore, whose undo could
 * bring back a note that has no row meanwhile.
 */
export function clearCopiesOfMovedNotes(db: Database.Database): void {
  if (db.prepare("SELECT 1 FROM meta WHERE key = ?").get(DONE) !== undefined) return;
  db.transaction(() => {
    clearWordsOfGoneNotes(db);
    db.prepare("INSERT INTO meta (key, value) VALUES (?, '1')").run(DONE);
  })();
}
