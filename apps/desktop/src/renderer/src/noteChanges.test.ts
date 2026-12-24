import { beforeEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createSeededRandom } from "@nexus/core";

import { NOTE_UPDATE_MAX_BYTES } from "../../shared/ipc.js";
import {
  carryNoteChange,
  NoteChanges,
  OversizeUpdateError,
  sendNoteChange,
  type NoteChange,
} from "./noteChanges.js";
import { OwedWrites } from "./owedWrites.js";

/**
 * What an open note still has to store, on a real document with the undo history
 * the editor keeps, and a store that refuses an update over the wire cap as main
 * does. Every test writes the way `NoteEditor` does: one write per pause.
 */

/** The size of a chapter pasted in one piece: more than one update may hold. */
const CHAPTER = "č".repeat(140_000);
const CHAPTER_AT = 5;
/** One that fits by itself, and three of which do not fit together. */
const SHORT_CHAPTER = "š".repeat(50_000);

let doc: Y.Doc;
let text: Y.Text;
let undo: Y.UndoManager;
let stored: Uint8Array[];
let problems: unknown[];
let changes: NoteChanges;
let writes: OwedWrites<NoteChange>;

const append = async (update: Uint8Array): Promise<void> => {
  if (update.byteLength > NOTE_UPDATE_MAX_BYTES) throw new Error("the store refuses it");
  stored.push(update);
};

/** The note as it is opened again. */
function reopened(): Y.Doc {
  const read = new Y.Doc();
  for (const update of stored) Y.applyUpdate(read, update);
  return read;
}

const onDisk = (): string => reopened().getText("line").toString();

/** One pause in the typing: what is owed goes out. */
function save(): Promise<void> {
  return writes.send(changes.take(doc), async (owed) => {
    await sendNoteChange(owed, append);
    changes.landed(owed);
  });
}

function open(): void {
  doc = reopened();
  text = doc.getText("line");
  undo = new Y.UndoManager(text, { captureTimeout: 0 });
  changes = new NoteChanges();
  const current = changes;
  doc.on("update", (update: Uint8Array) => current.add(update));
}

beforeEach(() => {
  stored = [];
  problems = [];
  writes = new OwedWrites<NoteChange>({
    carry: carryNoteChange,
    onFailed: (_owed, error) => problems.push(error),
  });
  open();
});

describe("a note with a paste that is too large for one update", () => {
  /** A line typed and stored, then the chapter pasted after it and refused. */
  async function paste(): Promise<void> {
    text.insert(0, "Uvod.");
    await save();
    text.insert(CHAPTER_AT, CHAPTER);
    await save();
    expect(problems.pop()).toBeInstanceOf(OversizeUpdateError);
    expect(onDisk()).toBe("Uvod.");
  }

  it("stores what is typed once the paste is removed", async () => {
    await paste();
    text.insert(text.length, " Kraj.");
    await save();
    expect(problems.pop()).toBeInstanceOf(OversizeUpdateError);
    text.delete(CHAPTER_AT, CHAPTER.length);
    await save();
    expect(onDisk()).toBe("Uvod. Kraj.");
    text.insert(text.length, " I dalje.");
    await save();
    expect(problems).toEqual([]);
    expect(onDisk()).toBe(text.toString());
    expect(onDisk()).toBe("Uvod. Kraj. I dalje.");
  });

  it("stores it when the paste is undone instead", async () => {
    await paste();
    undo.undo();
    text.insert(text.length, " Kraj.");
    await save();
    expect(problems).toEqual([]);
    expect(onDisk()).toBe("Uvod. Kraj.");
  });

  it("stores it when the note is left before the refused write has answered", async () => {
    text.insert(0, "Uvod.");
    text.insert(CHAPTER_AT, CHAPTER);
    void save();
    text.delete(CHAPTER_AT, CHAPTER.length);
    text.insert(text.length, " Kraj.");
    const last = save();
    doc.destroy();
    await last;
    expect(problems).toEqual([]);
    expect(onDisk()).toBe("Uvod. Kraj.");
  });

  it("takes the chapter in two halves, and still recovers from a second paste", async () => {
    await paste();
    text.delete(CHAPTER_AT, CHAPTER.length);
    await save();
    const half = CHAPTER.slice(0, 70_000);
    text.insert(text.length, half);
    await save();
    text.insert(text.length, half);
    await save();
    text.insert(text.length, CHAPTER);
    await save();
    expect(problems.pop()).toBeInstanceOf(OversizeUpdateError);
    text.delete(text.length - CHAPTER.length, CHAPTER.length);
    text.insert(text.length, " Kraj.");
    await save();
    expect(problems).toEqual([]);
    expect(onDisk()).toBe(`Uvod.${half}${half} Kraj.`);
  });

  it("stores what was written after it, however long that is together", async () => {
    await paste();
    for (let chapter = 0; chapter < 3; chapter += 1) {
      text.insert(text.length, SHORT_CHAPTER);
      await save();
      expect(problems.pop()).toBeInstanceOf(OversizeUpdateError);
    }
    text.delete(CHAPTER_AT, CHAPTER.length);
    await save();
    expect(problems).toEqual([]);
    expect(onDisk()).toBe(`Uvod.${SHORT_CHAPTER.repeat(3)}`);
  });

  it("stores what is left of it once that fits", async () => {
    await paste();
    for (let chapter = 0; chapter < 3; chapter += 1) text.insert(text.length, SHORT_CHAPTER);
    text.delete(CHAPTER_AT, 90_000);
    await save();
    expect(problems).toEqual([]);
    expect(onDisk()).toBe(`Uvod.${CHAPTER.slice(90_000)}${SHORT_CHAPTER.repeat(3)}`);
  });

  it("goes on where it was when the note is opened again", async () => {
    await paste();
    text.delete(CHAPTER_AT, CHAPTER.length);
    await save();
    open();
    text.insert(text.length, " Nastavak.");
    await save();
    expect(onDisk()).toBe("Uvod. Nastavak.");
  });
});

