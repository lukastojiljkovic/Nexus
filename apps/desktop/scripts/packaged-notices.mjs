// The notices' read-back of what was packaged, run by both packaging scripts.
//
// `check:licences` reasons about the `files` list and the packages installed here;
// this reads the package itself. A pattern that misses, a file that electron-builder
// copies by a rule of its own, or a platform package this gate's machine does not
// have is visible in one place only: the archive that ships.

import { closeSync, openSync, readFileSync, readSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { within } from "./package-notice.mjs";
import { LICENCES_DIR, SUPPLEMENT_FILE, isBinaryPart, readSupplement, uncovered } from "./third-party.mjs";

/**
 * Every file in an asar archive, as a path from its root; the ones kept beside it
 * (`app.asar.unpacked`) are in its header too.
 *
 * The archive opens with four little-endian numbers, the last of them the length
 * of the JSON header that follows (Chromium's pickle format).
 */
export function asarFiles(archive) {
  const fd = openSync(archive, "r");
  try {
    const sizes = Buffer.alloc(16);
    readSync(fd, sizes, 0, 16, 0);
    const json = Buffer.alloc(sizes.readUInt32LE(12));
    readSync(fd, json, 0, json.length, 16);
    const walk = (node, path) =>
      Object.entries(node.files).flatMap(([name, child]) =>
        child.files === undefined ? [`${path}${name}`] : walk(child, `${path}${name}/`),
      );
    return walk(JSON.parse(json.toString("utf8")), "");
  } finally {
    closeSync(fd);
  }
}

/**
 * Throws unless every binary, WebAssembly module and font in the package has a
 * record, and every licence text lies in `resources/licences/` as it is here.
 */
export function assertPackagedNotices({ resources, supplement = readSupplement(), licencesDir = LICENCES_DIR }) {
  const parts = asarFiles(join(resources, "app.asar")).filter(isBinaryPart);
  if (parts.length === 0) {
    throw new Error(`Packaging check failed: ${join(resources, "app.asar")} lists no binary, so nothing was checked.`);
  }
  const unrecorded = uncovered(parts, supplement);
  if (unrecorded.length > 0) {
    throw new Error(
      `Packaging check failed: no record in build/licences/${SUPPLEMENT_FILE} speaks for\n  ${unrecorded.join("\n  ")}`,
    );
  }

  const texts = readdirSync(licencesDir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".txt"))
    .map((entry) => within(licencesDir, join(entry.parentPath, entry.name)));
  const wrong = texts.filter((text) => {
    try {
      return !readFileSync(join(resources, "licences", text)).equals(readFileSync(join(licencesDir, text)));
    } catch {
      return true;
    }
  });
  if (wrong.length > 0) {
    throw new Error(`Packaging check failed: ${join(resources, "licences")} lacks or alters\n  ${wrong.join("\n  ")}`);
  }
  return { parts: parts.length, texts: texts.length };
}
