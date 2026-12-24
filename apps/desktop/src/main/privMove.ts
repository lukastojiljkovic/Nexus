import { mergeNoteState, remapNoteState } from "@nexus/core";
import { MAX_NOTE_ATTACHMENT_BYTES, MAX_NOTE_UPDATE_BYTES } from "@nexus/db";
import type { CardStore, NoteAttachmentStore, NoteStore } from "@nexus/db";
import type { KnowledgeStore } from "./assistant/knowledge/store.js";
import { extractAttachmentText } from "./attachmentText.js";
import { compactNow } from "./notes.js";
import {
  privAddAttachment,
  privDelete,
  privOpenAttachment,
  privRead,
  privWrite,
  type PrivDeps,
} from "./priv.js";
import {
  PRIV_ATTACHMENTS_MAX_COUNT,
  PRIV_PLAINTEXT_MAX_BYTES,
  PRIV_STATE_MAX_BYTES,
} from "../shared/ipc.js";
import type { PrivAttachmentRef, PrivMoveInResult, PrivMoveOutResult } from "../shared/ipc.js";

/**
 * The two whole-note move flows between the public store and the private
 * section (ADR-057 §5), deps-injected in `backup.ts`/`priv.ts`'s style so the
 * whole surface runs under plain Node/Vitest and `main/index.ts` owns the
 * wiring.
 *
 * Neither direction can be one database transaction: attachment bytes live
 * OUTSIDE SQLite (the public content-addressed store, the private sealed
 * files), so cross-store atomicity is impossible. Both flows therefore order
 * their steps so that a crash at ANY point never leaves neither copy — the
 * destination is fully written and durable before the first destructive step
 * runs against the source. The residue a crash can leave is always recoverable
 * garbage, never lost content:
 *
 *  - move-in, crash before `privWrite` lands: orphaned sealed files in the
 *    private store (encrypted, unreachable, disk space only) — the public
 *    note is untouched.
 *  - move-in, crash between `privWrite` and the teardown: the note exists in
 *    BOTH places; the user deletes whichever copy they do not want.
 *  - move-in, crash between the teardown and the blob GC / index rebuild:
 *    unreferenced public blobs (reclaimed by any later refcount-gated GC of
 *    the same hash, or never) and FTS token residue (scrubbed by the next
 *    move) — content is already safely sealed.
 *  - move-out: the files come first, and the rows of both sides change in one
 *    transaction. A crash before it leaves public files that no row names
 *    (encrypted, unreachable); one after it leaves sealed files that no
 *    envelope names. The note itself is always in exactly one place.
 */

/** Everything the move flows need. Getters resolve per call, like `PrivDeps`' own. */
export interface PrivMoveDeps {
  priv: PrivDeps;
  notes(profileId: string): NoteStore;
  noteAttachments(profileId: string): NoteAttachmentStore;
  cards(profileId: string): CardStore;
  /** What the assistant has indexed of the profile (`assistant/knowledge/store.ts`). */
  knowledge(profileId: string): KnowledgeStore;
  /** `mergeKnowledgeIndex` over the whole database. */
  mergeKnowledgeIndex(): void;
  /** The PUBLIC content-addressed blob store's read half (`main/attachments.ts`' `readBlob` over both roots). */
  readBlob(sha256: string): Promise<Uint8Array | null>;
  /** `created` is false for a file that was already on the disk, which a failed move must leave there. */
  saveBlob(bytes: Uint8Array): Promise<{ sha256: string; created: boolean }>;
  /** Refcount-gated GC of one public hash — `deleteBlobIfOrphaned` under `blobRefCount`'s whole-table union. */
  releaseBlob(profileId: string, sha256: string): Promise<void>;
  /** `@nexus/core`'s byte sniffer (SEC-FILE-02): a recreated public row's mime is derived from the bytes, never carried as a claim. */
  sniffMime(bytes: Uint8Array): string;
  runInTransaction<T>(write: () => T): T;
  /** `rebuildSearchIndex` over the whole database — move-in's FTS token-residue scrub. */
  rebuildSearchIndex(): void;
  /** `mergeSearchIndex` over the whole database: clears the words of deleted rows, which the rebuild leaves in the index's data. */
  mergeSearchIndex(): void;
  /** `restore.ts`'s own. Called in one step with the delete that ends a move, so that no undo can come between the two and a move that failed changes nothing. */
  settleUndoAfterCrossing(profileId: string, files: ReadonlyMap<string, Uint8Array>): void;
  now(): Date;
}

function toBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

function fromBase64(value: string): Uint8Array {
  return new Uint8Array(Buffer.from(value, "base64"));
}

