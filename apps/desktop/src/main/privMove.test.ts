import { mkdtemp, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { sniffMime } from "@nexus/core";
import type { KdfParams } from "@nexus/core/auth";
import {
  CardStore,
  MAX_NOTE_ATTACHMENT_BYTES,
  MAX_NOTE_UPDATE_BYTES,
  NexusDatabase,
  NoteAttachmentStore,
  NoteStore,
  PrivateNoteStore,
  PrivateSettingsStore,
  mergeSearchIndex,
  openDatabase,
  rebuildSearchIndex,
  uuidv7,
} from "@nexus/db";
import { generateRecoveryCode } from "@nexus/core/auth";
import {
  privAddAttachment,
  privList,
  privLock,
  privRead,
  privSetup,
  privWrite,
  resetPrivStateForTests,
  type PrivDeps,
} from "./priv.js";
import { createKnowledgeService } from "./assistant/knowledge/index.js";
import { KnowledgeStore, mergeKnowledgeIndex } from "./assistant/knowledge/store.js";
import { compactNow } from "./notes.js";
import { moveNoteToPrivate, movePrivateNoteOut, type PrivMoveDeps } from "./privMove.js";

/** Argon2id small enough for a test run — `priv.test.ts`'s own parameters. */
const FAST_KDF_PARAMS: KdfParams = {
  algorithm: "argon2id",
  memoryKiB: 8,
  iterations: 1,
  parallelism: 1,
};

const DEVICE_SECRET = new Uint8Array(32).fill(7);
const PASSPHRASE = "tajna-lozinka-1";

let dir: string;
let db: NexusDatabase;
let profileId: string;
/** The `PrivDeps.privBlobs` seam, in memory — id → sealed container. */
let privBlobFiles: Map<string, Uint8Array>;
/** The PUBLIC content-addressed blob store, in memory — sha256 → plaintext bytes. */
let publicBlobs: Map<string, Uint8Array>;
/** Every `releaseBlob` call, in order — what move-in must GC after the teardown. */
let releasedHashes: string[];

function createProfile(name: string): string {
  const id = `p-${name}`;
  db.raw
    .prepare("INSERT INTO profiles (id, kind, name, created_at) VALUES (?, ?, ?, ?)")
    .run(id, "personal", name, new Date().toISOString());
  return id;
}

function makePrivDeps(): PrivDeps {
  return {
    privateNotes: (pid) => new PrivateNoteStore(db.raw, pid),
    privateSettings: (pid) => new PrivateSettingsStore(db.raw, pid),
    listProfileIds: () =>
      (db.raw.prepare("SELECT id FROM profiles").all() as { id: string }[]).map((row) => row.id),
    deviceSecret: () => DEVICE_SECRET,
    earlierDeviceSecrets: () => [],
    kdfParams: () => FAST_KDF_PARAMS,
    verifyAccountPasscode: async () => ({ ok: true }),
    accountHasPasscode: () => true,
    isAccountRecoveryCode: async () => false,
    regenerateRecoveryKit: async () => generateRecoveryCode(),
    runInTransaction: (write) => db.raw.transaction(write)(),
    privBlobs: {
      write: async (id, sealed) => {
        privBlobFiles.set(id, sealed);
      },
      read: async (id) => {
        const sealed = privBlobFiles.get(id);
        if (sealed === undefined) throw new Error(`No private blob "${id}".`);
        return sealed;
      },
      remove: async (id) => {
        privBlobFiles.delete(id);
      },
      list: async () => [...privBlobFiles.keys()],
    },
    privateUndoPending: () => false,
    flushEditors: () => Promise.resolve(),
    stillThisSession: () => true,
    now: () => new Date(),
  };
}

function makeDeps(): PrivMoveDeps {
  return {
    priv: makePrivDeps(),
    notes: (pid) => new NoteStore(db.raw, pid),
    noteAttachments: (pid) => new NoteAttachmentStore(db.raw, pid),
    cards: (pid) => new CardStore(db.raw, pid),
    readBlob: async (sha256) => publicBlobs.get(sha256) ?? null,
    saveBlob: async (bytes) => {
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      const created = !publicBlobs.has(sha256);
      publicBlobs.set(sha256, bytes);
      return { sha256, created };
    },
    releaseBlob: async (_pid, sha256) => {
      releasedHashes.push(sha256);
      if (countRows("note_attachments", "sha256", sha256) === 0) publicBlobs.delete(sha256);
    },
    sniffMime,
    runInTransaction: (write) => db.raw.transaction(write)(),
    rebuildSearchIndex: () => {
      rebuildSearchIndex(db.raw);
    },
    mergeSearchIndex: () => mergeSearchIndex(db.raw),
    knowledge: (pid) => new KnowledgeStore(db.raw, pid),
    mergeKnowledgeIndex: () => mergeKnowledgeIndex(db.raw),
    settleUndoAfterCrossing: () => {},
    now: () => new Date(),
  };
}

/** Sets PRIV up (separate passphrase, no kit) and leaves the section unlocked. */
async function setUpPriv(deps: PrivMoveDeps): Promise<void> {
  const result = await privSetup(deps.priv, profileId, {
    credential: PASSPHRASE,
    usesAccountPasscode: false,
    regenerateKit: false,
  });
  expect(result.ok).toBe(true);
}

/** A real Yjs state: one paragraph of `text`, plus optional `attachmentImage` blocks naming ids. */
function docState(text: string, attachmentIds: string[] = []): Uint8Array {
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment("default");
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.insert(0, [new Y.XmlText(text)]);
  fragment.insert(0, [paragraph]);
  fragment.insert(
    1,
    attachmentIds.map((id) => {
      const node = new Y.XmlElement("attachmentImage");
      node.setAttribute("attachmentId", id);
      return node;
    }),
  );
  const state = Y.encodeStateAsUpdate(doc);
  doc.destroy();
  return state;
}

/** Every `attachmentImage` id inside a base64 Yjs state. */
function attachmentIdsIn(yjsStateBase64: string): string[] {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, new Uint8Array(Buffer.from(yjsStateBase64, "base64")));
  const ids: string[] = [];
  const walk = (node: Y.XmlElement | Y.XmlText | Y.XmlHook): void => {
    if (!(node instanceof Y.XmlElement)) return;
    if (node.nodeName === "attachmentImage") {
      const id = node.getAttribute("attachmentId");
      if (typeof id === "string") ids.push(id);
    }
    for (const child of node.toArray()) walk(child);
  };
  for (const child of doc.getXmlFragment("default").toArray()) walk(child);
  doc.destroy();
  return ids;
}

