import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import BetterSqlite3 from "better-sqlite3-multiple-ciphers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ZipFile } from "yazl";
import * as Y from "yjs";
import {
  buildExportArchive,
  sniffMime,
  type ExportArchive,
  type ExportArchiveInput,
  type ExportPrivateNotes,
} from "@nexus/core";
import { generateRecoveryCode, type KdfParams } from "@nexus/core/auth";
import * as nexusDb from "@nexus/db";
import {
  CardStore,
  FinAccountStore,
  ForeignImportStore,
  NoteAttachmentStore,
  NoteStore,
  PrivateNoteStore,
  PrivateSettingsStore,
  ProfileStore,
  RestoreStore,
  SearchStore,
  SqliteFlagStore,
  TaskListStore,
  mergeSearchIndex,
  openDatabase,
  rebuildSearchIndex,
  type NexusDatabase,
} from "@nexus/db";
import {
  privAddAttachment,
  privCollectForExport,
  privList,
  privLock,
  privOpenAttachment,
  privRead,
  privResealForRestore,
  privSetup,
  privSweepOrphanBlobs,
  privUnlockedFor,
  privWrite,
  resetPrivStateForTests,
  type PrivDeps,
} from "./priv.js";
import { createKnowledgeService } from "./assistant/knowledge/index.js";
import { KnowledgeStore, mergeKnowledgeIndex } from "./assistant/knowledge/store.js";
import { compactNow } from "./notes.js";
import { moveNoteToPrivate, movePrivateNoteOut, type PrivMoveDeps } from "./privMove.js";
import { clearWordsOfGoneNotes } from "./privMoveLeftovers.js";
import { gatherProfileData, gatherProfileSettings } from "./profileData.js";
import {
  applyApkgImport,
  applyBookmarksImport,
  applyCsvImport,
  applyFinCsvImport,
  applyIcsImport,
  applyImport,
  applyLlmImport,
  applyRestore,
  clearRestoreState,
  settleUndoAfterCrossing,
  mapCsvImport,
  mapFinCsvImport,
  pickApkgFile,
  pickBookmarksFile,
  pickCsvFile,
  pickFinCsvFile,
  pickIcsFile,
  pickImportFile,
  pickRestoreFile,
  previewApkgImport,
  previewBookmarksImport,
  previewCsvImport,
  previewFinCsvImport,
  previewIcsImport,
  previewImport,
  previewLlmImport,
  previewRestore,
  privateUndoPending,
  restoreStatus,
  undoRestore,
  type ImportDeps,
} from "./restore.js";

/**
 * A move between the public notes and the private section, after a restore or an
 * import and before its undo. An undo that puts back the public tables and leaves
 * the private ones as they are would bring a note that crossed in between back
 * beside its other copy, or take away its only one.
 *
 * Everything under test is the real thing over one real database: the moves, the
 * sealed section, every import, the restore and the undo. Only the two file
 * stores are maps.
 */

/** Argon2id small enough for a test run. */
const FAST_KDF_PARAMS: KdfParams = { algorithm: "argon2id", memoryKiB: 8, iterations: 1, parallelism: 1 };

const PICTURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
const OTHER_PICTURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 4, 5, 6]);

let dir: string;
let db: NexusDatabase;
let profileId: string;
/** The public content-addressed store: sha256 to bytes. */
let publicBlobs: Map<string, Uint8Array>;
/** The private section's sealed files: id to container. */
let sealedFiles: Map<string, Uint8Array>;
/** What every file dialog answers. */
let pickedFile: string;
/** Runs once, when the next import or restore copies a file out of its archive. */
let whileCopyingFiles: (() => Promise<void>) | null;

const sha256Of = (bytes: Uint8Array | string): string => createHash("sha256").update(bytes).digest("hex");

const publicRefCount = (sha256: string): number => new NoteAttachmentStore(db.raw, profileId).refCount(sha256);

async function saveBlob(bytes: Uint8Array): Promise<{ sha256: string; created: boolean }> {
  const sha256 = sha256Of(bytes);
  const created = !publicBlobs.has(sha256);
  publicBlobs.set(sha256, bytes);
  return { sha256, created };
}

