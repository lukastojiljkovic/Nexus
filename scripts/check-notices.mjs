// No shebang, for the reason the other gates in this directory have none: this
// module is both a CLI (`node scripts/check-notices.mjs`) and an import target for
// its own tests.
//
// WHY THIS GATE EXISTS.
//
// `generate-licences.mjs --check` asks whether the committed notices are what the
// generator writes. It cannot ask whether the generator looked everywhere: it reads
// npm packages and Excalidraw's fonts, so a library inside a native binary, a font
// embedded in our own source or a table built from somebody's data shipped without
// a notice, and the check stayed green. This gate starts from the other end, from
// what reaches a user:
//
//   1. every binary, WebAssembly module and font electron-builder packs, for each
//      system, as the `files` list in electron-builder.yml decides it;
//   2. every font file and every data table in the app's own source;
//   3. every entry of `licences.json`, which must carry a licence and its text.
//
// Each of the first two needs a record in `apps/desktop/build/licences/third-party.json`
// (`third-party.mjs` says what a record is). A table that is our own work has a line
// under `own` with the reason. A record that no longer matches the tree is a finding
// too: an old version in a notice is a wrong notice.
//
// A platform package is installed on its own system only, so CI's Linux tree and a
// Windows checkout each check their own; the packaging scripts read back the rest
// from the package they built (`packaged-notices.mjs`).

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import ts from "typescript";

import { REPO_ROOT, pnpmLicences, within } from "../apps/desktop/scripts/package-notice.mjs";
import {
  SUPPLEMENT_FILE,
  TARGETS,
  binaryParts,
  brokenEvidence,
  filePatterns,
  isBinaryPart,
  matchesRecord,
  packs,
  readSupplement,
  uncovered,
} from "../apps/desktop/scripts/third-party.mjs";

const DESKTOP = join(REPO_ROOT, "apps", "desktop");

// --- the app's own source -------------------------------------------------------

/** Tests, fixtures and tools beside the code: the build reaches none of them. */
const NOT_SHIPPED = /\.(?:test|spec)\.|\.d\.ts$|\/(?:fixtures|__fixtures__|evals?|shots|demo|tests?)\//;

/** The app's schema, which is text of ours by nature and long by nature. */
const MIGRATIONS = "packages/db/src/migrations/";

/** The files of `paths` (relative to the repository) whose content can reach the app. */
export function shippedSources(paths) {
  return paths.filter(
    (path) => /^(?:apps\/desktop|packages\/[^/]+)\/src\//.test(path) && !NOT_SHIPPED.test(path) && !path.startsWith(MIGRATIONS),
  );
}

/** From these sizes on, a file holds a table somebody compiled rather than code or copy. */
const TABLE_BYTES = 8_000;
const TABLE_ITEMS = 100;

/** Whether the file is a data table: a large JSON, or code with one very long literal or list. */
export function isDataTable(path, text) {
  if (path.endsWith(".json")) return Buffer.byteLength(text) >= TABLE_BYTES;
  if (!/\.[cm]?tsx?$/.test(path)) return false;
  let found = false;
  const visit = (node) => {
    if (found) return;
    found =
      (ts.isStringLiteralLike(node) && node.text.length > TABLE_BYTES) ||
      (ts.isArrayLiteralExpression(node) && node.elements.length >= TABLE_ITEMS);
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(path, text, ts.ScriptTarget.Latest, false));
  return found;
}

/** The fonts and data tables among `files` that no record speaks for and no reason excuses. */
export function unrecordedSources(files, read, supplement) {
  const recorded = new Set([...supplement.data, ...supplement.fonts].flatMap((record) => record.covers));
  return files.filter(
    (file) => !recorded.has(file) && !Object.hasOwn(supplement.own, file) && (isBinaryPart(file) || isDataTable(file, read(file))),
  );
}

// --- the packages ---------------------------------------------------------------

/** The binary parts among `paths` that at least one system's installer carries and no record speaks for. */
export function unrecordedParts(paths, patterns, supplement) {
  return uncovered(
    paths.filter((path) => TARGETS.some((target) => packs(patterns, target, path))),
    supplement,
  );
}

