import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPrivClipboard, type ClipboardParts } from "./privClipboard.js";

/** The clipboard as Electron answers it: one item with a blob per type. `null` stands for a clipboard that another program holds open. */
function fakeClipboard() {
  let parts: Record<string, string> | null = {};
  const clear = vi.fn(() => {
    parts = {};
  });
  return {
    put(next: Record<string, string> | null) {
      parts = next;
    },
    text: () => parts?.["text/plain"] ?? "",
    clear,
    read: async (): Promise<ClipboardParts[]> => {
      if (parts === null) throw new Error("the clipboard is in use");
      const held = parts;
      const types = Object.keys(held);
      return types.length === 0 ? [] : [{ types, getType: async (type: string) => new Blob([held[type] ?? ""]) }];
    },
  };
}

const PRIVATE = { "text/plain": "a private line", "text/html": "<p>a private line</p>" };

let clipboard: ReturnType<typeof fakeClipboard>;
let guard: ReturnType<typeof createPrivClipboard>;

beforeEach(() => {
  vi.useFakeTimers();
  clipboard = fakeClipboard();
  guard = createPrivClipboard({ read: clipboard.read, clear: clipboard.clear });
});
afterEach(() => vi.useRealTimers());

const seconds = (n: number) => vi.advanceTimersByTimeAsync(n * 1000);