async function deleteBlobIfOrphaned(sha256: string, refCount: number): Promise<void> {
  if (refCount === 0) publicBlobs.delete(sha256);
}

const privDeps: PrivDeps = {
  privateNotes: (pid) => new PrivateNoteStore(db.raw, pid),
  privateSettings: (pid) => new PrivateSettingsStore(db.raw, pid),
  listProfileIds: () => [profileId],
  deviceSecret: () => new Uint8Array(32).fill(7),
  earlierDeviceSecrets: () => [],
  kdfParams: () => FAST_KDF_PARAMS,
  verifyAccountPasscode: async () => ({ ok: true }),
  accountHasPasscode: () => true,
  isAccountRecoveryCode: async () => false,
  regenerateRecoveryKit: async () => generateRecoveryCode(),
  runInTransaction: (write) => db.raw.transaction(write)(),
  privBlobs: {
    write: async (id, sealed) => void sealedFiles.set(id, sealed),
    read: async (id) => {
      const sealed = sealedFiles.get(id);
      if (sealed === undefined) throw new Error(`No private blob "${id}".`);
      return sealed;
    },
    remove: async (id) => void sealedFiles.delete(id),
    list: async () => [...sealedFiles.keys()],
  },
  privateUndoPending,
  flushEditors: () => Promise.resolve(),
  stillThisSession: () => true,
  now: () => new Date(),
};

const moveDeps: PrivMoveDeps = {
  priv: privDeps,
  notes: (pid) => new NoteStore(db.raw, pid),
  noteAttachments: (pid) => new NoteAttachmentStore(db.raw, pid),
  cards: (pid) => new CardStore(db.raw, pid),
  readBlob: async (sha256) => publicBlobs.get(sha256) ?? null,
  saveBlob,
  releaseBlob: (_pid, sha256) => deleteBlobIfOrphaned(sha256, publicRefCount(sha256)),
  sniffMime,
  runInTransaction: (write) => db.raw.transaction(write)(),
  rebuildSearchIndex: () => rebuildSearchIndex(db.raw),
  mergeSearchIndex: () => mergeSearchIndex(db.raw),
  knowledge: (pid) => new KnowledgeStore(db.raw, pid),
  mergeKnowledgeIndex: () => mergeKnowledgeIndex(db.raw),
  settleUndoAfterCrossing,
  now: () => new Date(),
};

/** `ProfileDataDeps`' getters are named after their store: `taskStore` is `TaskStore` over the profile. */
const STORE_GETTERS = [
  "taskStore", "taskListStore", "taskTagStore", "taskAttachmentStore", "taskTemplateStore", "taskDependencyStore",
  "eventStore", "eventTemplateStore", "calendarSettingsStore", "peopleStore", "documentStore", "subjectStore",
  "subjectAttachmentStore", "subjectNoteLinkStore", "examStore", "deckStore", "cardStore", "topicStore", "planStore",
  "studySettingsStore", "focusStore", "notificationStore", "noteStore", "noteOrgStore", "noteTemplateStore",
  "noteAttachmentStore", "dashboardSettingsStore", "dashboardWidgetStore", "dashboardSetStore", "finAccountStore",
  "finCategoryStore", "finRecurringStore", "finTransactionStore", "habitStore", "fitFoodStore", "fitMealStore",
  "fitTargetStore", "fitExerciseStore", "fitRoutineStore", "fitWorkoutStore", "fitMeasurementStore",
  "fitBodyProfileStore", "canvasStore", "electronicsStore",
] as const;