/** A private note with these files, by name. */
async function writePrivateNote(deps: PrivMoveDeps, files: [fileName: string, bytes: Uint8Array][]): Promise<string> {
  const attachments = [];
  for (const [fileName, bytes] of files) {
    attachments.push(await privAddAttachment(deps.priv, profileId, { fileName, mime: "application/octet-stream", bytes }));
  }
  const yjsState = Buffer.from(docState("Dnevnik")).toString("base64");
  return (await privWrite(deps.priv, profileId, null, { title: "Dnevnik", yjsState, plaintext: "Dnevnik", attachments })).id;
}

/** How many rows of the search index's own data hold `word`, a deleted note's words included. */
function indexRowsNaming(word: string, index: "search_fts" | "knowledge_fts" = "search_fts"): number {
  const sql = `SELECT count(*) AS n FROM ${index}_data WHERE instr(block, CAST(? AS BLOB)) > 0`;
  return (db.raw.prepare(sql).get(word) as { n: number }).n;
}

/** A public note carrying `text` (which is also its title). */
function createPublicNote(deps: PrivMoveDeps, text: string): string {
  const notes = deps.notes(profileId);
  const note = notes.create(new Date().toISOString());
  notes.appendUpdate(note.id, docState(text), text, new Date().toISOString());
  return note.id;
}

function countRows(table: string, column: string, id: string): number {
  const { n } = db.raw
    .prepare(`SELECT count(*) AS n FROM ${table} WHERE ${column} = ?`)
    .get(id) as { n: number };
  return n;
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "nexus-priv-move-"));
  db = openDatabase({ path: join(dir, "test.db") });
  profileId = createProfile("A");
  privBlobFiles = new Map();
  publicBlobs = new Map();
  releasedHashes = [];
});

