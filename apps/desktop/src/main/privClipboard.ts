import { createHash } from "node:crypto";
import { PRIV_CLIPBOARD_CLEAR_MS } from "../shared/ipc.js";

/**
 * Takes text that was copied out of the private section off the clipboard again, thirty seconds later or when the program
 * ends, and only while the clipboard still holds exactly that text.
 *
 * Main does this, not the page. A page may write to the clipboard only right after a press, so a timer in it cannot clear
 * anything, and to see what the clipboard holds it would need the permission to read it, which no page here gets. The page
 * says only that something was copied; what it was is never kept here either, only its hash.
 *
 * Electron-free: `index.ts` passes Electron's clipboard in.
 */

const TEXT_TYPES = ["text/plain", "text/html"] as const;

/** One item on the clipboard, as far as this file reads it (Electron's `ClipboardItem`). */
export interface ClipboardParts {
  readonly types: readonly string[];
  getType(type: (typeof TEXT_TYPES)[number]): Promise<Blob>;
}

export interface PrivClipboardDeps {
  read(): Promise<readonly ClipboardParts[]>;
  clear(): void;
}

export interface PrivClipboard {
  /**
   * Something was copied or cut in the private section just now. A copy that follows replaces this one. Answers whether it
   * was recognised on the clipboard: what was not is never cleared, because nobody could tell it from somebody else's.
   */
  copied(): Promise<boolean>;
  /** The person wants to keep it on the clipboard. */
  keep(): void;
  /** Whether a copy still waits to be cleared. */
  owes(): boolean;
  /** Clears now what would be cleared later: the program is ending. Always answers, within `ANSWER_MS`. */
  settle(): Promise<void>;
}

/** The page's event comes before the text has reached the system's clipboard. */
const LANDING_MS = 250;
/** Another program can hold the clipboard for a moment, and then neither reading nor clearing works. */
const TRIES = 3;
const BETWEEN_TRIES_MS = 300;
/** The longest wait for a clipboard that never answers: the window waits for `settle` before it closes. Longer than all tries together. */
const ANSWER_MS = 3_000;

const wait = (ms: number): Promise<null> => new Promise((resolve) => setTimeout(() => resolve(null), ms));

export function createPrivClipboard(deps: PrivClipboardDeps): PrivClipboard {
  interface Copy {
    /** The hash of what was copied; null when the clipboard held no text or never answered. */
    readonly hash: Promise<string | null>;
    readonly timer: ReturnType<typeof setTimeout>;
  }
  let waiting: Copy | null = null;

  /** The hash of the text on the clipboard; null when it holds none, or cannot be read now. */
  async function readHash(): Promise<string | null> {
    try {
      const hash = createHash("sha256");
      let empty = true;
      for (const item of await deps.read()) {
        for (const type of TEXT_TYPES) {
          if (!item.types.includes(type)) continue;
          const text = await (await item.getType(type)).text();
          if (text !== "") empty = false;
          hash.update(`${type} ${text.length} ${text}`);
        }
      }
      return empty ? null : hash.digest("hex");
    } catch {
      return null;
    }
  }

  /**
   * The hash of the text on the clipboard, or null after the last try. An empty clipboard is asked again as well: the text may
   * still be on its way, and on Windows one that another program holds is empty to everybody else, without an error.
   */
  async function textHash(): Promise<string | null> {
    for (let tries = 1; ; tries += 1) {
      const hash = await readHash();
      if (hash !== null || tries === TRIES) return hash;
      await wait(BETWEEN_TRIES_MS);
    }
  }

  async function clearIfStillThere(copy: Copy): Promise<void> {
    const ours = await copy.hash;
    for (let tries = 0; ours !== null && tries < TRIES; tries += 1) {
      const held = await textHash(); // also after a clearing: on Windows it does nothing, and says nothing, while another program holds it
      if (waiting !== copy || held !== ours) break;
      try {
        deps.clear();
      } catch {
        await wait(BETWEEN_TRIES_MS);
      }
    }
    if (waiting === copy) waiting = null;
  }

  function keep(): void {
    if (waiting !== null) clearTimeout(waiting.timer);
    waiting = null;
  }

  return {
    copied() {
      keep();
      const copy: Copy = {
        hash: Promise.race([wait(LANDING_MS).then(textHash), wait(ANSWER_MS)]),
        timer: setTimeout(() => void clearIfStillThere(copy), PRIV_CLIPBOARD_CLEAR_MS),
      };
      waiting = copy;
      return copy.hash.then((hash) => hash !== null);
    },
    keep,
    owes: () => waiting !== null,
    async settle() {
      if (waiting === null) return;
      clearTimeout(waiting.timer);
      await Promise.race([clearIfStillThere(waiting), wait(ANSWER_MS)]);
    },
  };
}
