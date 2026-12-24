import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { claimDataFolder, dataFolderInUse } from "./singleInstance.js";

describe("whether a running Nexus holds the data folder", () => {
  let folder: string;
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "nexus-instance-"));
  });
  afterEach(() => {
    rmSync(folder, { recursive: true, force: true });
  });

  it("is no for a folder without a mark, on every system", () => {
    expect(dataFolderInUse(folder, "win32")).toBe(false);
    expect(dataFolderInUse(folder, "linux")).toBe(false);
  });

  it("is yes on Windows while the lock file stands", () => {
    writeFileSync(join(folder, "lockfile"), "");
    expect(dataFolderInUse(folder, "win32")).toBe(true);
  });

  // Creating a link needs a privilege on Windows, where none is ever made.
  it.skipIf(process.platform === "win32")("is yes on Linux while the process of the mark runs, whatever the computer is called by now", () => {
    const mark = join(folder, "SingletonLock");
    for (const [link, inUse] of [
      [`${hostname()}-${String(process.pid)}`, true],
      [`an-earlier-name-${String(process.pid)}`, true],
      [`${hostname()}-999999999`, false],
    ] as const) {
      symlinkSync(link, mark);
      expect(dataFolderInUse(folder, "linux"), link).toBe(inUse);
      rmSync(mark);
    }
  });
});

describe("what a start does with the data folder", () => {
  /** Claims a folder whose lock and mark answer as given, one answer a call and the last one from then on. A request takes `takes` milliseconds. */
  function claim(locks: boolean[], marks: boolean[], takes = 5): { claim: string; waited: number; requests: number } {
    const next = (answers: boolean[]): boolean => (answers.length > 1 ? answers.shift() : answers[0]) ?? false;
    let time = 0;
    let waited = 0;
    let requests = 0;
    const result = claimDataFolder({
      request: () => {
        requests += 1;
        time += takes;
        return next(locks);
      },
      inUse: () => next(marks),
      now: () => time,
      sleep: (ms) => {
        time += ms;
        waited += ms;
      },
    });
    return { claim: result, waited, requests };
  }

  it("takes a free folder at once", () => {
    expect(claim([true], [true])).toEqual({ claim: "mine", waited: 0, requests: 1 });
  });

  it("leaves it to the Nexus that runs on", () => {
    expect(claim([false], [true])).toMatchObject({ claim: "taken", requests: 1 });
  });

  it("takes it from a Nexus that was just closing", () => {
    expect(claim([false, true], [true, true, false])).toMatchObject({ claim: "mine", waited: 200 });
  });

  it("goes on without the lock where none can be made", () => {
    expect(claim([false], [false])).toEqual({ claim: "unlocked", waited: 0, requests: 2 });
  });

  it("leaves it to another start that was quicker to take it", () => {
    expect(claim([false], [false, true])).toMatchObject({ claim: "taken", requests: 2 });
  });

  it("says so when nobody answered, as when another computer holds the folder", () => {
    expect(claim([false], [true], 5_000)).toEqual({ claim: "unanswered", waited: 0, requests: 1 });
  });
});
