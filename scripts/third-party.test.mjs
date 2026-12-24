import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import {
  LICENCES_DIR,
  SOURCES_FILE,
  TARGETS,
  binaryParts,
  brokenEvidence,
  completeEntry,
  filePatterns,
  packs,
  readSupplement,
  supplementEntries,
  uncovered,
} from "../apps/desktop/scripts/third-party.mjs";

/**
 * The supplement of notices no package carries (`third-party.mjs`), and the
 * reading of electron-builder's `files` list that says which binaries, fonts and
 * WebAssembly modules reach a user.
 */

const ROOT = join(import.meta.dirname, "..");
const YML = readFileSync(join(ROOT, "apps", "desktop", "electron-builder.yml"), "utf8");
const [WINDOWS, LINUX, MACOS] = TARGETS;

const scratch = mkdtempSync(join(tmpdir(), "nexus-third-party-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const sha256 = (text) => createHash("sha256").update(text).digest("hex");

/** A supplement folder on disk: its texts, and the records that use them. */
function folder(name, { texts = {}, pins = {}, ...records }) {
  const dir = join(scratch, name, "licences");
  mkdirSync(dir, { recursive: true });
  for (const [file, text] of Object.entries(texts)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  const pinned = Object.fromEntries(
    Object.entries(texts).map(([file, text]) => [file, { from: `https://example.org/${file}`, sha256: sha256(text), ...pins[file] }]),
  );
  writeFileSync(
    join(dir, "third-party.json"),
    JSON.stringify({ texts: pinned, packages: [], parts: [], fonts: [], data: [], covered: [], own: {}, ...records }),
  );
  return dir;
}

const MIT_ZETA = { name: "zeta", licence: "MIT", texts: ["zeta.txt"] };

describe("readSupplement", () => {
  it("refuses a text that is not the one that was pinned", () => {
    const dir = folder("altered", { texts: { "zeta.txt": "MIT" }, pins: { "zeta.txt": { sha256: sha256("other") } }, packages: [MIT_ZETA] });
    expect(() => readSupplement(dir)).toThrow(/zeta\.txt is not the pinned text/);
  });

  it("refuses a record whose text nobody pinned, and a pinned text no record uses", () => {
    expect(() => readSupplement(folder("unpinned", { packages: [MIT_ZETA] }))).toThrow(/zeta\.txt/);
    expect(() => readSupplement(folder("unused", { texts: { "zeta.txt": "MIT" } }))).toThrow(/no record uses zeta\.txt/);
  });
});

describe("completeEntry", () => {
  const supplement = readSupplement(
    folder("complete", {
      texts: { "zeta.txt": "\uFEFFMIT\r\ntext\r\n", "scope.txt": "BSD" },
      packages: [MIT_ZETA, { name: "@scope/*", licence: "BSD-3-Clause", statement: "Ours.", texts: ["scope.txt"] }],
    }),
  );
  const bare = (name, licence) => ({ id: `npm:${name}@1.0.0`, name, version: "1.0.0", licence, notice: "", status: "declared-only", source: "package.json" });

  it("gives a package without a licence file its upstream's text, and says where the text is from", () => {
    expect(completeEntry(bare("zeta", "MIT"), supplement)).toEqual({
      ...bare("zeta", "MIT"),
      notice: "MIT\ntext",
      status: "upstream",
      source: "https://example.org/zeta.txt",
    });
  });

  it("fills a whole scope from one record, with the record's own words in front of the text", () => {
    expect(completeEntry(bare("@scope/part", "BSD-3-Clause"), supplement).notice).toBe("Ours.\n\nBSD");
    expect(completeEntry(bare("@scoped/part", "BSD-3-Clause"), supplement).status).toBe("declared-only");
  });

  it("leaves a package that ships its own licence file alone", () => {
    const own = { ...bare("zeta", "MIT"), notice: "its own", status: "file" };
    expect(completeEntry(own, supplement)).toBe(own);
  });

  it("refuses to put the text of one licence on a package that declares another", () => {
    expect(() => completeEntry(bare("zeta", "GPL-3.0"), supplement)).toThrow(/zeta@1\.0\.0 declares GPL-3\.0/);
  });
});

describe("the committed supplement", () => {
  const supplement = readSupplement();

  it("reproduces the licences of libvips and says where its sources are", () => {
    const [libvips] = supplementEntries(supplement, "parts").filter(({ id }) => id === "part:libvips");
    expect(libvips.licence).toBe("LGPL-3.0-or-later");
    // LGPL-3.0 section 4: that the library is used, that this licence covers it,
    // a copy of both licences, and the way to the source.
    expect(libvips.notice).toMatch(/^Nexus uses libvips/);
    expect(libvips.notice).toContain("GNU LESSER GENERAL PUBLIC LICENSE");
    expect(libvips.notice).toContain("GNU GENERAL PUBLIC LICENSE");
    // cairo's, which its table names and no other text gives.
    expect(libvips.notice).toMatch(/MOZILLA PUBLIC LICENSE\s+Version 1\.1/);
    expect(libvips.notice).toContain("https://github.com/libvips/libvips/releases/download/");
    // The credits the IJG and FreeType licences ask for.
    expect(libvips.notice).toContain("based in part on the work of the Independent JPEG Group");
    expect(libvips.notice).toContain("The FreeType Project (www.freetype.org)");
  });

  it("credits the data under Creative Commons licences with the licence's address and what was changed", () => {
    const data = supplementEntries(supplement, "data").filter(({ licence }) => licence.startsWith("CC-BY"));
    expect(data.map(({ id }) => id)).toEqual(["data:constellation-names-sr", "data:geonames", "data:iau", "data:nllb-languages"]);
    const addresses = {
      "CC-BY-4.0": "https://creativecommons.org/licenses/by/4.0/",
      "CC-BY-SA-4.0": "https://creativecommons.org/licenses/by-sa/4.0/",
    };
    for (const { id, licence, notice } of data) {
      expect(notice, id).toContain(addresses[licence]);
      expect(notice, id).toMatch(/Changes made: |the others are unchanged/);
    }
  });

  it("carries SOURCES.txt beside the texts as the pins produce it", () => {
    expect(readFileSync(join(LICENCES_DIR, SOURCES_FILE), "utf8")).toBe(supplement.sources);
  });
});

describe("what the installer carries of the packages", () => {
  const patterns = filePatterns(YML);
  const targets = (path) => TARGETS.filter((target) => packs(patterns, target, path)).map(({ os }) => os);

  it("keeps the engine's processor and Vulkan builds, and none of the CUDA ones", () => {
    const bin = (name, file) => `node_modules/@node-llama-cpp/${name}/bins/${name.replace("-ext", "")}/${file}`;
    expect(targets(bin("win-x64", "ggml-cpu-haswell.dll"))).toEqual(["win"]);
    expect(targets(bin("win-x64-vulkan", "ggml-vulkan.dll"))).toEqual(["win"]);
    expect(targets(bin("linux-x64-vulkan", "libggml-vulkan.so"))).toEqual(["linux"]);
    expect(targets(bin("mac-arm64-metal", "llama-addon.node"))).toEqual(["mac"]);
    expect(targets(bin("win-x64-cuda", "ggml-cuda.dll"))).toEqual([]);
    expect(targets(bin("win-x64-cuda-ext", "fallback/ggml-cuda.dll"))).toEqual([]);
    expect(targets(bin("linux-x64-cuda", "libggml-cuda.so"))).toEqual([]);
    expect(targets(bin("linux-x64-cuda-ext", "fallback/libggml-cuda.so"))).toEqual([]);
  });

  it("keeps ONNX Runtime and leaves out DirectML and its shader compiler, which nothing here uses", () => {
    const windows = (file) => `node_modules/onnxruntime-node/bin/napi-v6/win32/x64/${file}`;
    expect(targets(windows("onnxruntime.dll"))).toEqual(["win"]);
    expect(targets(windows("onnxruntime_binding.node"))).toEqual(["win"]);
    for (const file of ["DirectML.dll", "dxil.dll", "dxcompiler.dll"]) expect(targets(windows(file)), file).toEqual([]);
    expect(targets("node_modules/onnxruntime-node/bin/napi-v6/linux/x64/libonnxruntime.so.1")).toEqual(["linux"]);
    expect(targets("node_modules/onnxruntime-node/bin/napi-v6/darwin/arm64/libonnxruntime.1.30.0.dylib")).toEqual(["mac"]);
  });

  it("leaves Excalidraw's own copies of its fonts out: the build copies the ones the board uses into out/", () => {
    for (const build of ["dev", "prod"]) {
      for (const font of ["Xiaolai/Xiaolai-Regular-019d66dcad46dc156b162d267f981c20.woff2", "Liberation/LiberationSans-Regular.woff2", "Virgil/Virgil-Regular.woff2"]) {
        expect(targets(`node_modules/@excalidraw/excalidraw/dist/${build}/fonts/${font}`), font).toEqual([]);
      }
    }
    expect(targets("node_modules/@excalidraw/excalidraw/dist/prod/index.js")).toEqual(["win", "linux", "mac"]);
    expect(targets("out/renderer/excalidraw-assets/fonts/Virgil/Virgil-Regular.woff2")).toEqual(["win", "linux", "mac"]);
  });

  it("reads the list as electron-builder does: the last match decides, and a package's file needs no include", () => {
    const list = ["out/**/*", "!node_modules/a/bins/**/*", "node_modules/a/bins/${platform}-${arch}/**/*", "!node_modules/a/bins/**/secret.dll"];
    expect(packs(list, WINDOWS, "node_modules/a/bins/win32-x64/a.dll")).toBe(true);
    expect(packs(list, LINUX, "node_modules/a/bins/win32-x64/a.dll")).toBe(false);
    expect(packs(list, MACOS, "node_modules/a/bins/darwin-arm64/a.dylib")).toBe(true);
    expect(packs(list, WINDOWS, "node_modules/a/bins/win32-x64/secret.dll")).toBe(false);
    expect(packs(list, WINDOWS, "node_modules/b/b.node")).toBe(true);
  });

  it("reads the files list and nothing past it, and refuses a config without one", () => {
    expect(filePatterns('files:\r\n  # a comment\r\n  - out/**/*\r\n  - "!node_modules/x/{a,b}"\r\nasarUnpack:\r\n  - node_modules/y/**/*\r\n')).toEqual([
      "out/**/*",
      "!node_modules/x/{a,b}",
    ]);
    expect(() => filePatterns("asarUnpack:\n  - x\n")).toThrow(/files list/);
  });
});

describe("binaryParts and uncovered", () => {
  const dir = join(scratch, "package");
  for (const file of ["lib/a.dll", "lib/liba.so.1.2", "a.node", "a.wasm", "fonts/a.woff2", "index.js", "test/t.wasm", "examples/e.wasm", "lib/test/kept.wasm", "node_modules/b/b.node"]) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), "");
  }

  it("lists libraries, addons, WebAssembly and fonts, without the folders electron-builder drops or nested packages", () => {
    expect(binaryParts(dir, "@s/p").sort()).toEqual(
      ["a.node", "a.wasm", "fonts/a.woff2", "lib/a.dll", "lib/liba.so.1.2", "lib/test/kept.wasm"].map((file) => `node_modules/@s/p/${file}`),
    );
  });

  it("names what no record speaks for", () => {
    const supplement = { parts: [{ covers: ["node_modules/@s/p/lib/*.dll"] }], fonts: [{ covers: ["**/fonts/a.woff2"] }], covered: [{ covers: ["node_modules/@s/p/*.node"] }] };
    expect(uncovered(binaryParts(dir, "@s/p"), supplement).sort()).toEqual([
      "node_modules/@s/p/a.wasm",
      "node_modules/@s/p/lib/liba.so.1.2",
      "node_modules/@s/p/lib/test/kept.wasm",
    ]);
  });
});

