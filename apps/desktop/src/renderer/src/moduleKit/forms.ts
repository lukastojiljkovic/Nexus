/**
 * A form's write, and what the form does with the answer.
 *
 * Until main has taken what the user typed, the form is the only place that
 * holds it. A form that empties or closes itself as it sends loses that text
 * when the write is refused. So a form hands its write to `createFormSave` and
 * clears or closes in `landed`, which runs once the write has answered true.
 */

/** Where a form's write stands: whether one is in flight, and whether the last one did not land. */
export interface SaveState {
  readonly busy: boolean;
  readonly failed: boolean;
}

/** A form's Save, held by the form for as long as it is on the page. */
export interface FormSave {
  /**
   * Sends `write` and calls `landed` once it lands; a write that does not land
   * leaves the form as it is, and `failed`. `null` - the form changed nothing -
   * calls `landed` at once and sends nothing. A save while one is in flight
   * sends nothing.
   */
  save(write: (() => Promise<boolean>) | null, landed: () => void): Promise<void>;
  /** The form is on the page again (React mounts a component twice in StrictMode). */
  attach(): void;
  /** The form has gone: a write that answers later calls nothing, so it cannot close a form opened since. */
  detach(): void;
}

export function createFormSave(publish: (state: SaveState) => void): FormSave {
  let attached = true;
  let busy = false;
  return {
    async save(write, landed) {
      if (busy) return;
      if (write === null) {
        landed();
        return;
      }
      busy = true;
      publish({ busy: true, failed: false });
      let kept = false;
      try {
        kept = await write();
      } catch {
        // A write that throws did not land either. The page's write reports its
        // own failures, so this only makes sure the form is never left held.
      }
      busy = false;
      if (!attached) return;
      publish({ busy: false, failed: !kept });
      if (kept) landed();
    },
    attach() {
      attached = true;
    },
    detach() {
      attached = false;
    },
  };
}
