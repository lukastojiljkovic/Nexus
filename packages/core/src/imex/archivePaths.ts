/**
 * Pure helpers for turning user-authored text into archive path segments
 * (IMEX, ADR-022 section 3: the Markdown mirror). A note's title or a
 * folder's name is hostile input from an archive's point of view — it must
 * survive being extracted cleanly on Windows (NTFS forbids a handful of
 * characters, silently drops trailing dots/spaces, and reserves a few device
 * names) as well as collide-free extraction on any case-insensitive
 * filesystem (NTFS, APFS).
 *
 * Deliberately NOT the same helper as `cleanFileName` (`files/fileName.ts`),
 * which keeps the extension a file's own name already carries: this one builds a
 * path segment inside an archive we own. Two contracts, and what Windows makes of
 * a name is the one thing they share, so that part is written once, there.
 */

import { escapeDeviceName, FORBIDDEN_NAME_CHARS, trimTrailingDotsAndSpaces } from "../files/fileName.js";

/** The name a note with no title gets in the Markdown mirror — the same "Bez naslova" the UI shows (`strings.notes.untitled`). */
export const UNTITLED_NOTE_NAME = "Bez naslova";

/** The name a FOLDER gets when its own name sanitizes to nothing (see `buildNotePaths` in `exportArchive.ts`). */
export const UNTITLED_FOLDER_NAME = "Fascikla";

/**
 * The English pair, beside the Serbian one.
 *
 * The Markdown mirror is a document the user opens OUTSIDE Nexus, so it is
 * written in the language the app is serving at the moment of the export —
 * exactly as `main/shellStrings.ts` reads its native-dialog names fresh at the
 * moment a dialog opens. Only the two GENERATED names follow the locale: a
 * note's title and a folder's name are the user's own data and are never
 * translated, whatever language they were typed in.
 */
export const UNTITLED_NOTE_NAME_EN = "Untitled";
export const UNTITLED_FOLDER_NAME_EN = "Folder";

/** The two names the mirror generates, for one language. */
export interface ArchiveSegmentNames {
  readonly untitledNote: string;
  readonly untitledFolder: string;
}

/** The language the generated names are written in. */
export type ArchiveLanguage = "sr" | "en";

/**
 * Both languages' generated names.
 *
 * A record and not a function, so the two spellings of one name sit on one
 * line and neither can become a second copy of the other; the caller indexes it
 * with the language it is writing the archive in.
 */
export const ARCHIVE_SEGMENT_NAMES: Readonly<Record<ArchiveLanguage, ArchiveSegmentNames>> = {
  sr: { untitledNote: UNTITLED_NOTE_NAME, untitledFolder: UNTITLED_FOLDER_NAME },
  en: { untitledNote: UNTITLED_NOTE_NAME_EN, untitledFolder: UNTITLED_FOLDER_NAME_EN },
};

/** `/ \ : * ? " < > |` plus every C0 control character and DEL. */
const FORBIDDEN_CHARS = new RegExp(`[${FORBIDDEN_NAME_CHARS}]`, "g");

const MAX_SEGMENT_LENGTH = 80;

/**
 * Turns `raw` (a note title, a folder name) into one filesystem-safe path
 * segment: forbidden characters become `-`, whitespace runs collapse to a
 * single space, trailing dots/spaces are stripped, the result is capped to 80
 * characters, and a result that collapses to nothing (or to `.`/`..`, which
 * would otherwise reference the current/parent directory) falls back to
 * `fallback`. A reserved Windows device name (`CON`, `COM1`, etc, matched
 * case-insensitively) gets a trailing `_` so it stays a normal file/directory
 * name rather than a special device.
 */
export function sanitizePathSegment(raw: string, fallback: string): string {
  let result = raw.replace(FORBIDDEN_CHARS, "-");
  result = result.replace(/\s+/g, " ").trim();
  result = trimTrailingDotsAndSpaces(result);
  // Stripped twice on purpose: the cap slices blind, so it can re-expose a
  // trailing dot or space that Windows then drops silently — which is how two
  // names that differ only past the cap would land on one file.
  result = trimTrailingDotsAndSpaces(result.slice(0, MAX_SEGMENT_LENGTH).trim());

  if (result === "" || result === "." || result === "..") {
    return fallback;
  }
  return escapeDeviceName(result);
}

/**
 * Claims a collision-free name in one directory's registry. `taken` holds
 * every name already used in that directory, case-folded — extraction
 * targets (NTFS, APFS) are case-insensitive, so `Plan.md` and `plan.md` must
 * not both be emitted. Returns `base + extension` if that's free, otherwise
 * numbers it `(2)`, `(3)`, … until free, and registers the chosen name
 * (mutating `taken`) before returning it. Pass `""` as `extension` for a
 * directory segment.
 */
export function claimUniqueName(taken: Set<string>, base: string, extension: string): string {
  let candidate = `${base}${extension}`;
  let suffix = 2;
  while (taken.has(candidate.toLowerCase())) {
    candidate = `${base} (${suffix})${extension}`;
    suffix += 1;
  }
  taken.add(candidate.toLowerCase());
  return candidate;
}