/** Every dependency of the restore, the imports and the undo. `privUnlocked` is the real gate, as in the app. */
const importDeps = {
  ...Object.fromEntries(
    STORE_GETTERS.map((name) => {
      const className = name.charAt(0).toUpperCase() + name.slice(1);
      const Store = (nexusDb as unknown as Record<string, new (raw: unknown, pid: string) => unknown>)[className];
      if (Store === undefined) throw new Error(`Test setup: @nexus/db has no ${className}.`);
      return [name, (pid: string) => new Store(db.raw, pid)];
    }),
  ),
  flagStore: (pid: string) => new SqliteFlagStore(db.raw, pid),
  moduleExports: () => [],
  restoreStore: (pid: string) => new RestoreStore(db.raw, pid),
  foreignImportStore: (pid: string) => new ForeignImportStore(db.raw, pid),
  assertImportable: () => {},
  restoreModuleData: () => {},
  clearWordsOfGoneNotes: () => clearWordsOfGoneNotes(db.raw),
  moduleBlobs: () => [],
  getProfile: (pid: string) => {
    const row = new ProfileStore(db.raw).get(pid)!;
    return { id: row.id, name: row.name, kind: row.kind, picture: null };
  },
  pickArchiveFile: async () => pickedFile,
  pickApkgFile: async () => pickedFile,
  pickCsvFile: async () => pickedFile,
  pickFinCsvFile: async () => pickedFile,
  pickIcsFile: async () => pickedFile,
  pickBookmarksFile: async () => pickedFile,
  reloadRenderer: () => {},
  cancelFocusSession: () => {},
  saveBlob: async (bytes: Uint8Array) => {
    const meanwhile = whileCopyingFiles;
    whileCopyingFiles = null;
    await meanwhile?.();
    return saveBlob(bytes);
  },
  blobRefCount: (_pid: string, sha256: string) => publicRefCount(sha256),
  deleteBlobIfOrphaned,
  privateNoteStore: (pid: string) => new PrivateNoteStore(db.raw, pid),
  privUnlocked: (pid: string) => privUnlockedFor(pid),
  resealPrivateNotes: (pid: string, data: ExportPrivateNotes, read: (id: string) => Promise<Uint8Array | null>) =>
    privResealForRestore(privDeps, pid, data, read),
  removePrivateBlob: async (id: string) => void sealedFiles.delete(id),
  sweepPrivateBlobs: async (pid: string) => void (await privSweepOrphanBlobs(privDeps, pid)),
} as unknown as ImportDeps;

// --- Notes, in either place ----------------------------------------------------

function docState(text: string, attachmentId?: string): Uint8Array {
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment("default");
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.insert(0, [new Y.XmlText(text)]);
  fragment.insert(0, [paragraph]);
  if (attachmentId !== undefined) {
    const image = new Y.XmlElement("attachmentImage");
    image.setAttribute("attachmentId", attachmentId);
    fragment.insert(1, [image]);
  }
  const state = Y.encodeStateAsUpdate(doc);
  doc.destroy();
  return state;
}

/** An ordinary note with a picture attached. */
async function writePublicNote(title: string, picture = PICTURE): Promise<string> {
  const notes = new NoteStore(db.raw, profileId);
  const now = new Date().toISOString();
  const note = notes.create(now);
  const { sha256 } = await saveBlob(picture);
  const file = { fileName: "slika.png", mime: "image/png", sizeBytes: picture.byteLength, sha256 };
  const row = new NoteAttachmentStore(db.raw, profileId).add(note.id, file, now);
  notes.appendUpdate(note.id, docState(title, row.id), title, now);
  return note.id;
}

/** A private note with a picture attached. */
async function writePrivateNote(title: string, picture = PICTURE): Promise<string> {
  const ref = await privAddAttachment(privDeps, profileId, { fileName: "slika.png", mime: "image/png", bytes: picture });
  const { id } = await privWrite(privDeps, profileId, null, {
    title,
    yjsState: Buffer.from(docState(title, ref.id)).toString("base64"),
    plaintext: title,
    attachments: [ref],
  });
  return id;
}