/**
 * PUBLIC note → PRIVATE (ADR-057 §5). Requires the section unlocked — the
 * very first sealing call refuses otherwise, before anything is read or
 * written. The public note is destroyed only once the sealed copy is durable:
 *
 * 1. Merge the note's whole persisted state (`mergeNoteState`, the same read
 *    compaction and healing use) and refuse — touching nothing — anything the
 *    envelope's own wire caps could not carry.
 * 2. Seal every attachment's bytes as a NEW private blob (fresh random ids,
 *    no content addressing) and remap the document's `attachmentImage` nodes
 *    onto those ids, so the private editor resolves them.
 * 3. `privWrite` the whole envelope — from here on the content is safe.
 * 4. Tear the public note down in ONE transaction: detach its note-sourced
 *    cards (the „keep" rule — both source fields cleared, FSRS history
 *    intact; the deck unmap is moot, the row is going away) and hard-delete
 *    the row, which cascades updates/snapshot/versions/links/tag links/
 *    attachment rows/subject links and fires the search AD triggers.
 *    The assistant's passages of the note and of its files go in the same step.
 *    Checklist-forked tasks carry no note reference at all and simply remain,
 *    exactly as the dialog copy says.
 * 5. Release the public blobs (refcount-gated — a hash another record still
 *    names stays), rebuild the search index once and merge it, scrubbing token
 *    residue. The note has moved by then, so nothing here fails the move.
 */
export async function moveNoteToPrivate(
  deps: PrivMoveDeps,
  profileId: string,
  noteId: string,
): Promise<PrivMoveInResult> {
  const notes = deps.notes(profileId);
  const attachments = deps.noteAttachments(profileId);

  // The gate AND the read: `readForCompaction` refuses anything that is not an
  // active note of this profile. The meta lookup mirrors `noteDuplicate.ts`.
  const read = notes.readForCompaction(noteId);
  const meta = notes.list().find((note) => note.id === noteId);
  if (meta === undefined) {
    throw new Error(`Invariant violated: note "${noteId}" read for compaction but absent from list().`);
  }
  const merged = mergeNoteState(
    read.snapshot,
    read.updates.map((update) => update.bytes),
  );
  const rows = attachments.list(noteId);
  if (rows.length > PRIV_ATTACHMENTS_MAX_COUNT) {
    return { ok: false, reason: "too-many-attachments" };
  }
  // Refuse the caps BEFORE the first write. The state check is repeated after
  // the attachment remap below (ids are same-length UUIDs, but honesty beats
  // arithmetic about base64 growth).
  if (
    toBase64(merged.snapshot).length > PRIV_STATE_MAX_BYTES ||
    Buffer.byteLength(merged.plaintext, "utf8") > PRIV_PLAINTEXT_MAX_BYTES
  ) {
    return { ok: false, reason: "too-large" };
  }

  // 2. Attachment bytes into the private store. Collected for cleanup: a
  // failure here (an unreadable blob) must not leave sealed strays behind.
  const idMap = new Map<string, string>();
  const publicFiles = new Map<string, Uint8Array>();
  const refs = [];
  try {
    for (const row of rows) {
      const bytes = await deps.readBlob(row.sha256);
      if (bytes === null) {
        throw new Error(`Attachment blob ${row.sha256} is missing from the public store.`);
      }
      publicFiles.set(row.sha256, bytes);
      const ref = await privAddAttachment(deps.priv, profileId, {
        fileName: row.fileName,
        mime: row.mime,
        bytes,
      });
      idMap.set(row.id, ref.id);
      refs.push(ref);
    }
  } catch (error) {
    for (const ref of refs) await deps.priv.privBlobs.remove(ref.id);
    throw error;
  }

  const state = idMap.size === 0 ? merged.snapshot : remapNoteState(merged.snapshot, idMap);
  const yjsState = toBase64(state);
  if (yjsState.length > PRIV_STATE_MAX_BYTES) {
    for (const ref of refs) await deps.priv.privBlobs.remove(ref.id);
    return { ok: false, reason: "too-large" };
  }

  // 3. The sealed copy — durable from here on.
  const { id } = await privWrite(deps.priv, profileId, null, {
    title: meta.title,
    yjsState,
    plaintext: merged.plaintext,
    attachments: refs,
  });

  // 4. The public teardown, atomically.
  deps.runInTransaction(() => {
    deps.cards(profileId).detachCardsFromNote(noteId);
    notes.hardDelete(noteId);
    deps.knowledge(profileId).dropNote(noteId, rows.map((row) => row.id));
  });
  deps.settleUndoAfterCrossing(profileId, publicFiles);

  // 5. Blob GC (deduped — two rows can name one hash) and the FTS scrub.
  for (const sha256 of publicFiles.keys()) {
    await attempt(() => deps.releaseBlob(profileId, sha256));
  }
  await attempt(() => deps.rebuildSearchIndex());
  await attempt(() => deps.mergeSearchIndex());
  await attempt(() => deps.mergeKnowledgeIndex());
  return { ok: true, id };
}

