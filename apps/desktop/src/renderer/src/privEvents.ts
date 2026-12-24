/**
 * The custom event `App` dispatches after running the `privLock` shortcut, so a
 * mounted section flips to the lock screen without polling.
 *
 * Its own module rather than an export of `PrivPage.tsx`, where it was declared
 * until every page became its own chunk: `App` dispatches it and `NotesPage`
 * listens for it, and a value import of a page is an import of the whole page.
 * Through this one line, `App` would have kept „Privatno" in the chunk every
 * session loads at startup, and „Beleške" would have loaded it on first open.
 */
export const PRIV_LOCKED_EVENT = "nexus-priv-locked";

/** A note was moved between the public notes and the private section, or a move of one was tried. */
export const PRIV_MOVED_EVENT = "nexus-priv-moved";

/**
 * Every page's move of a note across the private line goes through here. Main
 * ends an undo that the move would turn into a loss, so `App`, which shows the
 * undo, has to ask again what is on offer - after a move that failed too, because
 * it may have failed after that step.
 */
export function crossPrivateLine<T>(move: Promise<T>): Promise<T> {
  return move.finally(() => window.dispatchEvent(new Event(PRIV_MOVED_EVENT)));
}