describe("text copied out of the private section", () => {
  it("is gone from the clipboard after thirty seconds, and not before", async () => {
    clipboard.put(PRIVATE);
    guard.copied();
    await seconds(29);
    expect(clipboard.text()).toBe("a private line");
    await seconds(1);
    expect(clipboard.text()).toBe("");
    await seconds(1);
    expect(guard.owes()).toBe(false);
  });

  it("is recognised when it reaches the clipboard a moment after the page said so", async () => {
    clipboard.put({ "text/plain": "from before" });
    guard.copied();
    await vi.advanceTimersByTimeAsync(100);
    clipboard.put(PRIVATE);
    await seconds(30);
    expect(clipboard.text()).toBe("");
  });

  it("leaves what was copied elsewhere in the meantime", async () => {
    clipboard.put(PRIVATE);
    guard.copied();
    await seconds(10);
    clipboard.put({ "text/plain": "an address from a browser" });
    await seconds(60);
    expect(clipboard.text()).toBe("an address from a browser");
    expect(clipboard.clear).not.toHaveBeenCalled();
  });

  it("leaves the same words in another format, which another program put there", async () => {
    clipboard.put(PRIVATE);
    guard.copied();
    await seconds(10);
    clipboard.put({ "text/plain": "a private line", "text/html": "<b>a private line</b>" });
    await seconds(60);
    expect(clipboard.clear).not.toHaveBeenCalled();
  });

  it("leaves a picture that took its place, and a clipboard it never read", async () => {
    clipboard.put({ "image/png": "bytes" });
    guard.copied();
    await seconds(60);
    expect(clipboard.clear).not.toHaveBeenCalled();
  });

  it("stays when the person keeps it", async () => {
    clipboard.put(PRIVATE);
    guard.copied();
    await seconds(5);
    guard.keep();
    await seconds(60);
    expect(clipboard.text()).toBe("a private line");
    expect(guard.owes()).toBe(false);
  });

  it("counts from the last copy", async () => {
    clipboard.put(PRIVATE);
    guard.copied();
    await seconds(20);
    clipboard.put({ "text/plain": "the next private line" });
    guard.copied();
    await seconds(20);
    expect(clipboard.text()).toBe("the next private line");
    await seconds(10);
    expect(clipboard.text()).toBe("");
  });

  it("is cleared after a copy whose own clearing was still at work when it was made", async () => {
    let answer = (): void => {};
    const slow = new Promise<void>((resolve) => { answer = resolve; });
    let reads = 0;
    guard = createPrivClipboard({
      // The second reading is the first copy's clearing: it waits for the clipboard.
      read: async () => { reads += 1; if (reads === 2) await slow; return clipboard.read(); },
      clear: clipboard.clear,
    });
    clipboard.put(PRIVATE);
    guard.copied();
    await seconds(30);
    clipboard.put({ "text/plain": "the next private line" });
    guard.copied();
    answer();
    await seconds(1);
    expect(guard.owes()).toBe(true);
    expect(clipboard.text()).toBe("the next private line");
    await seconds(30);
    expect(clipboard.text()).toBe("");
  });

  it("is cleared although another program holds the clipboard open for a moment, at either end", async () => {
    clipboard.put(null);
    guard.copied();
    await vi.advanceTimersByTimeAsync(300);
    clipboard.put(PRIVATE);
    await seconds(29);
    clipboard.put(null);
    await seconds(1);
    clipboard.put(PRIVATE);
    await seconds(5);
    expect(clipboard.text()).toBe("");
  });

  // Windows does not say that another program holds the clipboard: it answers with an empty text, and a clearing does nothing.
  it.each(["when it is due", "while it is being cleared"])("is cleared although the clipboard seems to be empty for a moment %s", async (when) => {
    const empty = { "text/plain": "" };
    clipboard.put(PRIVATE);
    if (when === "while it is being cleared") {
      clipboard.clear.mockImplementationOnce(() => clipboard.put(empty));
    }
    guard.copied();
    await seconds(29);
    if (when === "when it is due") clipboard.put(empty);
    await vi.advanceTimersByTimeAsync(1_400);
    clipboard.put(PRIVATE);
    await seconds(5);
    expect(clipboard.text()).toBe("");
    expect(clipboard.clear).toHaveBeenCalledTimes(when === "when it is due" ? 1 : 2);
    expect(guard.owes()).toBe(false);
  });

  it("is promised to go only when it was recognised", async () => {
    const answers: boolean[] = [];
    const copy = () => void guard.copied().then((recognised) => answers.push(recognised));
    clipboard.put(PRIVATE);
    copy();
    await seconds(1);
    clipboard.put(null); // held by another program for longer than the page can wait for an answer
    copy();
    await seconds(5);
    guard = createPrivClipboard({ read: () => new Promise(() => {}), clear: clipboard.clear });
    copy();
    await seconds(5);
    expect(answers).toEqual([true, false, false]);
  });

  it("is recognised although the clipboard is still empty at the first look", async () => {
    guard.copied();
    await vi.advanceTimersByTimeAsync(400);
    clipboard.put(PRIVATE);
    await seconds(30);
    expect(clipboard.text()).toBe("");
    expect(clipboard.clear).toHaveBeenCalledOnce();
  });

  it("is cleared at once when the program ends, also right after the copy", async () => {
    clipboard.put(PRIVATE);
    guard.copied();
    const done = guard.settle();
    await seconds(1);
    await done;
    expect(clipboard.text()).toBe("");
    expect(guard.owes()).toBe(false);
  });

  it("does not hold up an end that owes nothing", async () => {
    clipboard.put({ "text/plain": "an address from a browser" });
    expect(guard.owes()).toBe(false);
    await guard.settle();
    expect(clipboard.text()).toBe("an address from a browser");
  });

  it("is cleared by the next try when clearing fails", async () => {
    clipboard.put(PRIVATE);
    clipboard.clear.mockImplementationOnce(() => {
      throw new Error("the clipboard is in use");
    });
    guard.copied();
    await seconds(35);
    expect(clipboard.text()).toBe("");
  });

  it("lets the program end when the clipboard cannot be read at all", async () => {
    clipboard.put(null);
    guard.copied();
    const done = guard.settle();
    await seconds(5);
    await expect(done).resolves.toBeUndefined();
    expect(clipboard.clear).not.toHaveBeenCalled();
  });

  it.each(["from the start", "once the text was recognised"])("lets the program end when the clipboard stops answering %s", async (since) => {
    let answers = since !== "from the start";
    guard = createPrivClipboard({ read: () => (answers ? clipboard.read() : new Promise(() => {})), clear: clipboard.clear });
    clipboard.put(PRIVATE);
    const recognised = guard.copied();
    await seconds(5);
    expect(await recognised).toBe(answers);
    answers = false;
    const ended = vi.fn();
    void guard.settle().then(ended);
    await seconds(5);
    expect(ended).toHaveBeenCalledOnce();
  });
});