afterEach(async () => {
  resetPrivStateForTests();
  db.close();
  await rm(dir, { recursive: true, force: true });
});

describe("moveNoteToPrivate", () => {
  it("seals the merged document as a new private note and hard-deletes the public one, FTS scrubbed", async () => {
    const deps = makeDeps();
    await setUpPriv(deps);
    const noteId = createPublicNote(deps, "Poverljiv plan");

    const result = await moveNoteToPrivate(deps, profileId, noteId);
    if (!result.ok) throw new Error(`refused: ${result.reason}`);

    const envelope = await privRead(deps.priv, profileId, result.id);
    expect(envelope.title).toBe("Poverljiv plan");
    expect(envelope.plaintext).toContain("Poverljiv plan");
    expect(envelope.attachments).toEqual([]);

    expect(countRows("notes", "id", noteId)).toBe(0);
    expect(countRows("note_updates", "note_id", noteId)).toBe(0);
    expect(countRows("search_entries", "entity_id", noteId)).toBe(0);
    expect((await privList(deps.priv, profileId)).map((entry) => entry.id)).toEqual([result.id]);
  });

  it("moves attachment bytes into the private store, remaps the document's ids, and GCs the public blobs", async () => {
    const deps = makeDeps();
    await setUpPriv(deps);
    const notes = deps.notes(profileId);
    const note = notes.create(new Date().toISOString());
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    const { sha256 } = await deps.saveBlob(bytes);
    const row = deps
      .noteAttachments(profileId)
      .add(note.id, { fileName: "slika.png", mime: "image/png", sizeBytes: bytes.byteLength, sha256 }, new Date().toISOString());
    notes.appendUpdate(note.id, docState("Sa prilogom", [row.id]), "Sa prilogom", new Date().toISOString());

    const result = await moveNoteToPrivate(deps, profileId, note.id);
    if (!result.ok) throw new Error(`refused: ${result.reason}`);

    const envelope = await privRead(deps.priv, profileId, result.id);
    expect(envelope.attachments).toHaveLength(1);
    const ref = envelope.attachments[0]!;
    expect(ref).toMatchObject({ fileName: "slika.png", mime: "image/png", sizeBytes: bytes.byteLength });
    // The document's attachmentImage node now names the PRIVATE reference.
    expect(attachmentIdsIn(envelope.yjsState)).toEqual([ref.id]);
    // The sealed private file exists; the public blob was refcount-released.
    expect(privBlobFiles.has(ref.id)).toBe(true);
    expect(releasedHashes).toEqual([sha256]);
    expect(countRows("note_attachments", "note_id", note.id)).toBe(0);
  });

  it("goes on past a file the disk will not let go of, and still answers that the note has moved", async () => {
    const deps = makeDeps();
    await setUpPriv(deps);
    const noteId = createPublicNote(deps, "Sa prilozima");
    const hashes: string[] = [];
    for (const fileName of ["prvi.bin", "drugi.bin"]) {
      const bytes = new TextEncoder().encode(fileName);
      const { sha256 } = await deps.saveBlob(bytes);
      const file = { fileName, mime: "application/octet-stream", sizeBytes: bytes.byteLength, sha256 };
      deps.noteAttachments(profileId).add(noteId, file, new Date().toISOString());
      hashes.push(sha256);
    }
    const releaseBlob: PrivMoveDeps["releaseBlob"] = (pid, sha256) => {
      if (sha256 === hashes[0]) return Promise.reject(new Error("EPERM: operation not permitted, unlink"));
      return deps.releaseBlob(pid, sha256);
    };
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await moveNoteToPrivate({ ...deps, releaseBlob }, profileId, noteId);

    expect(result).toMatchObject({ ok: true });
    expect([...publicBlobs.keys()]).toEqual([hashes[0]]);
    expect(await privList(deps.priv, profileId)).toHaveLength(1);
    expect(logged).toHaveBeenCalledOnce();
    logged.mockRestore();
  });

  it("leaves no word of the note in the search index's own data, nor of a note that went before", async () => {
    const deps = makeDeps();
    await setUpPriv(deps);
    createPublicNote(deps, "javna");
    const earlier = createPublicNote(deps, "ranija");
    const noteId = createPublicNote(deps, "zebrica");
    // What a move left behind before this was put right: the row gone, its words not.
    deps.notes(profileId).hardDelete(earlier);
    expect([indexRowsNaming("ranija"), indexRowsNaming("zebrica")]).not.toContain(0);

    expect(await moveNoteToPrivate(deps, profileId, noteId)).toMatchObject({ ok: true });

    expect([indexRowsNaming("ranija"), indexRowsNaming("zebrica")]).toEqual([0, 0]);
    expect(indexRowsNaming("javna")).toBeGreaterThan(0);
  });

  it("leaves the assistant nothing of the note or of its files", async () => {
    const deps = makeDeps();
    await setUpPriv(deps);
    const stays = createPublicNote(deps, "javna");
    const noteId = createPublicNote(deps, "zebrica");
    compactNow(deps.notes(profileId), stays);
    compactNow(deps.notes(profileId), noteId);
    const now = new Date().toISOString();
    const { sha256 } = await deps.saveBlob(new Uint8Array([1]));
    const row = deps.noteAttachments(profileId).add(noteId, { fileName: "a.txt", mime: "text/plain", sizeBytes: 1, sha256 }, now);
    deps.noteAttachments(profileId).setExtractedText(row.id, "tekst sa žirafom");
    const assistant = createKnowledgeService({
      db: db.raw,
      profileId,
      userData: dir,
      packPublicKeyPem: null,
      manualPages: [],
      autoIndex: false,
      embedder: () => Promise.resolve(null),
      embedderId: () => Promise.resolve(null),
    });
    await assistant.sync(new AbortController().signal);
    const found = async (text: string): Promise<string[]> =>
      (await assistant.search({ text, limit: 5, locale: "sr" }, new AbortController().signal)).map((hit) => hit.text);
    expect([await found("zebrica"), await found("žirafom")]).toEqual([["zebrica"], ["tekst sa žirafom"]]);

    expect(await moveNoteToPrivate(deps, profileId, noteId)).toMatchObject({ ok: true });

    expect([await found("zebrica"), await found("žirafom")]).toEqual([[], []]);
    expect(await found("javna")).toEqual(["javna"]);
    expect([indexRowsNaming("zebrica", "knowledge_fts"), indexRowsNaming("zirafom", "knowledge_fts")]).toEqual([0, 0]);
  });

  it("answers that the note has moved even when the search index cannot be rebuilt", async () => {
    const deps = makeDeps();
    await setUpPriv(deps);
    const noteId = createPublicNote(deps, "zebrica");
    const rebuildSearchIndex = (): void => {
      throw new Error("SQLITE_FULL: database or disk is full");
    };
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await moveNoteToPrivate({ ...deps, rebuildSearchIndex }, profileId, noteId);

    expect(result).toMatchObject({ ok: true });
    expect(await privList(deps.priv, profileId)).toHaveLength(1);
    expect(indexRowsNaming("zebrica")).toBe(0);
    expect(logged).toHaveBeenCalledOnce();
    logged.mockRestore();
  });

  it("DETACHES note-sourced cards (both source fields) rather than deleting them — the AK rule", async () => {
    const deps = makeDeps();
    await setUpPriv(deps);
    const now = new Date().toISOString();
    const subjectId = uuidv7();
    const deckId = uuidv7();
    db.raw
      .prepare("INSERT INTO subjects (id, profile_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
      .run(subjectId, profileId, "Matematika", now, now);
    db.raw
      .prepare("INSERT INTO decks (id, profile_id, subject_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(deckId, profileId, subjectId, "Analiza", now, now);

    const noteId = createPublicNote(deps, "Pitanje :: Odgovor");
    deps.notes(profileId).setCardDeck(noteId, deckId, now);
    deps
      .cards(profileId)
      .syncFromNote(noteId, deckId, [{ key: "k1", front: "Pitanje", back: "Odgovor", kind: "basic", clozeText: null, clozeOrdinal: null }], now);

    const result = await moveNoteToPrivate(deps, profileId, noteId);
    expect(result.ok).toBe(true);

    const card = db.raw
      .prepare("SELECT front, source_note_id, source_block_key, deleted_at FROM cards WHERE profile_id = ?")
      .get(profileId) as { front: string; source_note_id: string | null; source_block_key: string | null; deleted_at: string | null };
    expect(card.front).toBe("Pitanje");
    expect(card.deleted_at).toBeNull();
    expect(card.source_note_id).toBeNull();
    expect(card.source_block_key).toBeNull();
  });

  it("refuses a note with more attachments than an envelope may carry, touching nothing", async () => {
    const deps = makeDeps();
    await setUpPriv(deps);
    const notes = deps.notes(profileId);
    const note = notes.create(new Date().toISOString());
    notes.appendUpdate(note.id, docState("Puno priloga"), "Puno priloga", new Date().toISOString());
    const attachments = deps.noteAttachments(profileId);
    for (let index = 0; index < 51; index++) {
      attachments.add(
        note.id,
        {
          fileName: `f${index}.bin`,
          mime: "application/octet-stream",
          sizeBytes: 1,
          sha256: createHash("sha256").update(String(index)).digest("hex"),
        },
        new Date().toISOString(),
      );
    }

    const result = await moveNoteToPrivate(deps, profileId, note.id);
    expect(result).toEqual({ ok: false, reason: "too-many-attachments" });
    expect(countRows("notes", "id", note.id)).toBe(1);
    expect(await privList(deps.priv, profileId)).toEqual([]);
    expect(privBlobFiles.size).toBe(0);
  });

  it("refuses while the section is locked, touching nothing", async () => {
    const deps = makeDeps();
    await setUpPriv(deps);
    privLock();
    const noteId = createPublicNote(deps, "Ostaje javna");
    await expect(moveNoteToPrivate(deps, profileId, noteId)).rejects.toThrow("locked");
    expect(countRows("notes", "id", noteId)).toBe(1);
  });
});

describe("movePrivateNoteOut", () => {
  it("recreates the note through the normal path — searchable, snapshot compacted — and destroys the sealed rows", async () => {
    const deps = makeDeps();
    await setUpPriv(deps);
    const noteId = createPublicNote(deps, "Tamo i nazad");
    const movedIn = await moveNoteToPrivate(deps, profileId, noteId);
    if (!movedIn.ok) throw new Error("move-in failed");

    const result = await movePrivateNoteOut(deps, profileId, movedIn.id);
    if (!result.ok) throw new Error(`refused: ${result.reason}`);

    expect(result.note.title).toBe("Tamo i nazad");
    const listed = deps.notes(profileId).list();
    expect(listed.map((entry) => entry.id)).toEqual([result.note.id]);
    // The normal creation path compacts, so the body is indexed immediately.
    expect(deps.notes(profileId).storedPlaintext(result.note.id)).toContain("Tamo i nazad");
    expect(countRows("search_entries", "entity_id", result.note.id)).toBe(1);
    // Nothing sealed survives.
    expect(await privList(deps.priv, profileId)).toEqual([]);
    expect(privBlobFiles.size).toBe(0);
  });

  it("recreates attachments as public rows with remapped document ids and re-hosted bytes", async () => {
    const deps = makeDeps();
    await setUpPriv(deps);
    const notes = deps.notes(profileId);
    const note = notes.create(new Date().toISOString());
    const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 9, 9]);
    const { sha256 } = await deps.saveBlob(bytes);
    const row = deps
      .noteAttachments(profileId)
      .add(note.id, { fileName: "ugovor.pdf", mime: "application/pdf", sizeBytes: bytes.byteLength, sha256 }, new Date().toISOString());
    notes.appendUpdate(note.id, docState("Ugovor", [row.id]), "Ugovor", new Date().toISOString());
    const movedIn = await moveNoteToPrivate(deps, profileId, note.id);
    if (!movedIn.ok) throw new Error("move-in failed");

    const result = await movePrivateNoteOut(deps, profileId, movedIn.id);
    if (!result.ok) throw new Error(`refused: ${result.reason}`);

    const rows = deps.noteAttachments(profileId).list(result.note.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ fileName: "ugovor.pdf", sizeBytes: bytes.byteLength, sha256 });
    expect(publicBlobs.get(sha256)).toEqual(bytes);
    // The recreated document names the fresh PUBLIC row, not the dead private ref.
    const load = deps.notes(profileId).load(result.note.id);
    const merged = Y.mergeUpdates([load.snapshot ?? new Uint8Array(), ...load.updates].filter((u) => u.byteLength > 0));
    expect(attachmentIdsIn(Buffer.from(merged).toString("base64"))).toEqual([rows[0]!.id]);
    expect(privBlobFiles.size).toBe(0);
  });

  it("refuses a document past the public per-update cap, leaving the private note standing", async () => {
    const deps = makeDeps();
    await setUpPriv(deps);
    const big = docState("x".repeat(400_000));
    const envelope = {
      title: "Prevelika",
      yjsState: Buffer.from(big).toString("base64"),
      plaintext: "x",
      attachments: [],
    };
    const { id } = await privWrite(deps.priv, profileId, null, envelope);

    const result = await movePrivateNoteOut(deps, profileId, id);
    expect(result).toEqual({ ok: false, reason: "too-large" });
    expect((await privList(deps.priv, profileId)).map((entry) => entry.id)).toEqual([id]);
    expect(deps.notes(profileId).list()).toEqual([]);
  });

  it("refuses a file larger than a note may carry, before any public write", async () => {
    const deps = makeDeps();
    await setUpPriv(deps);
    const id = await writePrivateNote(deps, [
      ["mali.bin", new Uint8Array([1, 2, 3])],
      ["snimak.bin", new Uint8Array(MAX_NOTE_ATTACHMENT_BYTES + 1)],
    ]);

    expect(await movePrivateNoteOut(deps, profileId, id)).toEqual({ ok: false, reason: "file-too-large" });

    expect((await privList(deps.priv, profileId)).map((entry) => entry.id)).toEqual([id]);
    expect(deps.notes(profileId).list()).toEqual([]);
    expect(publicBlobs.size).toBe(0);
  });

  it("moves a file exactly as large as a note may carry", async () => {
    const deps = makeDeps();
    await setUpPriv(deps);
    const id = await writePrivateNote(deps, [["snimak.bin", new Uint8Array(MAX_NOTE_ATTACHMENT_BYTES)]]);

    expect(await movePrivateNoteOut(deps, profileId, id)).toMatchObject({ ok: true });

    expect([...publicBlobs.values()].map((bytes) => bytes.byteLength)).toEqual([MAX_NOTE_ATTACHMENT_BYTES]);
  });

  it("leaves nothing public when it fails half way", async () => {
    const deps = makeDeps();
    await setUpPriv(deps);
    const id = await writePrivateNote(deps, [
      ["prvi.bin", new Uint8Array([1, 2, 3])],
      ["drugi.bin", new Uint8Array([4, 5, 6])],
    ]);
    const saveBlob: PrivMoveDeps["saveBlob"] = (bytes) =>
      bytes[0] === 4 ? Promise.reject(new Error("ENOSPC: no space left on device")) : deps.saveBlob(bytes);

    await expect(movePrivateNoteOut({ ...deps, saveBlob }, profileId, id)).rejects.toThrow("ENOSPC");

    expect((await privList(deps.priv, profileId)).map((entry) => entry.id)).toEqual([id]);
    expect(deps.notes(profileId).list()).toEqual([]);
    expect(publicBlobs.size).toBe(0);
  });

  it("leaves nothing public when the app is locked while the files are being saved", async () => {
    const deps = makeDeps();
    await setUpPriv(deps);
    const id = await writePrivateNote(deps, [
      ["prvi.bin", new Uint8Array([1, 2, 3])],
      ["drugi.bin", new Uint8Array([4, 5, 6])],
    ]);
    const saveBlob: PrivMoveDeps["saveBlob"] = (bytes) => {
      if (bytes[0] === 4) db.close();
      return deps.saveBlob(bytes);
    };
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(movePrivateNoteOut({ ...deps, saveBlob }, profileId, id)).rejects.toThrow();
    logged.mockRestore();
    db = openDatabase({ path: join(dir, "test.db") });

    expect((await privList(deps.priv, profileId)).map((entry) => entry.id)).toEqual([id]);
    expect(deps.notes(profileId).list()).toEqual([]);
  });

  it("keeps a file that was on the disk before a move that fails", async () => {
    const deps = makeDeps();
    await setUpPriv(deps);
    const id = await writePrivateNote(deps, [
      ["prvi.bin", new Uint8Array([1, 2, 3])],
      ["drugi.bin", new Uint8Array([4, 5, 6])],
    ]);
    // Named by no row, as the files of a restored-over note are while an undo can bring it back.
    const { sha256 } = await deps.saveBlob(new Uint8Array([1, 2, 3]));
    vi.spyOn(PrivateNoteStore.prototype, "delete").mockImplementationOnce(() => {
      throw new Error("SQLITE_IOERR: disk I/O error");
    });

    await expect(movePrivateNoteOut(deps, profileId, id)).rejects.toThrow("SQLITE_IOERR");

    expect([...publicBlobs.keys()]).toEqual([sha256]);
  });

  it("leaves nothing public, in the search index neither, when the private note cannot be deleted", async () => {
    const deps = makeDeps();
    await setUpPriv(deps);
    const id = await writePrivateNote(deps, [["prvi.bin", new Uint8Array([1, 2, 3])]]);
    vi.spyOn(PrivateNoteStore.prototype, "delete").mockImplementationOnce(() => {
      throw new Error("SQLITE_IOERR: disk I/O error");
    });

    await expect(movePrivateNoteOut(deps, profileId, id)).rejects.toThrow("SQLITE_IOERR");

    expect((await privList(deps.priv, profileId)).map((entry) => entry.id)).toEqual([id]);
    expect(deps.notes(profileId).list()).toEqual([]);
    expect(publicBlobs.size).toBe(0);
    expect(indexRowsNaming("dnevnik")).toBe(0);
  });

  it("refuses a document that its new file ids take past the cap, and leaves nothing public", async () => {
    const deps = makeDeps();
    await setUpPriv(deps);
    const ref = await privAddAttachment(deps.priv, profileId, {
      fileName: "prvi.bin",
      mime: "application/octet-stream",
      bytes: new Uint8Array([1, 2, 3]),
    });
    const yjsState = Buffer.from(docState("Dnevnik", [ref.id])).toString("base64");
    const { id } = await privWrite(deps.priv, profileId, null, { title: "Dnevnik", yjsState, plaintext: "Dnevnik", attachments: [ref] });
    const noteAttachments: PrivMoveDeps["noteAttachments"] = (pid) => {
      const store = deps.noteAttachments(pid);
      const add = store.add.bind(store);
      vi.spyOn(store, "add").mockImplementation((...args) => ({ ...add(...args), id: "x".repeat(MAX_NOTE_UPDATE_BYTES) }));
      vi.spyOn(store, "setExtractedText").mockImplementation(() => {});
      return store;
    };

    const result = await movePrivateNoteOut({ ...deps, noteAttachments }, profileId, id);

    expect(result).toEqual({ ok: false, reason: "too-large" });
    expect((await privList(deps.priv, profileId)).map((entry) => entry.id)).toEqual([id]);
    expect(deps.notes(profileId).list()).toEqual([]);
    expect(publicBlobs.size).toBe(0);
  });

  it("leaves the public note alone when something fails after the private one is gone", async () => {
    const deps = makeDeps();
    await setUpPriv(deps);
    const id = await writePrivateNote(deps, [["prvi.bin", new Uint8Array([1, 2, 3])]]);
    const settleUndoAfterCrossing = (): void => {
      throw new Error("late failure");
    };

    await expect(movePrivateNoteOut({ ...deps, settleUndoAfterCrossing }, profileId, id)).rejects.toThrow("late failure");

    expect(await privList(deps.priv, profileId)).toEqual([]);
    expect(deps.notes(profileId).list().map((note) => note.title)).toEqual(["Dnevnik"]);
    expect(publicBlobs.size).toBe(1);
  });

  it("refuses while the section is locked", async () => {
    const deps = makeDeps();
    await setUpPriv(deps);
    privLock();
    await expect(movePrivateNoteOut(deps, profileId, "any")).rejects.toThrow("locked");
  });
});
