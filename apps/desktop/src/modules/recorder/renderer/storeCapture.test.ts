import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RecorderView } from "../shared/ipc.js";
import { captureToStore } from "./capture.js";
import { copy } from "./copy.js";
import { followStoredCaptures, storeCapture, type UnstoredCapture } from "./storeCapture.js";

/**
 * A recording is only in the page until the store has it, and a lock takes the
 * page. So one the store did not take is handed to the shell, which outlives it.
 */
describe("storeCapture", () => {
  const PROFILE = "profile";
  const VIEW = { entries: [] } as unknown as RecorderView;
  const capture = captureToStore({
    profileId: PROFILE,
    kind: "audio",
    mime: "audio/webm;codecs=opus",
    bytes: new Uint8Array([1, 2, 3]),
    ranMs: 9_000,
    limitMs: 60_000,
  });
  let kept: UnstoredCapture[];
  let shown: RecorderView[];
  let stopFollowing: () => void;
  const keep = (unstored: UnstoredCapture): void => {
    kept.push(unstored);
  };

  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    kept = [];
    shown = [];
    stopFollowing = followStoredCaptures(PROFILE, (view) => shown.push(view));
  });
  afterEach(() => {
    stopFollowing();
    vi.restoreAllMocks();
  });

  it("shows the page what the store answered, and keeps nothing", async () => {
    const save = vi.fn(() => Promise.resolve(VIEW));
    await storeCapture(capture, save, keep);
    expect(save).toHaveBeenCalledExactlyOnceWith(capture);
    expect(shown).toEqual([VIEW]);
    expect(kept).toEqual([]);
  });

  it("keeps a recording that was not stored, and sends the same one when it is tried again", async () => {
    const save = vi
      .fn<(sent: typeof capture) => Promise<RecorderView>>()
      .mockRejectedValueOnce(new Error("no space left on device"))
      .mockResolvedValueOnce(VIEW);
    await storeCapture(capture, save, keep);
    expect(shown).toEqual([]);
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({
      profileId: PROFILE,
      // Two that were not stored are two recordings: neither takes the other's place.
      subject: null,
      message: copy.capture.saveFailed,
    });

    // A lock or a walk through the app has put another page in the place of the first.
    stopFollowing();
    const later: RecorderView[] = [];
    stopFollowing = followStoredCaptures(PROFILE, (view) => later.push(view));
    await kept[0]?.retry();
    expect(save).toHaveBeenLastCalledWith(capture);
    expect(later).toEqual([VIEW]);
    expect(shown).toEqual([]);
  });

  it("fails again when the store refuses again, so that it stays kept", async () => {
    const save = vi.fn(() => Promise.reject(new Error("locked")));
    await storeCapture(capture, save, keep);
    await expect(kept[0]?.retry()).rejects.toThrow("locked");
    expect(kept).toHaveLength(1);
  });

  it("shows one profile's recordings to that profile's page only", async () => {
    stopFollowing();
    stopFollowing = followStoredCaptures("another", (view) => shown.push(view));
    await storeCapture(capture, () => Promise.resolve(VIEW), keep);
    expect(shown).toEqual([]);
  });
});
