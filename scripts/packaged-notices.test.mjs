import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { asarFiles, assertPackagedNotices } from "../apps/desktop/scripts/packaged-notices.mjs";

/**
 * The read-back both packaging scripts run on the notices of what they built:
 * every binary, font and WebAssembly module inside the package has a record, and
 * the licence texts lie beside it.
 */

const scratch = mkdtempSync(join(tmpdir(), "nexus-packaged-notices-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** An asar's header as `@electron/asar` writes it: two sizes, then the JSON behind its own length. */
function asar(files) {
  const root = { files: {} };
  for (const file of files) {
    const parts = file.split("/");
    const name = parts.pop();
    let at = root;
    for (const part of parts) at = at.files[part] ??= { files: {} };
    at.files[name] = { size: 0, offset: "0" };
  }
  const json = Buffer.from(JSON.stringify(root));
  const padded = Math.ceil(json.length / 4) * 4;
  const header = Buffer.alloc(16 + padded);
  header.writeUInt32LE(4, 0);
  header.writeUInt32LE(8 + padded, 4);
  header.writeUInt32LE(4 + padded, 8);
  header.writeUInt32LE(json.length, 12);
  json.copy(header, 16);
  return header;
}

const LICENCES = join(scratch, "licences");
mkdirSync(join(LICENCES, "sub"), { recursive: true });
writeFileSync(join(LICENCES, "MIT.txt"), "MIT\n");
writeFileSync(join(LICENCES, "sub", "BSD.txt"), "BSD\n");
writeFileSync(join(LICENCES, "SOURCES.txt"), "the sources\n");
writeFileSync(join(LICENCES, "third-party.json"), "{}");

const SUPPLEMENT = { parts: [{ covers: ["node_modules/a/*.dll"] }], fonts: [], covered: [] };

let count = 0;
/** A package's resources folder with these files in its asar and these texts beside it. */
function resources(files, texts = { "MIT.txt": "MIT\n", "sub/BSD.txt": "BSD\n", "SOURCES.txt": "the sources\n" }) {
  const dir = join(scratch, `resources-${(count += 1)}`);
  mkdirSync(join(dir, "licences", "sub"), { recursive: true });
  writeFileSync(join(dir, "app.asar"), asar(files));
  for (const [file, text] of Object.entries(texts)) writeFileSync(join(dir, "licences", file), text);
  return dir;
}

const check = (dir) => assertPackagedNotices({ resources: dir, supplement: SUPPLEMENT, licencesDir: LICENCES });

describe("asarFiles", () => {
  it("lists every file of the archive by its path, the unpacked ones too", () => {
    const dir = resources(["package.json", "node_modules/a/x.dll", "out/main/index.js"]);
    expect(asarFiles(join(dir, "app.asar")).sort()).toEqual(["node_modules/a/x.dll", "out/main/index.js", "package.json"]);
  });
});

describe("assertPackagedNotices", () => {
  it("accepts a package whose binaries have records and whose texts are there, and says how many of each", () => {
    expect(check(resources(["node_modules/a/x.dll", "node_modules/a/index.js"]))).toEqual({ parts: 1, texts: 3 });
  });

  it("names each binary, font and module no record speaks for", () => {
    const files = ["node_modules/a/x.dll", "node_modules/@node-llama-cpp/win-x64-cuda/bins/ggml-cuda.dll", "out/renderer/Other.woff2"];
    expect(() => check(resources(files))).toThrow(/ggml-cuda\.dll[\s\S]*Other\.woff2/);
  });

  it("refuses a package that carries nothing to check", () => {
    expect(() => check(resources(["node_modules/a/index.js"]))).toThrow(/no binary/);
  });

  it("refuses a missing licence text and an altered one", () => {
    expect(() => check(resources(["node_modules/a/x.dll"], { "MIT.txt": "MIT\n", "SOURCES.txt": "the sources\n" }))).toThrow(/sub\/BSD\.txt/);
    expect(() => check(resources(["node_modules/a/x.dll"], { "MIT.txt": "other", "sub/BSD.txt": "BSD\n", "SOURCES.txt": "the sources\n" }))).toThrow(/MIT\.txt/);
  });
});
