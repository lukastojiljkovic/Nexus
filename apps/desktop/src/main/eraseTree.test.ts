import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import type * as Fs from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eraseTree } from "./eraseTree.js";

/** While `held`, nothing is removed: every path that would have been is noted instead, with the call it was given to. */
const removal = vi.hoisted(() => ({ held: false, asked: [] as [call: string, path: string][] }));
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof Fs>();
  const noted = (call: "rmSync" | "rmdirSync" | "unlinkSync") =>
    (path: string, ...rest: never[]) => {
      if (!removal.held) return (fs[call] as (...args: unknown[]) => void)(path, ...rest);
      removal.asked.push([call, path]);
      // As Electron's Node does on Windows for a folder with a read-only file in it.
      if (call === "rmSync") throw Object.assign(new Error("not permitted"), { code: "EPERM" });
    };
  return { ...fs, rmSync: noted("rmSync"), rmdirSync: noted("rmdirSync"), unlinkSync: noted("unlinkSync") };
});

const windows = process.platform === "win32";

/** On Windows a junction, which needs no privilege, and a symbolic link elsewhere. */
const linkFolder = (target: string, link: string): void => { symlinkSync(target, link, "junction"); };

describe("eraseTree", () => {
  let dir: string;
  let copies: string;
  /** Files of the user beside `copies`, which must stand whatever is erased. */
  let mine: string[];

  beforeEach(() => {
    dir = realpathSync.native(mkdtempSync(join(tmpdir(), "nexus-erase-")));
    copies = join(dir, "copies");
    for (const name of ["one", "two"]) {
      mkdirSync(join(copies, name), { recursive: true });
      writeFileSync(join(copies, name, "note.txt"), "plaintext", { mode: 0o444 });
    }
    mkdirSync(join(dir, "mine", "deep"), { recursive: true });
    mine = [join(dir, "mine", "a.txt"), join(dir, "mine", "deep", "b.txt")];
    for (const file of mine) writeFileSync(file, "mine");
  });

  afterEach(() => {
    removal.held = false;
    removal.asked = [];
    rmSync(dir, { recursive: true, force: true });
  });

  it("removes a folder with everything in it, read-only files too", () => {
    eraseTree(copies);
    expect(existsSync(copies)).toBe(false);
  });

  it("removes what stands in a folder that is read-only itself", () => {
    chmodSync(join(copies, "one"), 0o555);
    eraseTree(copies);
    expect(existsSync(copies)).toBe(false);
  });

  it("has nothing to do where there is no folder", () => {
    expect(() => { eraseTree(join(dir, "none")); }).not.toThrow();
  });

  /** What another program can leave beside a copy: an archive that is unpacked there brings its links along. */
  const LINKS: Record<string, () => void> = {
    "a link to a folder": () => { linkFolder(join(dir, "mine"), join(copies, "one", "more")); },
    "a link upwards": () => { linkFolder(join("..", ".."), join(copies, "one", "more")); },
    "a link upwards in a folder that is read-only": () => {
      linkFolder(join("..", ".."), join(copies, "one", "more"));
      chmodSync(join(copies, "one"), 0o555);
    },
    "a link that leads nowhere": () => { linkFolder(join(dir, "none"), join(copies, "one", "more")); },
    ...(windows
      ? {}
      : { "a link to a file": () => { symlinkSync(mine[0] ?? "", join(copies, "one", "more")); } }),
  };

  describe.each(Object.entries(LINKS))("with %s in it", (_name, make) => {
    it("asks for nothing behind the link", () => {
      make();
      removal.held = true;
      eraseTree(copies);
      expect(removal.asked.length).toBeGreaterThan(0);
      const inside = (path: string): boolean => {
        const from = relative(dir, realpathSync.native(dirname(path)));
        return from === "" ? path === copies : from.split(sep)[0] === "copies";
      };
      expect(removal.asked.filter(([, path]) => !inside(path))).toEqual([]);
      // The system's own call goes through a junction, so a tree like this one is never given to it on Windows.
      if (windows) expect(removal.asked.filter(([call]) => call === "rmSync")).toEqual([]);
    });

    it("removes the link and the folder, and what the link led to stands", () => {
      make();
      eraseTree(copies);
      expect(existsSync(copies)).toBe(false);
      expect(mine.filter((file) => !existsSync(file))).toEqual([]);
    });
  });

  it("removes a link it is given itself, and not what is behind it", () => {
    const link = join(dir, "link");
    linkFolder(join(dir, "mine"), link);
    eraseTree(link);
    expect(existsSync(link)).toBe(false);
    expect(mine.filter((file) => !existsSync(file))).toEqual([]);
  });
});