/** Every note of the profile in both places, each with the attached files that can still be opened. */
async function everyNote(): Promise<{ inNotes: string[]; inPrivate: string[] }> {
  const attachments = new NoteAttachmentStore(db.raw, profileId);
  const inNotes = new NoteStore(db.raw, profileId).list().map((note) => {
    const files = attachments.list(note.id).map((row) => (publicBlobs.has(row.sha256) ? row.fileName : "file gone"));
    return [note.title, ...files].join(" + ");
  });
  const inPrivate: string[] = [];
  for (const entry of await privList(privDeps, profileId)) {
    const files: string[] = [];
    for (const ref of (await privRead(privDeps, profileId, entry.id)).attachments) {
      const bytes = await privOpenAttachment(privDeps, profileId, ref.id).catch(() => null);
      files.push(bytes === null ? "file gone" : ref.fileName);
    }
    inPrivate.push([entry.title, ...files].join(" + "));
  }
  return { inNotes: inNotes.sort(), inPrivate: inPrivate.sort() };
}

// --- The operations an undo is offered for --------------------------------------

async function pickable(fileName: string, content: string | Uint8Array): Promise<void> {
  pickedFile = join(dir, fileName);
  await writeFile(pickedFile, content);
}

function ready<T extends { status: string }>(answer: T): Extract<T, { status: "ready" }> {
  if (answer.status !== "ready") throw new Error(`Test setup: the preview answered "${answer.status}".`);
  return answer as Extract<T, { status: "ready" }>;
}

function zipOf(entries: Iterable<readonly [path: string, content: Uint8Array]>): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const zip = new ZipFile();
    for (const [path, content] of entries) zip.addBuffer(Buffer.from(content), path);
    const chunks: Buffer[] = [];
    zip.outputStream.on("data", (chunk: Buffer) => chunks.push(chunk));
    zip.outputStream.on("end", () => resolve(Buffer.concat(chunks)));
    zip.outputStream.on("error", reject);
    zip.end();
  });
}

async function archivedBytes(entry: ExportArchive["binaries"][number]): Promise<Uint8Array> {
  if (entry.kind === "bytes") return entry.bytes;
  if (entry.kind === "attachment") return publicBlobs.get(entry.sha256)!;
  return await privOpenAttachment(privDeps, profileId, entry.id);
}

/** What an archive of this profile carries beyond the notes, tasks and the rest: everything by default, and no private section. */
type ArchiveOptions = Pick<ExportArchiveInput, "modules" | "privateNotes">;

/** Writes an archive of the profile as it is now, its files included, and puts it in every file dialog. */
async function archiveOfThisProfile(options: ArchiveOptions = {}): Promise<void> {
  const archive = buildExportArchive({
    profile: { id: profileId, name: "A", kind: "personal", picture: null },
    appVersion: "0.1.0-test",
    createdAt: "2026-02-01T00:00:00.000Z",
    settings: await gatherProfileSettings(importDeps, profileId),
    data: gatherProfileData(importDeps, profileId),
    hash: sha256Of,
    ...options,
  });
  const entries: (readonly [path: string, content: Uint8Array])[] = [...archive.files].map(([path, text]) => [
    path,
    new TextEncoder().encode(text),
  ]);
  for (const entry of archive.binaries) {
    entries.push([entry.path, await archivedBytes(entry)]);
  }
  await pickable("arhiva.nexus.zip", await zipOf(entries));
}

async function restoreArchive(): Promise<void> {
  await pickRestoreFile(importDeps);
  const { preview } = ready(await previewRestore(importDeps, profileId, null));
  await applyRestore(importDeps, profileId, preview.token);
}

function ankiCollection(): Buffer {
  const collection = new BetterSqlite3(":memory:");
  collection.exec(`
    CREATE TABLE col (id, crt, mod, scm, ver, dty, usn, ls, conf, models, decks, dconf, tags);
    CREATE TABLE notes (id, guid, mid, mod, usn, tags, flds, sfld, csum, flags, data);
    CREATE TABLE cards (id, nid, did, ord, mod, usn, type, queue, due, ivl, factor, reps, lapses, left, odue, odid, flags, data);
  `);
  collection
    .prepare("INSERT INTO col VALUES (1, 1700000000, 0, 0, 11, 0, 0, 0, '{}', ?, ?, '{}', '{}')")
    .run(
      JSON.stringify({ "10": { id: 10, name: "Basic", type: 0, tmpls: [{ ord: 0 }] } }),
      JSON.stringify({ "1": { id: 1, name: "Biologija" } }),
    );
  collection.exec(`
    INSERT INTO notes VALUES (100, 'g100', 10, 0, 0, '', 'Pitanje' || char(31) || 'Odgovor', '', 0, 0, '');
    INSERT INTO cards VALUES (1000, 100, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, '');
  `);
  const bytes = collection.serialize();
  collection.close();
  return bytes;
}