// --- the records ----------------------------------------------------------------

/** The entries of `licences.json` without a licence, or without its text. */
export function unestablished(licences) {
  return [...licences.packages, ...licences.fonts, ...licences.data]
    .filter(({ status, licence }) => licence === "UNKNOWN" || (status !== "file" && status !== "upstream"))
    .map(({ id }) => id);
}

/** Each record that speaks for something the tree no longer has. `files` are the shipped sources. */
export function staleRecords(supplement, { files, licences }) {
  const present = new Set(files);
  const entries = [...licences.packages, ...licences.fonts];
  const sources = [
    ...Object.keys(supplement.own),
    ...[...supplement.data, ...supplement.fonts].flatMap(({ covers }) => covers).filter((path) => /^(?:apps|packages)\//.test(path)),
  ];
  return [
    ...supplement.packages
      .filter((record) => !entries.some((entry) => entry.status === "upstream" && matchesRecord(record, entry.name)))
      .map(({ name }) => `${name}: no shipped package needs this text any more`),
    ...sources.filter((path) => !present.has(path)).map((path) => `${path}: no such file in the app's source`),
    ...supplement.covered
      .filter(({ by }) => !entries.some(({ id }) => id === by || id.startsWith(`${by}@`)))
      .map(({ by }) => `${by}: no such entry in licences.json`),
  ];
}

// --- the tree -------------------------------------------------------------------

/** Every file under the app's and the packages' `src/`, relative to the repository. */
function sourceFiles() {
  const roots = [join(DESKTOP, "src"), ...readdirSync(join(REPO_ROOT, "packages")).map((name) => join(REPO_ROOT, "packages", name, "src"))];
  return roots
    .filter((root) => existsSync(root))
    .flatMap((root) => readdirSync(root, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => within(REPO_ROOT, join(entry.parentPath, entry.name)))
    .sort();
}

/** Every production package's directories, by name. Type packages and our own ship nothing of anybody's. */
function packageDirs() {
  const dirs = new Map();
  for (const { name, paths } of Object.values(pnpmLicences()).flat()) {
    if (name.startsWith("@types/") || name.startsWith("@nexus/")) continue;
    dirs.set(name, [...(dirs.get(name) ?? []), ...paths]);
  }
  return dirs;
}

function main() {
  const supplement = readSupplement();
  const licences = JSON.parse(readFileSync(join(DESKTOP, "src", "renderer", "src", "data", "licences.json"), "utf8"));
  const patterns = filePatterns(readFileSync(join(DESKTOP, "electron-builder.yml"), "utf8"));
  const files = shippedSources(sourceFiles());
  const dirs = packageDirs();
  const parts = [...new Set([...dirs].flatMap(([name, paths]) => paths.flatMap((dir) => binaryParts(dir, name))))].sort();

  const findings = [
    ["packed, and no record speaks for it", unrecordedParts(parts, patterns, supplement)],
    ["in the app's source, and no record speaks for it", unrecordedSources(files, (file) => readFileSync(join(REPO_ROOT, file), "utf8"), supplement)],
    ["listed without a licence or without its text", unestablished(licences)],
    ["a record the tree has moved past", [...staleRecords(supplement, { files, licences }), ...brokenEvidence(supplement, dirs)]],
  ].filter(([, list]) => list.length > 0);

  if (findings.length > 0) {
    console.error(`Notices audit FAILED\n`);
    for (const [what, list] of findings) {
      console.error(`${what}:`);
      for (const item of list) console.error(`  - ${item}`);
    }
    console.error(
      `\nThe records are in apps/desktop/build/licences/${SUPPLEMENT_FILE}, and third-party.mjs beside the generator says\n` +
        "what each field means. After a change run `pnpm --filter @nexus/desktop licences`.",
    );
    process.exit(1);
  }
  console.log(`Notices audit OK — ${parts.length} binary parts of ${dirs.size} packages, ${files.length} source files`);
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) main();
