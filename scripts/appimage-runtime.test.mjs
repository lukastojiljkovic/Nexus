import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { assertAppImage, withoutLibraries } from "../apps/desktop/scripts/appimage-tools.mjs";
import { readSupplement, supplementEntries } from "../apps/desktop/scripts/third-party.mjs";

/**
 * The AppImage starts with a program that is not Nexus's: AppImage's type2-runtime,
 * linked statically with libfuse (LGPL-2.1) and five permissively licensed
 * libraries. Its notice travels in every package and its sources with the release.
 */
const ROOT = join(import.meta.dirname, "..");
const DESKTOP = join(ROOT, "apps", "desktop");
const pins = JSON.parse(readFileSync(join(DESKTOP, "build", "appimage-runtime-sources.json"), "utf8"));
const root = mkdtempSync(join(tmpdir(), "nx-appimage-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("the AppImage's start program", () => {
  const supplement = readSupplement();
  const [entry] = supplementEntries(supplement, "parts").filter(({ id }) => id === "part:appimage-runtime");

  it("is the runtime release the packager's toolset holds", () => {
    const config = readFileSync(join(DESKTOP, "electron-builder.yml"), "utf8");
    expect(/^ {2}appimage: "([^"]+)"$/m.exec(config)?.[1]).toBe(pins.toolset);
    const fromBuilder = createRequire(createRequire(join(DESKTOP, "package.json")).resolve("electron-builder/package.json"));
    const { appimageChecksums } = fromBuilder("app-builder-lib/out/toolsets/linux.js");
    expect(Object.keys(appimageChecksums[pins.toolset])).toEqual([`appimage-tools-runtime-${pins.runtime.release}.tar.gz`]);
    expect(entry.version).toBe(pins.runtime.release);
  });

  it("has a notice with every library linked into it, each with its licence, and the LGPL-2.1", () => {
    expect(entry.licence).toBe("MIT AND LGPL-2.1-only AND others");
    for (const library of ["libfuse 3.15.0 (LGPL-2.1", "squashfuse 0.5.2 (BSD-2-Clause)", "musl 1.2.5 (MIT)", "zstd 1.5.6 (BSD-3-Clause)", "zlib 1.3.1 (Zlib)", "mimalloc 2.1.7 (MIT)"]) {
      expect(entry.notice).toContain(library);
    }
    for (const holder of [
      "Copyright (c) 2004-23 probonopd",
      "The full terms of the LGPL can be found in the LGPL2.txt file",
      "Version 2.1, February 1999",
      "Copyright (c) 2012 Dave Vasilevsky",
      "Copyright © 2005-2020 Rich Felker",
      "Copyright (c) Meta Platforms, Inc. and affiliates",
      "Jean-loup Gailly and Mark Adler",
      "Copyright (c) 2018-2021 Microsoft Corporation, Daan Leijen",
      // The AppRun script inside the AppImage is electron-builder's own text.
      "Copyright (c) 2015 Loopline Systems",
    ]) {
      expect(entry.notice).toContain(holder);
    }
  });

  it("says where its sources are, and which bytes a relinked runtime takes the place of", () => {
    // The only library in it whose licence asks for its source, and what links it.
    expect([...pins.files, ...pins.recipes].map((source) => source.component)).toEqual(["libfuse", "type2-runtime"]);
    for (const { file } of [...pins.files, ...pins.recipes]) expect(entry.notice).toContain(file);
    expect(entry.notice).toContain(`release ${pins.runtime.release}, unmodified`);
    expect(entry.notice).toContain(`first ${String(pins.runtime.size)} bytes`);
  });

  // electron-builder copies the toolset's lib/x64 into the AppImage: libappindicator, libindicator,
  // libnotify, libgconf, libXss and libXtst, most of them copyleft and none of them used by name.
  it("is packaged with a toolset that holds no library for the app", () => {
    for (const file of ["mksquashfs", "runtimes/runtime-x64", "linux/x64/mksquashfs", "linux/x64/lib/libz.so.1", "lib/x64/libnotify.so.4"]) {
      mkdirSync(dirname(join(root, "toolset", file)), { recursive: true });
      writeFileSync(join(root, "toolset", file), file);
    }
    const out = join(root, "out");
    mkdirSync(join(out, "lib", "x64"), { recursive: true });
    writeFileSync(join(out, "lib", "x64", "left-from-an-earlier-build.so"), "");
    withoutLibraries(join(root, "toolset"), out);
    // The folder itself has to be there: electron-builder checks for it.
    expect(readdirSync(join(out, "lib", "x64"))).toEqual([]);
    for (const kept of ["mksquashfs", "runtimes/runtime-x64", "linux/x64/mksquashfs", "linux/x64/lib/libz.so.1"]) {
      expect(existsSync(join(out, kept)), kept).toBe(true);
    }
    const dist = readFileSync(join(DESKTOP, "scripts", "dist.mjs"), "utf8");
    expect(dist.indexOf("process.env.APPIMAGE_TOOLS_PATH = await appImageToolsPath()")).toBeGreaterThan(-1);
    expect(dist.indexOf("process.env.APPIMAGE_TOOLS_PATH = ")).toBeLessThan(dist.indexOf("electronBuilderCli,"));
  });

  describe("is read back from the AppImage that was built", () => {
    const runtime = Buffer.from("the start program");
    const own = { release: "1", size: runtime.length, sha256: createHash("sha256").update(runtime).digest("hex") };
    const built = (name, bytes) => {
      const file = join(root, name);
      writeFileSync(file, bytes);
      return file;
    };

    it("and passes when the file starts with the pinned runtime and carries no library in usr/lib", () => {
      const file = built("good.AppImage", Buffer.concat([runtime, Buffer.from("the app")]));
      expect(() => assertAppImage({ file, runtime: own, libraries: () => [] })).not.toThrow();
    });

    it("and fails when it starts with other bytes", () => {
      const file = built("other.AppImage", Buffer.concat([Buffer.from("another program!!"), Buffer.from("the app")]));
      expect(() => assertAppImage({ file, runtime: own, libraries: () => [] })).toThrow(/does not start with type2-runtime 1/);
    });

    it("and fails when it is shorter than the runtime", () => {
      const file = built("short.AppImage", runtime.subarray(0, 5));
      expect(() => assertAppImage({ file, runtime: own, libraries: () => [] })).toThrow(/does not start with type2-runtime 1/);
    });

    it("and fails when a library lies in usr/lib", () => {
      const file = built("libs.AppImage", Buffer.concat([runtime, Buffer.from("the app")]));
      expect(() => assertAppImage({ file, runtime: own, libraries: () => ["usr/lib/libnotify.so.4"] })).toThrow(/libnotify\.so\.4/);
    });

    it("by the script that builds it", () => {
      const dist = readFileSync(join(DESKTOP, "scripts", "dist.mjs"), "utf8");
      expect(dist).toMatch(/if \(process\.platform === "linux"\) assertBuiltAppImage\(\);/);
    });
  });
});