/** Every operation whose undo leaves the private section as it is, driven through its own pick, preview and apply. */
const LEAVES_PRIVATE_ALONE: Record<string, () => Promise<unknown>> = {
  ics: async () => {
    await pickable(
      "kalendar.ics",
      [
        "BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VEVENT", "UID:a", "DTSTAMP:20260731T000000Z", "SUMMARY:Sastanak",
        "DTSTART:20260812T100000", "DTEND:20260812T113000", "END:VEVENT", "END:VCALENDAR", "",
      ].join("\r\n"),
    );
    await pickIcsFile(importDeps);
    const { preview } = ready(await previewIcsImport(importDeps, profileId, false));
    await applyIcsImport(importDeps, profileId, preview.token);
  },
  bookmarks: async () => {
    await pickable(
      "obelezivaci.html",
      '<!DOCTYPE NETSCAPE-Bookmark-file-1>\n<DL><p>\n<DT><A HREF="https://example.org/a">Alfa</A>\n</DL><p>\n',
    );
    await pickBookmarksFile(importDeps);
    const { preview } = ready(await previewBookmarksImport(importDeps, profileId));
    await applyBookmarksImport(importDeps, profileId, preview.token);
  },
  llm: async () => {
    const answer = JSON.stringify({ "nexus-llm": "1", kind: "tasks", records: [{ title: "Kupiti svesku" }] });
    const { preview } = ready(previewLlmImport(importDeps, profileId, "tasks", answer, null));
    await applyLlmImport(importDeps, profileId, preview.token);
  },
  csv: async () => {
    await pickable("zadaci.csv", "naziv,rok\r\nKupiti sveske,2026-09-01\r\n");
    await pickCsvFile(importDeps);
    ready(await previewCsvImport(importDeps, null, null));
    const list = { existingListId: null, newListName: "Uvoz" };
    const { preview } = ready(mapCsvImport(importDeps, profileId, ["title", "dueDate"], list));
    await applyCsvImport(importDeps, profileId, preview.token);
  },
  "fin-csv": async () => {
    const account = new FinAccountStore(db.raw, profileId).create(
      { name: "Tekući", kind: "current", currency: "RSD", openingBalance: 0 },
      new Date().toISOString(),
    );
    await pickable("izvod.csv", "Datum;Opis;Iznos\r\n31.08.2026.;KAFA;-350,00\r\n");
    await pickFinCsvFile(importDeps);
    ready(await previewFinCsvImport(importDeps, null, null));
    const { preview } = ready(
      mapFinCsvImport(importDeps, profileId, ["date", "note", "amount"], account.id, "negative-is-expense"),
    );
    await applyFinCsvImport(importDeps, profileId, preview.token);
  },
  apkg: async () => {
    await pickable("spil.apkg", await zipOf([["collection.anki2", ankiCollection()]]));
    await pickApkgFile(importDeps);
    const subject = { existingSubjectId: null, newSubjectName: "Biologija" };
    const { preview } = ready(await previewApkgImport(importDeps, profileId, subject));
    await applyApkgImport(importDeps, profileId, preview.token);
  },
  import: async () => {
    // Its tasks alone: an import of the note itself would add a second one.
    await archiveOfThisProfile({ modules: new Set(["tasks"]) });
    await pickImportFile(importDeps);
    const { preview } = ready(await previewImport(importDeps, profileId, null));
    await applyImport(importDeps, profileId, preview.token);
  },
  restore: async () => {
    await archiveOfThisProfile();
    await restoreArchive();
  },
};

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "nexus-priv-move-undo-"));
  db = openDatabase({ path: join(dir, "test.db") });
  const now = new Date().toISOString();
  profileId = new ProfileStore(db.raw).create("personal", "A", now).id;
  new TaskListStore(db.raw, profileId).ensureInbox(now);
  publicBlobs = new Map();
  sealedFiles = new Map();
  whileCopyingFiles = null;
  const set = await privSetup(privDeps, profileId, {
    credential: "tajna-lozinka-1",
    usesAccountPasscode: false,
    regenerateKit: false,
  });
  expect(set.ok).toBe(true);
});

