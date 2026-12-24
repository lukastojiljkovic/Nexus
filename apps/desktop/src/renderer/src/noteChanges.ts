import * as Y from "yjs";

import { NOTE_UPDATE_MAX_BYTES } from "../../shared/ipc.js";

/**
 * What an open note still has to store, and how it goes out.
 *
 * An edit reaches main as an opaque Yjs update of at most
 * `NOTE_UPDATE_MAX_BYTES`. A paste larger than that cannot be stored; the note
 * says so, and the user removes it. Removing it is one more update and does not
 * make the first one smaller, and an update cannot be left out, because the ones
 * after it build on it. So every write also says what is left of such an edit in
 * the document as it now is, and that goes out in its place: text that was pasted
 * and removed again takes a few bytes.
 */

/** A single edit that alone exceeds the wire cap (e.g. a giant paste). */
export class OversizeUpdateError extends Error {}

/** What one write owes. */
export interface NoteChange {
  /** Every edit since the last write, in order. */
  readonly updates: readonly Uint8Array[];
  /** For each edit that is too large and not stored yet, from this write or from an earlier one: what is left of it. */
  readonly left: ReadonlyMap<Uint8Array, Uint8Array>;
}

/** What the next write owes after one that failed: the edits of both, and what is left of them now. */
export function carryNoteChange<T extends NoteChange>(failed: T, next: T): T {
  return { ...next, updates: [...failed.updates, ...next.updates] };
}

/** The edits of one open note that are not stored yet. */
export class NoteChanges {
  private pending: Uint8Array[] = [];
  private tooLarge: Uint8Array[] = [];

  /** Nothing was edited since the last `take`. */
  get empty(): boolean {
    return this.pending.length === 0;
  }

  add(update: Uint8Array): void {
    this.pending.push(update);
    if (update.byteLength > NOTE_UPDATE_MAX_BYTES) this.tooLarge.push(update);
  }

  /** Everything edited since the last `take`. Reads the document, so it is asked while that is alive. */
  take(doc: Y.Doc): NoteChange {
    const updates = this.pending;
    this.pending = [];
    return { updates, left: whatIsLeft(doc, this.tooLarge) };
  }

  /** The write that owed `change` has landed. */
  landed(change: NoteChange): void {
    this.tooLarge = this.tooLarge.filter((update) => !change.left.has(update));
  }
}

/**
 * What `doc` still holds of each of these edits, as an update that takes the
 * edit's place among the others.
 *
 * Read from a copy, because the open document keeps what was deleted for as long
 * as the user can undo the deletion, and would send all of it.
 */
function whatIsLeft(doc: Y.Doc, edits: readonly Uint8Array[]): Map<Uint8Array, Uint8Array> {
  const left = new Map<Uint8Array, Uint8Array>();
  if (edits.length === 0) return left;
  const copy = new Y.Doc();
  try {
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
    // What was deleted is gone from it by now, and a snapshot is read only from a
    // document that collects nothing more.
    copy.gc = false;
    const now = Y.decodeStateVector(Y.encodeStateVector(copy));
    for (const edit of edits) {
      const { from, to } = Y.parseUpdateMeta(edit);
      const upToEdit = Y.createDocFromSnapshot(
        copy,
        Y.createSnapshot(Y.emptySnapshot.ds, new Map([...now, ...to])),
      );
      left.set(edit, Y.encodeStateAsUpdate(upToEdit, Y.encodeStateVector(new Map([...now, ...from]))));
      upToEdit.destroy();
    }
  } finally {
    copy.destroy();
  }
  return left;
}

/**
 * Persists a change. The updates are merged into one when that fits the wire
 * cap; otherwise they are sent in order. When one alone exceeds it, and what is
 * left of it does too, the change cannot be persisted — surfaced honestly rather
 * than dropped. Yjs updates are idempotent, so a retry that re-sends an
 * already-stored update never corrupts the document.
 */
export async function sendNoteChange(
  change: NoteChange,
  append: (update: Uint8Array) => Promise<void>,
): Promise<void> {
  const updates = change.updates.map((update) => change.left.get(update) ?? update);
  const merged = Y.mergeUpdates(updates);
  if (merged.byteLength <= NOTE_UPDATE_MAX_BYTES) {
    await append(merged);
    return;
  }
  for (const update of updates) {
    if (update.byteLength > NOTE_UPDATE_MAX_BYTES) throw new OversizeUpdateError();
    await append(update);
  }
}
