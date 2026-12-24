// The third-party parts whose notice no package carries for us, read from one
// committed supplement: `build/licences/third-party.json` and the texts beside it.
//
// WHY A SUPPLEMENT. `package-notice.mjs` reads a package's own licence file, and
// that file does not cover everything the installer holds. A package can declare
// a licence and ship no copy of it. A native binary contains libraries its npm
// package never names (llama.cpp, libvips, SQLite's cipher, the OCR core). A font
// or a table of data can sit in our own source tree, where no package manager
// looks. Each of those has a record here: what it is, which licence, the text as
// its upstream publishes it, and where that text was read.
//
// NOTHING IS TYPED BY HAND THAT AN UPSTREAM PUBLISHES. A licence text is a file,
// byte for byte, with the address it came from and its SHA-256; a file whose hash
// differs stops the generator. What is written here in our own words (`statement`)
// is the credit a licence asks for and what was changed. A record whose licence asks
// for the source names the file with its pins, beside this folder (`sources`).
//
// WHAT TIES A RECORD TO THE TREE. `covers` names the packaged files a record
// speaks for, and `scripts/check-notices.mjs` fails on a native binary, a font or
// a data table that no record covers. `evidence` names a line in an installed
// package that has to be there still, so a dependency bump that changes what is
// inside a binary fails too, instead of leaving an old version in the notices.

import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";

import { REPO_ROOT, normalise, within } from "./package-notice.mjs";

/** The texts, the records, and what the package carries under `resources/licences/`. */
export const LICENCES_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "build", "licences");

/** The records' own file, which is data for this module and does not ship. */
export const SUPPLEMENT_FILE = "third-party.json";

/** Where the sources of the copyleft libraries are, generated beside the texts and shipped with them. */
export const SOURCES_FILE = "SOURCES.txt";

/** The archive those sources are in, attached to every release. */
export const SOURCES_ARCHIVE = "third-party-sources.tar";

/** The record groups whose entries carry an id, a version and a notice of their own. */
const GROUPS = { parts: "part", fonts: "font", data: "data" };

/**
 * The supplement, with every text read and proved: a text whose SHA-256 is not
 * the recorded one, a record that names a text nobody pinned, and a pinned text
 * nothing uses are all errors.
 */
export function readSupplement(dir = LICENCES_DIR) {
  const raw = JSON.parse(readFileSync(join(dir, SUPPLEMENT_FILE), "utf8"));
  const texts = new Map();
  for (const [file, { from, sha256 }] of Object.entries(raw.texts)) {
    const bytes = readFileSync(join(dir, file));
    const actual = createHash("sha256").update(bytes).digest("hex");
    if (actual !== sha256) {
      throw new Error(`${file} is not the pinned text: SHA-256 ${actual}, expected ${sha256} (${from})`);
    }
    texts.set(file, { from, text: normalise(bytes.toString("utf8")) });
  }

  const used = new Set();
  for (const record of [...raw.packages, ...raw.parts, ...raw.fonts, ...raw.data]) {
    for (const file of record.texts) {
      if (!texts.has(file)) throw new Error(`${record.id ?? record.name}: ${file} is not in "texts"`);
      used.add(file);
    }
  }
  const unused = [...texts.keys()].filter((file) => !used.has(file));
  if (unused.length > 0) throw new Error(`no record uses ${unused.join(", ")}`);

  const sourcesOf = new Map();
  for (const { sources } of raw.parts) {
    if (sources !== undefined) {
      sourcesOf.set(sources, sourcesNotice(JSON.parse(readFileSync(join(dir, "..", sources), "utf8")), releasesPage()));
    }
  }
  return { ...raw, texts, sourcesOf, sources: [...sourcesOf.values()].join(`\n${"-".repeat(80)}\n\n`) };
}

/** The repository's releases page, from the root manifest's `repository.url`. */
function releasesPage() {
  const { repository } = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8"));
  return `${repository.url.replace(/^git\+/, "").replace(/\.git$/, "")}/releases`;
}

/**
 * One part of SOURCES.txt: where the source of each copyleft library in a record is.
 * GPL-3.0 section 6(d), which LGPL-3.0 builds on, LGPL-2.1 section 6, MPL 1.1 section
 * 3.6 and MPL 2.0 section 3.2 all ask for directions beside the object code. The release workflow
 * fetches the files named here, from the same pins, and attaches them as one
 * archive.
 */
export function sourcesNotice({ title, about, files, recipes, crates = [] }, releases) {
  const paragraphs = [
    [title],
    [
      ...about,
      `They are in ${SOURCES_ARCHIVE}, as the files named below, which is`,
      "attached to the release of this version of the app, beside its installers:",
      releases,
    ],
    files.map(
      ({ component, version, file, sha256, url }) =>
        `${component}${version === undefined ? "" : ` ${version}`}: ${file} (SHA-256 ${sha256}), from ${url}`,
    ),
    recipes.map(
      ({ component, builds, ref, commit, file, repository }) =>
        `${component}, the recipe of the ${builds} build, at ${ref} (commit ${commit}): ${file}, from ${repository}`,
    ),
    crates.length === 0
      ? []
      : [
          "librsvg is also built from these Rust crates under the Mozilla Public License 2.0,",
          "whose source is on crates.io:",
          ...crates.map(({ name, version }) => `${name} ${version}: https://crates.io/crates/${name}/${version}`),
        ],
  ];
  return `${paragraphs.filter((lines) => lines.length > 0).map((lines) => lines.join("\n")).join("\n\n")}\n`;
}

/**
 * The notice of one record: our statement first, then where its sources are, then
 * each text in the order the record names them.
 */
