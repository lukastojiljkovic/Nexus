import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EDITOR_FLUSH_GRACE_MS, RECORDING_SAVE_GRACE_MS } from "../../shared/ipc.js";
import {
  answerEditorFlushRequests,
  flushBeforeExit,
  flushOpenEditors,
  recordingRuns,
  registerOpenEditor,
  registerOpenRecording,
} from "./openEditors.js";

/**
 * Every exit waits for the editors it is about to tear down (DC-149). Two things
 * are pinned here: what `flushOpenEditors` promises an exit — it answers when
 * every write has, never later than the grace, and never with a failure — and,
 * at the bottom, that no write-behind editor can exist without registering.
 */

/** A promise the test settles by hand. */
function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** Whether the promise has settled yet, read without waiting on it. */
function watch(promise: Promise<void>): { settled: () => boolean } {
  let done = false;
  void promise.then(() => {
    done = true;
  });
  return { settled: () => done };
}

describe("flushOpenEditors", () => {
  let unregister: (() => void)[];

  /** Registers for the length of one test, whatever it does. */
  const register = (flush: () => Promise<void>): void => {
    unregister.push(registerOpenEditor(flush));
  };

  beforeEach(() => {
    vi.useFakeTimers();
    unregister = [];
  });

  afterEach(() => {
    unregister.forEach((remove) => remove());
    vi.useRealTimers();
  });

  it("calls every registered flush", async () => {
    const calls: string[] = [];
    register(async () => void calls.push("a"));
    register(async () => void calls.push("b"));
    await flushOpenEditors();
    expect(calls.sort()).toEqual(["a", "b"]);
  });

  it("resolves only once every write has answered", async () => {
    const first = deferred();
    const second = deferred();
    register(() => first.promise);
    register(() => second.promise);
    const flushed = watch(flushOpenEditors());
    first.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(flushed.settled()).toBe(false);
    second.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(flushed.settled()).toBe(true);
    // The answer beat the grace, so nothing is left armed.
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not reject for a flush that rejects, or one that throws before it returns", async () => {
    const calls: string[] = [];
    register(() => Promise.reject(new Error("the write failed")));
    register(() => {
      throw new Error("no editor left to read");
    });
    register(async () => void calls.push("still ran"));
    await expect(flushOpenEditors()).resolves.toBeUndefined();
    expect(calls).toEqual(["still ran"]);
  });

  it("does not call a flush that was unregistered", async () => {
    const flush = vi.fn(async () => undefined);
    const remove = registerOpenEditor(flush);
    remove();
    await flushOpenEditors();
    expect(flush).not.toHaveBeenCalled();
  });

  it("gives up at the grace, and not a millisecond before, on a write that never answers", async () => {
    register(() => new Promise<void>(() => undefined));
    const flushed = watch(flushOpenEditors());
    await vi.advanceTimersByTimeAsync(EDITOR_FLUSH_GRACE_MS - 1);
    expect(flushed.settled()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(flushed.settled()).toBe(true);
  });

  it("resolves at once, with no timer armed, when no editor is open", async () => {
    const flushed = watch(flushOpenEditors());
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(flushed.settled()).toBe(true);
  });
});

/**
 * A recording is the one thing an exit has to END before it can be kept, so only
 * an exit that closes the database may ask for it: locking the private notes
 * goes through `flushOpenEditors` too, and the recording runs on through that.
 */
describe("an open recording", () => {
  let unregister: (() => void)[];

  /** Registers a recording for the length of one test; `keep` counts its calls. */
  const record = (running: boolean, stored: Promise<void> = Promise.resolve()) => {
    const keep = vi.fn(() => stored);
    unregister.push(registerOpenRecording({ running: () => running, keep }));
    return keep;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    unregister = [];
  });

  afterEach(() => {
    unregister.forEach((remove) => remove());
    vi.useRealTimers();
  });

  it("is ended and kept before the app locks or closes", async () => {
    const stored = deferred();
    const keep = record(true, stored.promise);
    const exit = watch(flushBeforeExit());
    // A long recording takes longer to store than an editor's last edit.
    await vi.advanceTimersByTimeAsync(EDITOR_FLUSH_GRACE_MS * 2);
    expect(keep).toHaveBeenCalledOnce();
    expect(exit.settled()).toBe(false);
    stored.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(exit.settled()).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("is stored before the editors are asked, so what is typed meanwhile is written too", async () => {
    const stored = deferred();
    record(true, stored.promise);
    let typed = "before";
    const written: string[] = [];
    unregister.push(registerOpenEditor(async () => void written.push(typed)));
    const exit = watch(flushBeforeExit());
    await vi.advanceTimersByTimeAsync(EDITOR_FLUSH_GRACE_MS * 2);
    typed = "while it was stored";
    stored.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(written.at(-1)).toBe("while it was stored");
    expect(exit.settled()).toBe(true);
  });

  it("runs on when only the private notes lock", async () => {
    const keep = record(true);
    await flushOpenEditors();
    expect(keep).not.toHaveBeenCalled();
  });

  it("does not hold a lock back for ever when it cannot be stored", async () => {
    record(true, new Promise<void>(() => undefined));
    const exit = watch(flushBeforeExit());
    await vi.advanceTimersByTimeAsync(RECORDING_SAVE_GRACE_MS - 1);
    expect(exit.settled()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(exit.settled()).toBe(true);
  });

  it("counts as activity while it runs, and not while it is paused or over", () => {
    expect(recordingRuns()).toBe(false);
    record(false);
    expect(recordingRuns()).toBe(false);
    record(true);
    expect(recordingRuns()).toBe(true);
    unregister.pop()?.();
    expect(recordingRuns()).toBe(false);
  });
});

describe("answerEditorFlushRequests", () => {
  let request: (requestId: number, closing: boolean) => void;
  let answered: (number | string)[];
  let unsubscribed: boolean;

  beforeEach(() => {
    vi.useFakeTimers();
    answered = [];
    unsubscribed = false;
    vi.stubGlobal("window", {
      nexus: {
        onEditorsFlushRequested: (listener: (requestId: number, closing: boolean) => void) => {
          request = listener;
          return () => {
            unsubscribed = true;
          };
        },
        editorsFlushed: async (requestId: number, saving: boolean) => {
          answered.push(saving ? `${requestId} is still being saved` : requestId);
        },
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("answers a request with its own id once the open editors have written", async () => {
    const write = deferred();
    const remove = registerOpenEditor(() => write.promise);
    answerEditorFlushRequests();
    request(7, false);
    await vi.advanceTimersByTimeAsync(0);
    expect(answered).toEqual([]);
    write.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(answered).toEqual([7]);
    remove();
  });

  it("asks a closing window to wait for a recording, and says when it is stored", async () => {
    const stored = deferred();
    const remove = registerOpenRecording({ running: () => false, keep: () => stored.promise });
    answerEditorFlushRequests();
    request(8, true);
    await vi.advanceTimersByTimeAsync(EDITOR_FLUSH_GRACE_MS);
    expect(answered).toEqual(["8 is still being saved"]);
    stored.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(answered).toEqual(["8 is still being saved", 8]);
    remove();
  });

  it("lets a recording run when the window stays open", async () => {
    const keep = vi.fn(async () => undefined);
    const remove = registerOpenRecording({ running: () => true, keep });
    answerEditorFlushRequests();
    request(9, false);
    await vi.advanceTimersByTimeAsync(0);
    expect(answered).toEqual([9]);
    expect(keep).not.toHaveBeenCalled();
    remove();
  });

  it("does not ask a closing window to wait when there is no recording", async () => {
    answerEditorFlushRequests();
    request(10, true);
    await vi.advanceTimersByTimeAsync(0);
    expect(answered).toEqual([10]);
  });

  it("hands back the unsubscribe", () => {
    answerEditorFlushRequests()();
    expect(unsubscribed).toBe(true);
  });
});

/**
 * The executable form of DC-149. A registry an editor can forget to join is a
 * list somebody has to remember, and the editor that forgets is the one whose
 * last edit an exit loses — with nothing red anywhere, because the editor works,
 * typechecks and passes its own tests. So the rule is stated where it can be
 * checked: a module that constructs a write-behind — `OwedWrites` or
 * `CanvasAutosave` — must also register what it owes, and one that constructs a
 * `MediaRecorder`, whose sound is only in the page's memory until it is saved,
 * must register the recording.
 */
describe("write-behind editors", () => {
  const SOURCES = join(dirname(fileURLToPath(import.meta.url)), "../..");
  const REGISTERED_BY = new Map([
    ["OwedWrites", "registerOpenEditor"],
    ["CanvasAutosave", "registerOpenEditor"],
    ["MediaRecorder", "registerOpenRecording"],
  ]);

  /**
   * Every source of the renderer and of the modules that is not a test, read as
   * an AST so that a comment naming one of the classes is not taken for a
   * construction.
   */
  function scan(): { constructs: { file: string; write: string }[]; registers: Set<string> } {
    const constructs: { file: string; write: string }[] = [];
    const registers = new Set<string>();
    const files = ["renderer", "modules"]
      .flatMap((root) =>
        readdirSync(join(SOURCES, root), { recursive: true, encoding: "utf8" }).map((name) =>
          join(root, name),
        ),
      )
      .filter((name) => /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name))
      .sort();
    for (const name of files) {
      const kind = name.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
      const file = ts.createSourceFile(
        name,
        readFileSync(join(SOURCES, name), "utf8"),
        ts.ScriptTarget.Latest,
        true,
        kind,
      );
      const visit = (node: ts.Node): void => {
        if (
          ts.isNewExpression(node) &&
          ts.isIdentifier(node.expression) &&
          REGISTERED_BY.has(node.expression.text)
        ) {
          constructs.push({ file: name, write: node.expression.text });
        }
        if (
          ts.isCallExpression(node) &&
          ts.isIdentifier(node.expression) &&
          [...REGISTERED_BY.values()].includes(node.expression.text)
        ) {
          registers.add(`${name} ${node.expression.text}`);
        }
        ts.forEachChild(node, visit);
      };
      visit(file);
    }
    return { constructs, registers };
  }

  it("finds the editors it is written about", () => {
    // „Found nothing" must not be able to pass: the editors that exist today are
    // NoteEditor, PrivNoteEditor and CanvasPage, and the recorder is one module.
    const found = scan().constructs.map(({ write }) => write);
    expect(found.filter((write) => write !== "MediaRecorder").length).toBeGreaterThanOrEqual(3);
    expect(found).toContain("MediaRecorder");
  });

  it("registers every one it finds with the open-editor registry", () => {
    const { constructs, registers } = scan();
    const unregistered = constructs
      .filter(({ file, write }) => !registers.has(`${file} ${REGISTERED_BY.get(write)}`))
      .map(({ file, write }) => `${file} constructs ${write} and never registers`);
    expect(unregistered).toEqual([]);
  });
});
