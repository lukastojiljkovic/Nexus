import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PRIV_MOVED_EVENT, crossPrivateLine } from "./privEvents.js";

describe("crossPrivateLine", () => {
  let asked: number;

  beforeEach(() => {
    asked = 0;
    const page = new EventTarget();
    page.addEventListener(PRIV_MOVED_EVENT, () => (asked += 1));
    vi.stubGlobal("window", page);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("hands back what the move answered, and says so only once it has", async () => {
    let answer!: (result: { ok: true }) => void;
    const crossing = crossPrivateLine(new Promise<{ ok: true }>((resolve) => (answer = resolve)));
    await Promise.resolve();
    expect(asked).toBe(0);

    answer({ ok: true });

    expect(await crossing).toEqual({ ok: true });
    expect(asked).toBe(1);
  });

  it("says so after a move that failed as well, and still fails", async () => {
    await expect(crossPrivateLine(Promise.reject(new Error("The disk is full.")))).rejects.toThrow("The disk is full.");
    expect(asked).toBe(1);
  });
});

it("is how every page moves a note", () => {
  const moves = readdirSync(import.meta.dirname, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.tsx?$/.test(file) && !file.endsWith(".test.ts"))
    .flatMap((file) => readFileSync(join(import.meta.dirname, file), "utf8").match(/\S*\.privMove(In|Out)\(/g) ?? []);

  expect(moves.sort()).toEqual([
    "crossPrivateLine(window.nexus.privMoveIn(",
    "crossPrivateLine(window.nexus.privMoveOut(",
  ]);
});