describe("brokenEvidence", () => {
  const dir = join(scratch, "evidence");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "version.h"), 'VERSION "2.4.0"');
  writeFileSync(join(dir, "font.ttf"), Buffer.from("Reserved Name", "utf16le").swap16());
  const record = (file, contains) => ({ parts: [{ name: "P", version: "2.4.0", evidence: [{ package: "p", file, contains }] }], fonts: [] });

  it("accepts a line the installed package contains, in a font's UTF-16 names too", () => {
    expect(brokenEvidence(record("version.h", '"2.4.0"'), new Map([["p", [dir]]]))).toEqual([]);
    expect(brokenEvidence(record("font.ttf", "Reserved Name"), new Map([["p", [dir]]]))).toEqual([]);
  });

  it("reports a line that is gone, a file that is gone and a package that is gone", () => {
    expect(brokenEvidence(record("version.h", "2.5.0"), new Map([["p", [dir]]]))).toEqual(['P 2.4.0: p/version.h does not contain "2.5.0"']);
    expect(brokenEvidence(record("gone.h", "x"), new Map([["p", [dir]]]))).toEqual(['P 2.4.0: p/gone.h does not contain "x"']);
    expect(brokenEvidence(record("version.h", "2.4.0"), new Map())).toEqual(['P 2.4.0: p/version.h does not contain "2.4.0"']);
  });
});