describe("whatever is pasted, removed, undone and typed", () => {
  it("keeps on disk what is on screen, whenever a write lands", async () => {
    // Paragraphs in a fragment, as the editor keeps them, so removing one also
    // removes what is inside it.
    let landed = 0;
    let refused = 0;
    for (let seed = 1; seed <= 40; seed += 1) {
      const { next: random } = createSeededRandom(seed);
      stored = [];
      problems = [];
      open();
      const page = doc.getXmlFragment("default");
      const history = new Y.UndoManager(page, { captureTimeout: 0 });
      const shown = (from: Y.Doc) => from.getXmlFragment("default").toString();
      const type = (at: number, content: string) => {
        const paragraph = new Y.XmlElement("paragraph");
        paragraph.insert(0, [new Y.XmlText(content)]);
        page.insert(at, [paragraph]);
      };
      for (let step = 0; step < 30; step += 1) {
        const at = Math.floor(random() * (page.length + 1));
        const what = random();
        if (what < 0.12) type(at, CHAPTER);
        else if (what < 0.24) type(at, SHORT_CHAPTER);
        else if (what < 0.4) type(at, `Red ${step}.`);
        else if (what < 0.55 && page.length > 0) {
          const paragraph = page.get(Math.min(at, page.length - 1)) as Y.XmlElement;
          (paragraph.get(0) as Y.XmlText).insert(0, `Još ${step}. `);
        } else if (what < 0.75 && page.length > 0) page.delete(Math.min(at, page.length - 1), 1);
        else if (what < 0.85) history.undo();
        else if (what < 0.9) history.redo();
        if (random() < 0.5) {
          const before = problems.length;
          await save();
          if (problems.length > before) {
            refused += 1;
            // Never for the rest of the note: only for what is too large, while it is there.
            expect(shown(doc).includes(CHAPTER), `seed ${seed}, step ${step}`).toBe(true);
          } else {
            landed += 1;
            expect(shown(reopened()), `seed ${seed}, step ${step}`).toBe(shown(doc));
          }
        }
      }
      // As the message advises: everything that was too large is removed.
      for (let at = page.length - 1; at >= 0; at -= 1) {
        if ((page.get(at) as Y.XmlElement).toString().includes(CHAPTER)) page.delete(at, 1);
      }
      const before = problems.length;
      await save();
      expect(problems.length, `seed ${seed}`).toBe(before);
      expect(shown(reopened()), `seed ${seed}`).toBe(shown(doc));
    }
    // Both ways of ending a write were met, or the walk proves nothing.
    expect(landed).toBeGreaterThan(100);
    expect(refused).toBeGreaterThan(50);
  });
});

describe("a note whose changes fit", () => {
  it("sends one merged update for each pause", async () => {
    text.insert(0, "Jedan");
    text.insert(5, " dva");
    await save();
    text.insert(9, " tri");
    await save();
    expect(stored).toHaveLength(2);
    expect(onDisk()).toBe("Jedan dva tri");
    expect(changes.empty).toBe(true);
  });

  it("sends updates one by one when only together they are too large", async () => {
    const part = CHAPTER.slice(0, 70_000);
    text.insert(0, part);
    text.insert(0, part);
    await save();
    expect(stored).toHaveLength(2);
    expect(onDisk()).toBe(part + part);
  });

  it("sends again what a failed write left behind", async () => {
    text.insert(0, "Uvod.");
    await writes.send(changes.take(doc), () => Promise.reject(new Error("the disk is busy")));
    expect(problems).toHaveLength(1);
    text.insert(5, " Kraj.");
    await save();
    expect(onDisk()).toBe("Uvod. Kraj.");
  });
});
