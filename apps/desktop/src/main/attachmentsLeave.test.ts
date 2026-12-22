import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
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
    await openExternally(paths, keys, folder, { fileName, sha256 });
    expect(openPath.mock.calls.map(([path]) => basename(path))).toEqual([expected]);
    expect(readdirSync(folder)).toEqual([expected]);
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