afterEach(async () => {
  clearRestoreState();
  resetPrivStateForTests();
  db.close();
  await rm(dir, { recursive: true, force: true });
});

/** What the banner's button does, for as long as the app still offers it. */
async function undoWhatIsOffered(): Promise<void> {
  if (restoreStatus(profileId).undo !== null) await undoRestore(importDeps, profileId);
}

/** Moves the public note of this title into Private. */
async function moveIn(title: string): Promise<void> {
  const note = new NoteStore(db.raw, profileId).list().find((candidate) => candidate.title === title);
  if (note === undefined) throw new Error(`Test setup: no note "${title}".`);
  expect(await moveNoteToPrivate(moveDeps, profileId, note.id)).toMatchObject({ ok: true });
}

/** Moves the private note of this title out into Notes. */
async function moveOut(title: string): Promise<void> {
  const entry = (await privList(privDeps, profileId)).find((candidate) => candidate.title === title);
  if (entry === undefined) throw new Error(`Test setup: no private note "${title}".`);
  expect(await movePrivateNoteOut(moveDeps, profileId, entry.id)).toMatchObject({ ok: true });
}

describe.each(Object.keys(LEAVES_PRIVATE_ALONE))("a note that crosses after a finished %s, then the undo", (kind) => {
  it("keeps a note moved out of Private, with its file", async () => {
    await writePrivateNote("Dnevnik");
    await LEAVES_PRIVATE_ALONE[kind]!();
    expect(restoreStatus(profileId).undo?.kind).toBe(kind);

    await moveOut("Dnevnik");
    await undoWhatIsOffered();

    const { inNotes, inPrivate } = await everyNote();
    expect(inNotes).toContain("Dnevnik + slika.png");
    expect(inPrivate).toEqual([]);
  });

  it("does not make a note moved into Private public again", async () => {
    await writePublicNote("Poverljivo");
    await LEAVES_PRIVATE_ALONE[kind]!();
    expect(restoreStatus(profileId).undo?.kind).toBe(kind);

    await moveIn("Poverljivo");
    await undoWhatIsOffered();

    const { inNotes, inPrivate } = await everyNote();
    expect(inNotes.filter((note) => note.startsWith("Poverljivo"))).toEqual([]);
    expect(inPrivate).toEqual(["Poverljivo + slika.png"]);
    expect(publicBlobs.size).toBe(0);
  });
});

describe.each([
  ["import", pickImportFile, previewImport, applyImport],
  ["restore", pickRestoreFile, previewRestore, applyRestore],
] as const)("a note that crosses while an unfinished %s copies its files, then the undo", (_kind, pick, preview, apply) => {
  /** Leaves an archive that holds one other note and its file in the file dialogs. */
  async function archiveOfAnotherNote(): Promise<void> {
    const id = await writePublicNote("Prilog", OTHER_PICTURE);
    await archiveOfThisProfile();
    new NoteStore(db.raw, profileId).hardDelete(id);
    publicBlobs.clear();
  }

  /** Applies that archive, with `move` in the middle of it. */
  async function applyWith(move: () => Promise<void>): Promise<void> {
    await pick(importDeps);
    const { token } = ready(await preview(importDeps, profileId, null)).preview;
    whileCopyingFiles = move;
    await apply(importDeps, profileId, token);
    expect(whileCopyingFiles).toBeNull();
  }

  it("keeps a note moved out of Private, with its file", async () => {
    await archiveOfAnotherNote();
    await writePrivateNote("Dnevnik");

    await applyWith(() => moveOut("Dnevnik"));
    await undoWhatIsOffered();

    expect(await everyNote()).toEqual({ inNotes: ["Dnevnik + slika.png"], inPrivate: [] });
  });

  it("does not make a note moved into Private public again", async () => {
    await archiveOfAnotherNote();
    await writePublicNote("Poverljivo");

    await applyWith(() => moveIn("Poverljivo"));
    await undoWhatIsOffered();

    expect(await everyNote()).toEqual({ inNotes: [], inPrivate: ["Poverljivo + slika.png"] });
  });
});

