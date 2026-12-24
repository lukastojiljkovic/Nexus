import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { showOpenDialog, showSaveDialog } = vi.hoisted(() => ({
  showOpenDialog: vi.fn(),
  showSaveDialog: vi.fn(async (_options: { defaultPath: string }) => ({ canceled: true, filePath: "" })),
}));
vi.mock("electron", () => ({
  BrowserWindow: { getAllWindows: () => [], getFocusedWindow: () => null },
  dialog: { showOpenDialog, showSaveDialog },
}));

import { ModuleHost } from "../../../main/moduleIpc.js";
import { register } from "./register.js";

/** Bytes no sniffer rule knows, as a program's are. */
const PROGRAM = new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03]);
const PDF = new TextEncoder().encode("%PDF-1.7\n");

const host = new ModuleHost({
  assertTrustedSender: () => undefined,
  database: () => {
    throw new Error("The workshop never opens the database.");
  },
  notify: () => undefined,
  schedule: () => () => undefined,
  now: () => 0,
});
register(host, async () => null);

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "nexus-workshop-files-"));
  showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [folder] });
  showSaveDialog.mockClear();
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

it("writes a batch under names whose type is the bytes' own", async () => {
  const answer = await host.dispatch("workshop:saveBatch", {}, {
    files: [
      { name: "Ugovor.exe.pdf", bytes: PROGRAM },
      { name: "a.exe..txt", bytes: PROGRAM },
      { name: "b.exe::$DATA.pdf", bytes: PROGRAM },
      { name: "c.exe:x.pdf", bytes: PDF },
      { name: "strana.1.png", bytes: PDF },
      { name: "strana.1.png", bytes: PDF },
      { name: ".", bytes: PDF },
    ],
  });
  const names = ["Ugovor_exe", "a_exe", "b_exe_$DATA", "c.exe_x.pdf", "strana.1.pdf", "strana.1 (2).pdf", "workshop.pdf"];
  expect(answer).toMatchObject({ canceled: false, writtenNames: names });
  expect(readdirSync(folder).sort()).toEqual([...names].sort());
});

it("offers one file under a name whose type is the bytes' own", async () => {
  await host.dispatch("workshop:saveFile", {}, { suggestedName: "Ugovor.exe.pdf", bytes: PROGRAM });
  expect(showSaveDialog.mock.calls).toEqual([[{ defaultPath: "Ugovor_exe" }]]);
});