function noticeOf(record, supplement) {
  return [
    record.statement ?? "",
    record.sources === undefined ? "" : normalise(supplement.sourcesOf.get(record.sources)),
    ...record.texts.map((file) => supplement.texts.get(file).text),
  ]
    .filter((text) => text.length > 0)
    .join("\n\n");
}

/** Where a record's texts were read, or the record's own `source` when it quotes none. */
const sourceOf = (record, supplement) =>
  record.source ?? record.texts.map((file) => supplement.texts.get(file).from).join("; ");

/** Whether a record of the `packages` group is about the package `name`: by its name, or by its scope (`@scope/*`). */
export const matchesRecord = (record, name) =>
  record.name.endsWith("/*") ? name.startsWith(record.name.slice(0, -1)) : name === record.name;

/**
 * `entry` with its text, when the package ships none and the supplement has it.
 *
 * The record repeats the licence id, and the two have to agree: a new version
 * under other terms must not go on carrying the old text.
 */
export function completeEntry(entry, supplement) {
  if (entry.status === "file") return entry;
  const record = supplement.packages.find((candidate) => matchesRecord(candidate, entry.name));
  if (record === undefined) return entry;
  if (record.licence !== entry.licence) {
    throw new Error(`${entry.id} declares ${entry.licence}, and its record in ${SUPPLEMENT_FILE} is for ${record.licence}`);
  }
  return {
    ...entry,
    notice: noticeOf(record, supplement),
    status: "upstream",
    source: sourceOf(record, supplement),
  };
}

/** The entries of one group, in `licences.json`'s shape. */
export function supplementEntries(supplement, group) {
  return supplement[group].map((record) => ({
    id: `${GROUPS[group]}:${record.id}`,
    name: record.name,
    version: record.version,
    licence: record.licence,
    notice: noticeOf(record, supplement),
    status: "upstream",
    source: sourceOf(record, supplement),
  }));
}

// --- what the installer carries -----------------------------------------------

/** Files that are somebody's compiled work or somebody's typeface, by extension. */
const BINARY_PART = /\.(?:node|dll|so(?:\.[\w.-]+)?|dylib|exe|wasm|woff2?|ttf|otf|ttc|eot)$/i;

export const isBinaryPart = (path) => BINARY_PART.test(path);

/** One spelling of the target in electron-builder's macros. */
export const TARGETS = [
  { platform: "win32", os: "win", arch: "x64" },
  { platform: "linux", os: "linux", arch: "x64" },
  { platform: "darwin", os: "mac", arch: "arm64" },
];

/** The entries of the top-level `files:` list in electron-builder.yml, in order. */
export function filePatterns(yml) {
  const lines = yml.split(/\r?\n/);
  const start = lines.findIndex((line) => /^files:\s*$/.test(line));
  if (start < 0) throw new Error("electron-builder.yml has no files list");
  const patterns = [];
  for (const line of lines.slice(start + 1)) {
    if (/^\S/.test(line)) break;
    const entry = /^\s+-\s+(?:"([^"]+)"|([^"\s]+))\s*$/.exec(line);
    if (entry) patterns.push(entry[1] ?? entry[2]);
  }
  return patterns;
}

/**
 * Whether electron-builder packs the file at `path` (`node_modules/…`) for `target`.
 *
 * It asks twice, and either yes is enough: the whole list over the app's own
 * directory, where the last pattern that matches wins, and the exclusions alone
 * over each production package (`getMainFileMatchers` and
 * `getNodeModuleFileMatcher` in app-builder-lib).
 */
export function packs(patterns, target, path) {
  const expand = (pattern) => pattern.replace(/\$\{(platform|os|arch)\}/g, (_, macro) => target[macro]);
  const decide = (list, start) =>
    list.reduce((kept, raw) => {
      const pattern = expand(raw);
      return pattern.startsWith("!")
        ? kept && !posix.matchesGlob(path, pattern.slice(1))
        : kept || posix.matchesGlob(path, pattern);
    }, start);
  return decide(patterns, false) || decide(patterns.filter((pattern) => pattern.startsWith("!")), true);
}

/** Folders electron-builder leaves out of every package it copies, at the package's top level. */
const LEFT_OUT = /^(?:tests?|__tests__|powered-test|examples?)\//;

/** Every binary part of `packageDir`, as the paths it would have in the package. */
export function binaryParts(packageDir, name) {
  return readdirSync(packageDir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && isBinaryPart(entry.name))
    .map((entry) => within(packageDir, join(entry.parentPath, entry.name)))
    .filter((path) => !LEFT_OUT.test(path) && !path.includes("node_modules/"))
    .map((path) => `node_modules/${name}/${path}`);
}

/** The paths no record of `supplement` speaks for. */
export function uncovered(paths, supplement) {
  const patterns = [...supplement.parts, ...supplement.fonts, ...supplement.covered].flatMap((record) => record.covers);
  return paths.filter((path) => !patterns.some((pattern) => posix.matchesGlob(path, pattern)));
}

/**
 * Where a record no longer describes the tree: each `evidence` line that its
 * installed package does not contain. `packageDirs` maps a package's name to the
 * directories it is installed in.
 */
export function brokenEvidence(supplement, packageDirs) {
  const broken = [];
  for (const record of [...supplement.parts, ...supplement.fonts]) {
    for (const { package: name, file, contains } of record.evidence ?? []) {
      const dirs = packageDirs.get(name) ?? [];
      const holds = (dir) => {
        try {
          // A font keeps its names as UTF-16; dropping the zero bytes reads those and plain text alike.
          return readFileSync(join(dir, file), "latin1").replaceAll("\0", "").includes(contains);
        } catch {
          return false;
        }
      };
      if (dirs.length === 0 || !dirs.every(holds)) {
        broken.push(`${record.name} ${record.version}: ${name}/${file} does not contain ${JSON.stringify(contains)}`);
      }
    }
  }
  return broken;
}