describe("an undo pressed while a move is still deleting files", () => {
  it("finds nothing on offer, and the note that came out stays", async () => {
    await writePrivateNote("Dnevnik");
    await LEAVES_PRIVATE_ALONE.llm!();
    const [entry] = await privList(privDeps, profileId);
    const privBlobs = {
      ...privDeps.privBlobs,
      remove: async (id: string) => {
        await undoWhatIsOffered();
        sealedFiles.delete(id);
      },
    };

    await movePrivateNoteOut({ ...moveDeps, priv: { ...privDeps, privBlobs } }, profileId, entry!.id);

    expect(sealedFiles.size).toBe(0);
    expect(await everyNote()).toEqual({ inNotes: ["Dnevnik + slika.png"], inPrivate: [] });
  });

  it("finds nothing on offer, and the note that went in stays out of Notes", async () => {
    const id = await writePublicNote("Poverljivo");
    await LEAVES_PRIVATE_ALONE.llm!();
    const releaseBlob: PrivMoveDeps["releaseBlob"] = async (pid, sha256) => {
      await undoWhatIsOffered();
      await moveDeps.releaseBlob(pid, sha256);
    };

    await moveNoteToPrivate({ ...moveDeps, releaseBlob }, profileId, id);

    expect(publicBlobs.size).toBe(0);
    expect(await everyNote()).toEqual({ inNotes: [], inPrivate: ["Poverljivo + slika.png"] });
  });
});

/** One pass of the assistant over the notes as they are. */
async function assistantReads(): Promise<void> {
  const notes = new NoteStore(db.raw, profileId);
  for (const note of notes.list()) compactNow(notes, note.id);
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
  expect(passageTitles()).toEqual(notes.list().map((note) => note.title).sort());
}

const passageTitles = (): unknown[] =>
  db.raw.prepare("SELECT DISTINCT title FROM knowledge_chunks WHERE kind = 'note' ORDER BY title").pluck().all();

/** How many blocks of each index's own data still spell a word: a deleted row's words stay in them until the index is merged. */
function indexesSpell(word: string): { search: number; assistant: number } {
  const spelling = (table: string): number =>
    db.raw.prepare(`SELECT count(*) FROM ${table} WHERE instr(block, CAST(? AS BLOB)) > 0`).pluck().get(word) as number;
  return { search: spelling("search_fts_data"), assistant: spelling("knowledge_fts_data") };
}

/** Two notes, one in each place, and an archive of them that carries the private section. */
async function archiveBothHalves(): Promise<void> {
  await writePublicNote("Poverljivo");
  await writePrivateNote("Dnevnik", OTHER_PICTURE);
  const { data } = await privCollectForExport(privDeps, profileId, true);
  await archiveOfThisProfile({ privateNotes: data! });
}
const AS_BEFORE = { inNotes: ["Poverljivo + slika.png"], inPrivate: ["Dnevnik + slika.png"] };

describe("a note that is private again", () => {
  it.each([
    ["a restore", () => restoreArchive()],
    ["the undo of a restore", () => undoRestore(importDeps, profileId)],
  ])("leaves none of its words where the search and the assistant look, after %s", async (how, back) => {
    await archiveBothHalves();
    if (how !== "a restore") await restoreArchive();
    await moveOut("Dnevnik");
    await assistantReads();
    const { search, assistant } = indexesSpell("dnevnik");
    expect(Math.min(search, assistant)).toBeGreaterThan(0);

    await back();

    expect(await everyNote()).toEqual(AS_BEFORE);
    expect(passageTitles()).not.toContain("Dnevnik");
    expect(indexesSpell("dnevnik")).toEqual({ search: 0, assistant: 0 });
    const found = new SearchStore(db.raw, profileId).search({ match: '"poverljivo"*' });
    expect(found.map(({ title }) => title)).toEqual(["Poverljivo"]);
  });
});

