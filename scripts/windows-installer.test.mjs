import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { readSupplement, supplementEntries } from "../apps/desktop/scripts/third-party.mjs";

/**
 * The Windows installer is a program of its own: NSIS, electron-builder's script and
 * six plug-ins, two of them under the LGPL. No npm package names any of it, so its
 * notice is a record and the sources of the two go with the release.
 */
const DESKTOP = join(import.meta.dirname, "..", "apps", "desktop");
const pins = JSON.parse(readFileSync(join(DESKTOP, "build", "nsis-sources.json"), "utf8"));
const [entry] = supplementEntries(readSupplement(), "parts").filter(({ id }) => id === "part:windows-installer");

describe("the Windows installer's own program", () => {
  it("is made with the NSIS and the plug-ins the notice was read from", () => {
    const fromBuilder = createRequire(createRequire(join(DESKTOP, "package.json")).resolve("electron-builder/package.json"));
    const toolsets = readFileSync(fromBuilder.resolve("app-builder-lib/out/toolsets/windows.js"), "utf8");
    for (const { archive, sha256 } of pins.toolset) expect(toolsets).toContain(`"${archive}", "${sha256}"`);
    // Another NSIS or other plug-ins would be chosen here.
    const config = readFileSync(join(DESKTOP, "electron-builder.yml"), "utf8");
    expect(config).not.toMatch(/^ {2}nsis: "/m);
    expect(config).not.toMatch(/customNsis|useZip/);
  });

  it("has a notice with each program in it and its licence", () => {
    expect(entry.version).toBe("3.0.4.1");
    expect(entry.licence).toBe("Zlib AND LGPL-2.1-or-later AND others");
    for (const part of ["System, nsDialogs and nsExec", "UAC 0.2.4c (zlib/libpng)", "WinShell (freeware)", "StdUtils 1.14 (LGPL-2.1 or later)", "nsis7z 19.00 (LGPL-2.1 or later", "elevate.exe (MIT)"]) {
      expect(entry.notice).toContain(part);
    }
    for (const text of [
      "Copyright (C) 1999-2018 Contributors",
      "ZLIB/LIBPNG LICENSE",
      "StdUtils plug-in LGPL Clarification",
      "7-Zip Copyright (C) 1999-2019 Igor Pavlov",
      // The unRAR code's own condition, which has to be stated wherever it ships.
      "not be used to develop a RAR (WinRAR) compatible archiver",
      "Copyright (c) 2015-2016, Apple Inc",
      "Copyright (C) 2007 Johannes Passing",
      "Copyright (c) 2015 Loopline Systems",
      "Version 2.1, February 1999",
    ]) {
      expect(entry.notice).toContain(text);
    }
  });

  it("says where the sources of its LGPL plug-ins are", () => {
    expect(pins.files.map(({ component }) => component)).toEqual(["nsis7z", "7-Zip", "StdUtils"]);
    for (const { file } of pins.files) expect(entry.notice).toContain(file);
  });
});
