import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deriveBlobKeys } from "@nexus/core/auth";

const { openPath, showSaveDialog } = vi.hoisted(() => ({
  openPath: vi.fn(async (_path: string) => ""),
  showSaveDialog: vi.fn(async (_options: { defaultPath: string }) => ({ canceled: true, filePath: "" })),
}));
vi.mock("electron", () => ({ dialog: { showSaveDialog }, protocol: {}, shell: { openPath } }));

import { blobStorePaths, openExternally, saveAttachmentAs, saveBlob } from "./attachments.js";

/**
 * The two ways an attachment leaves the app: handed to the system to open, and
 * saved where the user points. Both take the name it is listed under, which came
 * with the file or in an archive, and here the store and the disk are the real ones.
 */

/** Bytes no sniffer rule knows, as a program's are. */
const PROGRAM = new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03]);
const PDF = new TextEncoder().encode("%PDF-1.7\n");

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "nexus-attachments-"));
  vi.clearAllMocks();
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

async function stored(bytes: Uint8Array) {
  const paths = blobStorePaths(root);
  const keys = await deriveBlobKeys("ab".repeat(32));
  const { sha256 } = await saveBlob(paths, keys, bytes);
  return { paths, keys, sha256 };
}

const unlocked = (): boolean => true;

/** The paths the system was asked to open, in order. */
const opened = () => openPath.mock.calls.map(([path]) => path) as [string, ...string[]];

describe("openExternally", () => {
  it.each([
    ["Ugovor.exe.pdf", PROGRAM, "Ugovor_exe"],
    ["a.exe..txt", PROGRAM, "a_exe"],
    [".exe", PROGRAM, "_exe"],
    ["a.exe:x.pdf", PROGRAM, "a_exe_x"],
    ["Ugovor.exe.pdf", PDF, "Ugovor.exe.pdf"],
    ["a.exe:x.pdf", PDF, "a.exe_x.pdf"],
  ])("hands the system %j under a name its bytes earn", async (fileName, bytes, expected) => {
    const { paths, keys, sha256 } = await stored(bytes);
    const folder = join(root, "tmp-open");
    await openExternally(paths, keys, folder, { fileName, sha256 }, unlocked);
    const [path] = opened();
    expect(basename(path)).toBe(expected);
    expect(readdirSync(dirname(path))).toEqual([expected]);
  });

  it("opens a copy that a program cannot save its changes into", async () => {
    // The copy is erased when Nexus locks, and changes saved into it went with
    // it. A program that finds it read-only asks for another place instead.
    const { paths, keys, sha256 } = await stored(PDF);
    await openExternally(
      paths,
      keys,
      join(root, "tmp-open"),
      { fileName: "Obrazac.pdf", sha256 },
      unlocked,
    );
    const [path] = opened();
    expect(() => writeFileSync(path, "popunjeno")).toThrow(/EPERM|EACCES/);
    expect(readFileSync(path)).toEqual(Buffer.from(PDF));
  });

  it("opens a second file of the same name beside the first, not over it", async () => {
    const { paths, keys, sha256 } = await stored(PDF);
    const other = new TextEncoder().encode("%PDF-1.7\n%druga\n");
    const second = await saveBlob(paths, keys, other);
    const folder = join(root, "tmp-open");
    for (const content of [sha256, second.sha256, sha256]) {
      const file = { fileName: "Racun.pdf", sha256: content };
      await openExternally(paths, keys, folder, file, unlocked);
    }
    expect(opened().map((path) => basename(path))).toEqual(["Racun.pdf", "Racun.pdf", "Racun.pdf"]);
    expect(opened().map((path) => readFileSync(path, "utf8").includes("druga"))).toEqual([
      false,
      true,
      false,
    ]);
  });

  it.each([
    ["while the file is read from the store", 0],
    ["while its copy is written", 1],
  ])("leaves no copy behind when Nexus locks %s", async (_when, answersBefore) => {
    // The lock erases the copies there are, and this one would come after it.
    const { paths, keys, sha256 } = await stored(PDF);
    const folder = join(root, "tmp-open");
    let asked = 0;
    const opening = openExternally(
      paths,
      keys,
      folder,
      { fileName: "Racun.pdf", sha256 },
      () => asked++ < answersBefore,
    );
    await expect(opening).rejects.toThrow(/locked/);
    expect(openPath).not.toHaveBeenCalled();
    expect(existsSync(folder) ? readdirSync(folder) : []).toEqual([]);
  });
});

describe("saveAttachmentAs", () => {
  it.each([
    ["Ugovor.docx", "Ugovor.docx"],
    ["a.exe:x.pdf", "a.exe_x.pdf"],
    ["a.exe.", "a.exe"],
    ["Ugovor\u202efdp.exe", "Ugovorfdp.exe"],
  ])("offers %j as the name the file will have", async (fileName, expected) => {
    const { paths, keys, sha256 } = await stored(PROGRAM);
    await saveAttachmentAs(null, paths, keys, { fileName, sha256 });
    expect(showSaveDialog.mock.calls).toEqual([[{ defaultPath: expected }]]);
  });
});