describe("the undo of a restore that replaced the private notes too", () => {
  /** The two notes, restored from the archive of themselves. */
  async function restoreBothHalves(): Promise<void> {
    await archiveBothHalves();
    await restoreArchive();
    expect(privateUndoPending(profileId)).toBe(true);
  }

  it.each([
    ["out of Private", () => moveOut("Dnevnik"), { inNotes: ["Dnevnik + slika.png", "Poverljivo + slika.png"], inPrivate: [] }],
    ["into Private", () => moveIn("Poverljivo"), { inNotes: [], inPrivate: ["Dnevnik + slika.png", "Poverljivo + slika.png"] }],
  ])("stays on offer after a move %s, and takes the move back whole", async (_direction, move, afterTheMove) => {
    await restoreBothHalves();
    expect(await everyNote()).toEqual(AS_BEFORE);
    expect(publicBlobs.size).toBe(1);

    await move();
    expect(await everyNote()).toEqual(afterTheMove);
    expect(publicBlobs.size).toBe(afterTheMove.inNotes.length);
    expect(restoreStatus(profileId).undo?.kind).toBe("restore");
    await undoRestore(importDeps, profileId);

    expect(await everyNote()).toEqual(AS_BEFORE);
    expect(publicBlobs.size).toBe(1);
  });

  it("brings back every file it needs, and leaves none of a note written since", async () => {
    await restoreBothHalves();
    await writePublicNote("Nova", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 7, 8, 9]));
    await moveIn("Poverljivo");
    await moveIn("Nova");

    await undoRestore(importDeps, profileId);

    expect(await everyNote()).toEqual(AS_BEFORE);
    expect(publicBlobs.size).toBe(1);
  });
});

describe("the undo a move leaves on offer", () => {
  it("is that of a restore that replaced the note while its file was being sealed", async () => {
    await archiveOfThisProfile();
    const id = await writePublicNote("Poverljivo");
    const readBlob: PrivMoveDeps["readBlob"] = async (sha256) => {
      const bytes = await moveDeps.readBlob(sha256);
      await restoreArchive();
      return bytes;
    };

    await expect(moveNoteToPrivate({ ...moveDeps, readBlob }, profileId, id)).rejects.toThrow();

    expect(restoreStatus(profileId).undo?.kind).toBe("restore");
    await undoRestore(importDeps, profileId);
    expect((await everyNote()).inNotes).toEqual(["Poverljivo + slika.png"]);
  });

  it("is that of an import when the section locked before the private copy was deleted", async () => {
    const id = await writePrivateNote("Dnevnik");
    await LEAVES_PRIVATE_ALONE.llm!();
    const lockAndSave: PrivMoveDeps["saveBlob"] = (bytes) => {
      privLock();
      return saveBlob(bytes);
    };

    await expect(movePrivateNoteOut({ ...moveDeps, saveBlob: lockAndSave }, profileId, id)).rejects.toThrow();

    expect(restoreStatus(profileId).undo?.kind).toBe("llm");
  });

  it("is that of an import when the move was refused", async () => {
    const title = "Prevelika";
    await privWrite(privDeps, profileId, null, {
      title,
      yjsState: Buffer.from(docState("x".repeat(400_000))).toString("base64"),
      plaintext: "x",
      attachments: [],
    });
    await LEAVES_PRIVATE_ALONE.llm!();
    const [entry] = await privList(privDeps, profileId);

    expect(await movePrivateNoteOut(moveDeps, profileId, entry!.id)).toEqual({ ok: false, reason: "too-large" });

    expect(restoreStatus(profileId).undo?.kind).toBe("llm");
  });

  it("is that of another profile", async () => {
    await LEAVES_PRIVATE_ALONE.llm!();
    settleUndoAfterCrossing("another-profile", new Map());
    expect(restoreStatus(profileId).undo?.kind).toBe("llm");
  });
});
