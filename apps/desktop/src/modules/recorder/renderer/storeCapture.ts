import type { UnsavedExitReport } from "../../../renderer/src/moduleKit/moduleSurface.js";
import type { RecorderView } from "../shared/ipc.js";
import type { CaptureToStore } from "./capture.js";
import { copy } from "./copy.js";

/** A recording the store did not take, for the shell to keep and offer again. */
export type UnstoredCapture = UnsavedExitReport & { readonly retry: () => Promise<void> };

type ShowView = (view: RecorderView) => void;

/** The pages that list recordings, each with the profile it lists. */
const pages = new Set<{ readonly profileId: string; readonly show: ShowView }>();

/** Shows a page every recording that is stored while it is open, also one it did not make; returns the way out. */
export function followStoredCaptures(profileId: string, show: ShowView): () => void {
  const page = { profileId, show };
  pages.add(page);
  return () => {
    pages.delete(page);
  };
}

/**
 * Stores a finished capture. Until the store has it, it is only in this
 * process's memory, and the page it was made on may be gone by the time the
 * store refuses it: a lock takes the page and closes the database. So one that
 * was not stored goes to the shell, which outlives the page, says so and sends
 * the same recording again when asked. Never rejects.
 */
export async function storeCapture(
  capture: CaptureToStore,
  save: (capture: CaptureToStore) => Promise<RecorderView>,
  keep: (unstored: UnstoredCapture) => void,
): Promise<void> {
  const store = async (): Promise<void> => {
    const view = await save(capture);
    for (const page of pages) if (page.profileId === capture.profileId) page.show(view);
  };
  try {
    await store();
  } catch (failure) {
    console.error("Nexus: the recording was not saved:", failure);
    keep({
      profileId: capture.profileId,
      subject: null,
      message: copy.capture.saveFailed,
      retry: store,
    });
  }
}