/** A clean-up step, whose failure is logged and changes nothing about how the move ended. */
async function attempt(step: () => void | Promise<void>): Promise<void> {
  try {
    await step();
  } catch (error) {
    console.error("Nexus: a clean-up step of a private note's move failed:", error);
  }
}

/** Rolls a move out back when the document with its new file ids is past the public cap. */
class DocumentTooLargeError extends Error {}

/**
 * PRIVATE note → PUBLIC — the inverse, through the NORMAL creation path
 * (`create` + `appendUpdate` + `compactNow`, exactly `noteDuplicate.ts`'s
 * recipe), so the result is an ordinary note from the moment it lands: the
 * triggers index it, the compaction writes its searchable body and first
 * checkpoint. Every private byte is read and re-hosted BEFORE the first
 * public row, and the public rows land in one transaction with the delete of
 * the sealed one. A move that fails or is refused, or that a lock interrupts,
 * therefore makes nothing public; it deletes the files it had written, unless
 * the lock has taken their keys away. The per-update cap is inherited honestly
 * from the creation path (`notes:duplicate`'s own limit), and so is the cap on
 * one file, which is lower than the private section's.
 */
export async function movePrivateNoteOut(
  deps: PrivMoveDeps,
  profileId: string,
  id: string,
): Promise<PrivMoveOutResult> {
  const envelope = await privRead(deps.priv, profileId, id);
  const state = fromBase64(envelope.yjsState);
  if (state.byteLength === 0 || state.byteLength > MAX_NOTE_UPDATE_BYTES) {
    return { ok: false, reason: "too-large" };
  }
  // Every attachment decrypted up front: an unreadable one aborts the whole
  // move with the private note untouched, rather than surfacing as a note
  // that quietly lost a file.
  const files: { readonly ref: PrivAttachmentRef; readonly bytes: Uint8Array }[] = [];
  for (const ref of envelope.attachments) {
    const bytes = await privOpenAttachment(deps.priv, profileId, ref.id);
    if (bytes.byteLength > MAX_NOTE_ATTACHMENT_BYTES) return { ok: false, reason: "file-too-large" };
    files.push({ ref, bytes });
  }

  const nowIso = deps.now().toISOString();
  const title = envelope.title.trim().slice(0, 200);
  const publicFiles = new Map<string, Uint8Array>();
  const newFiles: string[] = [];
  let publicId = "";
  try {
    const hashes = new Map<string, string>();
    for (const { ref, bytes } of files) {
      const { sha256, created: written } = await deps.saveBlob(bytes);
      publicFiles.set(sha256, bytes);
      hashes.set(ref.id, sha256);
      if (written) newFiles.push(sha256);
    }

    await privDelete(deps.priv, profileId, id, (deleteRow) => {
      deps.runInTransaction(() => {
        const notes = deps.notes(profileId);
        const attachments = deps.noteAttachments(profileId);
        const note = notes.create(nowIso);
        // Rows before the document (the `noteDuplicate.ts` order): the rewrite
        // needs the ids these inserts mint.
        const idMap = new Map<string, string>();
        for (const { ref, bytes } of files) {
          const row = attachments.add(
            note.id,
            // Re-sniffed, never the envelope's claim (SEC-FILE-02) — the envelope is
            // renderer-authored content, and this row's mime is what `nx-blob:` serves.
            {
              fileName: ref.fileName,
              mime: deps.sniffMime(bytes),
              sizeBytes: bytes.byteLength,
              sha256: hashes.get(ref.id)!,
            },
            nowIso,
          );
          // The note is PUBLIC from here on and indexed like any other, its files
          // included (SRCH-008) — extracted here, where the decrypted bytes are
          // already in hand, rather than left for the next unlock's backfill. The
          // reverse direction needs no counterpart: moving IN hard-deletes the note,
          // which cascades these rows and their text away with it.
          attachments.setExtractedText(row.id, extractAttachmentText(row, bytes));
          idMap.set(ref.id, row.id);
        }

        const remapped = idMap.size === 0 ? state : remapNoteState(state, idMap);
        // Remap can only ever grow the state by id-length deltas, but the cap is
        // the cap.
        if (remapped.byteLength > MAX_NOTE_UPDATE_BYTES) throw new DocumentTooLargeError();
        notes.appendUpdate(note.id, remapped, title, nowIso);
        compactNow(notes, note.id);
        deleteRow();
        publicId = note.id;
      });
      deps.settleUndoAfterCrossing(profileId, publicFiles);
    });
  } catch (error) {
    // Refcount-gated like every release, so a file that a row names stays.
    for (const sha256 of newFiles) await attempt(() => deps.releaseBlob(profileId, sha256));
    if (error instanceof DocumentTooLargeError) return { ok: false, reason: "too-large" };
    throw error;
  }

  const note = deps.notes(profileId).list().find((entry) => entry.id === publicId);
  if (note === undefined) throw new Error(`Invariant violated: note "${publicId}" moved out but absent from list().`);
  return { ok: true, note };
}
