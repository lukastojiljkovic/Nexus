import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { filePatterns, readSupplement } from "../apps/desktop/scripts/third-party.mjs";
import { isDataTable, shippedSources, staleRecords, unestablished, unrecordedParts, unrecordedSources } from "./check-notices.mjs";

/**
 * `check-notices` answers the question the notices' generator cannot ask of
 * itself: does something ship that no notice speaks for? Each case below is a
 * part that once shipped that way, and each must be named when its record goes.
 */

const ROOT = join(import.meta.dirname, "..");
const EMPTY = { packages: [], parts: [], fonts: [], data: [], covered: [], own: {} };
const long = (character, count) => character.repeat(count);

describe("isDataTable", () => {
  it("takes a large JSON file, a long literal and a long list for data", () => {
    expect(isDataTable("packages/core/src/a.json", long(" ", 8_000))).toBe(true);
    expect(isDataTable("packages/core/src/a.ts", `export const T = "${long("x", 8_001)}";`)).toBe(true);
    expect(isDataTable("packages/core/src/a.ts", `export const T = \`${long("x", 8_001)}\`;`)).toBe(true);
    expect(isDataTable("packages/core/src/a.ts", `export const T = [${long("1,", 100)}];`)).toBe(true);
  });

  it("takes neither a small table nor long code for data", () => {
    expect(isDataTable("packages/core/src/a.json", long(" ", 7_999))).toBe(false);
    expect(isDataTable("packages/core/src/a.ts", `export const T = [${long("1,", 99)}];`)).toBe(false);
    expect(isDataTable("packages/core/src/a.ts", long("export const x = 1;\n", 2_000))).toBe(false);
  });
});

describe("shippedSources", () => {
  it("keeps the sources that reach the app, and leaves tests, fixtures and other folders out", () => {
    expect(
      shippedSources([
        "apps/desktop/src/modules/maps/shared/outline.json",
        "packages/core/src/sky/cityTable.ts",
        "packages/core/src/sky/cityTable.test.ts",
        "packages/core/src/sky/fixtures/cities.json",
        "packages/db/src/migrations/069_x.ts",
        "scripts/packs/words.json",
        "apps/gallery/src/list.json",
      ]),
    ).toEqual(["apps/desktop/src/modules/maps/shared/outline.json", "packages/core/src/sky/cityTable.ts"]);
  });
});

describe("unrecordedSources", () => {
  const read = (file) => (file.endsWith(".ttf") ? "" : `export const T = [${long("1,", 200)}];`);
  const files = ["packages/core/src/a.ts", "packages/core/src/b.ts", "packages/core/src/c.ttf"];

  it("names a font and a data table that no record and no reason speaks for", () => {
    expect(unrecordedSources(files, read, EMPTY)).toEqual(files);
  });

  it("accepts them once a record covers them or a reason is given", () => {
    const supplement = {
      ...EMPTY,
      data: [{ covers: ["packages/core/src/a.ts"] }],
      own: { "packages/core/src/b.ts": "written here" },
      fonts: [{ covers: ["packages/core/src/c.ttf"] }],
    };
    expect(unrecordedSources(files, read, supplement)).toEqual([]);
  });
});

describe("unestablished", () => {
  it("names an entry with no licence text and one with no licence, and accepts the rest", () => {
    const entry = (id, status, licence) => ({ id, status, licence });
    expect(
      unestablished({
        packages: [entry("npm:a@1", "file", "MIT"), entry("npm:b@1", "declared-only", "MIT"), entry("npm:c@1", "file", "UNKNOWN")],
        fonts: [entry("font:d", "unknown", "UNKNOWN")],
        data: [entry("data:e", "upstream", "CC-BY-4.0")],
      }),
    ).toEqual(["npm:b@1", "npm:c@1", "font:d"]);
  });
});

describe("staleRecords", () => {
  const licences = { packages: [{ id: "npm:@s/used@1.0.0", name: "@s/used", status: "upstream" }, { id: "npm:own-text@1.0.0", name: "own-text", status: "file" }], fonts: [], data: [] };

  it("names a record whose package is gone or ships its own licence now", () => {
    const supplement = { ...EMPTY, packages: [{ name: "@s/*" }, { name: "own-text" }, { name: "gone" }] };
    expect(staleRecords(supplement, { files: [], licences }).map((line) => line.split(":")[0])).toEqual(["own-text", "gone"]);
  });

  it("names a source file that is gone, and a licence entry that is gone", () => {
    const supplement = {
      ...EMPTY,
      data: [{ id: "t", covers: ["packages/core/src/gone.ts"] }],
      own: { "packages/core/src/also-gone.ts": "written here" },
      covered: [{ by: "npm:@s/used", covers: [] }, { by: "npm:gone", covers: [] }],
    };
    const files = ["packages/core/src/also-gone.ts", "packages/core/src/gone.ts"];
    const stale = (present) => staleRecords(supplement, { files: present, licences }).map((line) => line.split(": ")[0]);
    expect(stale([])).toEqual([...files, "npm:gone"]);
    expect(stale(files)).toEqual(["npm:gone"]);
  });
});

/**
 * The real tree, and what the gate says about it when a record is taken away.
 * The second half is the point: a check that reads nothing also finds nothing.
 */
describe("this tree", () => {
  const supplement = readSupplement();
  const patterns = filePatterns(readFileSync(join(ROOT, "apps", "desktop", "electron-builder.yml"), "utf8"));
  const paths = ["node_modules/onnxruntime-node/bin/napi-v6/win32/x64/onnxruntime.dll", "node_modules/katex/dist/fonts/KaTeX_Main-Regular.woff2"];
  const without = (group, id) => ({ ...supplement, [group]: supplement[group].filter((record) => record.id !== id) });

  it("has a record for each of its data tables and fonts, and loses it when the record goes", () => {
    const files = ["packages/core/src/sky/cityTable.ts", "apps/desktop/src/modules/drawings/renderer/fonts/NotoSans-Regular.ttf"];
    const read = (file) => readFileSync(join(ROOT, file), "utf8");
    expect(unrecordedSources(files, read, supplement)).toEqual([]);
    expect(unrecordedSources(files, read, without("data", "geonames"))).toEqual([files[0]]);
    expect(unrecordedSources(files, read, without("fonts", "NotoSans"))).toEqual([files[1]]);
  });

  it("has a record for each packed binary, and loses it when the record goes", () => {
    expect(unrecordedParts(paths, patterns, supplement)).toEqual([]);
    expect(unrecordedParts(paths, patterns, without("parts", "onnxruntime"))).toEqual([paths[0]]);
    expect(unrecordedParts(paths, patterns, without("fonts", "KaTeX"))).toEqual([paths[1]]);
  });

  it("asks for no record for a binary no installer carries", () => {
    expect(unrecordedParts(["node_modules/onnxruntime-node/bin/napi-v6/linux/arm64/libonnxruntime.so.1"], patterns, EMPTY)).toEqual([]);
  });
});
