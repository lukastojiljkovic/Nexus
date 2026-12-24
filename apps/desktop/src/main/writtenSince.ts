import { createHash } from "node:crypto";
import {
  countProfileModules,
  recordName,
  type ArchiveProfilePicture,
  type ExportFinTransaction,
  type ExportSettings,
  type ExportStudyPlan,
  type ProfileData,
} from "@nexus/core";
import type { RestoredPrivateRows, UnarchivedRow } from "@nexus/db";
import type { RestoreRecordGroup } from "../shared/ipc.js";
import { groupRecords } from "./recordGroups.js";

/** What the app writes by itself: nobody loses work with a delivered reminder or a version taken of a note that is listed anyway. */
const WRITTEN_BY_THE_APP: ReadonlySet<string> = new Set(["notifications", "noteVersions"]);

/** Everything an undo puts back, as it stands at one moment. */
export interface ProfileContent {
  profileName: string;
  profilePicture: ArchiveProfilePicture | null;
  settings: ExportSettings;
  /** The rows as they are stored (`gatherStoredRows`): one that was only settled for an archive would look changed. */
  data: ProfileData;
  /** Null when the undo would leave the private section as it is. */
  privateRows: RestoredPrivateRows | null;
}

/** The records a profile held at one moment, each as a digest of its content. */
export type ProfileMark = ReadonlySet<string>;

interface MarkedRecord {
  /** An archive module, a kit module by its id, or `profile` for its name, picture and settings; null for the private section. */
  module: string | null;
  name: string | null;
  /** Its content, and each row it names by itself: a deletion that only cleared such a name is no work on this record. */
  digests: string[];
}

/** The module whose number a restore preview counts this collection into - asked of the counting itself, so there is no second list to keep in step with it. */
function moduleOf(collection: string, data: ProfileData): string {
  const alone = Object.fromEntries(Object.keys(data).map((name) => [name, name === collection ? [null] : []]));
  const counts = countProfileModules(alone as unknown as ProfileData);
  return (Object.keys(counts) as (keyof typeof counts)[]).find((module) => counts[module] > 0) ?? collection;
}

/** The records inside a kit module's own export: every row of its lists, and each other field but the format version as one. */
function* kitRecords(payload: unknown): Generator<[field: string, record: unknown]> {
  if (typeof payload !== "object" || payload === null) return;
  for (const [field, value] of Object.entries(payload)) {
    if (field === "version") continue;
    if (Array.isArray(value)) for (const row of value as unknown[]) yield [field, row];
    else yield [field, value];
  }
}

/**
 * What of a row the user wrote, or null when it is the app's alone. Every check
 * of the scheduler charges the subscriptions that have come due, moves them to
 * their next date, and lays out the open blocks of a study plan anew, so a plan
 * counts together with the blocks the user ticked or pinned.
 */
function ownContent(collection: string, row: object, data: ProfileData): object | null {
  switch (collection) {
    case "notes":
      // The state is merged again on every read and need not come out byte for
      // byte; every edit of a note also moves its `updatedAt`.
      return { ...row, snapshot: null };
    case "finRecurring":
      return { ...row, nextRun: null, updatedAt: null };
    case "finTransactions": {
      const { recurringId, createdAt, updatedAt } = row as ExportFinTransaction;
      return (recurringId ?? null) !== null && createdAt === updatedAt ? null : row;
    }
    case "blocks":
      return null;
    case "plans":
      return {
        ...row,
        blocks: data.blocks
          .filter(({ planId, status, pinned }) => planId === (row as ExportStudyPlan).id && (status === "done" || pinned === true))
          .map(({ id, status, pinned }) => [id, status === "done", pinned === true]),
      };
    default:
      return row;
  }
}

/** The parts of a row that are compared: without an `id` the row whole, otherwise its content and each reference it holds. */
function partsOf(row: object): unknown[] {
  if (!("id" in row)) return [row];
  const references = Object.entries(row).filter(([field]) => field.endsWith("Id") && field !== "profileId");
  const content = { ...row, ...Object.fromEntries(references.map(([field]) => [field, null])) };
  return [content, ...references.filter(([, value]) => value !== null).map((reference) => [row.id, reference])];
}

function* markedRecords(content: ProfileContent): Generator<MarkedRecord> {
  const { profileName, profilePicture, settings, data, privateRows } = content;
  const digest = (collection: string, content: unknown): string =>
    createHash("sha1").update(`${collection}\n${JSON.stringify(content)}`, "utf8").digest("base64");
  for (const [collection, rows] of Object.entries(data) as [string, readonly object[]][]) {
    if (collection === "modules" || WRITTEN_BY_THE_APP.has(collection)) continue;
    const module = moduleOf(collection, data);
    for (const row of rows) {
      const own = ownContent(collection, row, data);
      if (own === null) continue;
      yield { module, name: recordName(row), digests: partsOf(own).map((part) => digest(collection, part)) };
    }
  }
  for (const { moduleId, payload } of data.modules) {
    for (const [field, record] of kitRecords(payload)) {
      yield { module: moduleId, name: recordName(record), digests: [digest(`${moduleId} ${field}`, record)] };
    }
  }
  for (const { id, updatedAt } of privateRows?.notes ?? []) {
    yield { module: null, name: null, digests: [digest("private", [id, updatedAt])] };
  }
  const facts = { name: profileName, picture: profilePicture, ...settings.flags, ...settings.notifications };
  for (const [fact, value] of Object.entries(facts)) {
    yield { module: "profile", name: null, digests: [digest(`profile ${fact}`, value)] };
  }
}

/** Those of `rows` that belong to a record in `modules`, which holds no deleted ones. */
export function besideRecords(rows: readonly UnarchivedRow[], modules: ProfileData["modules"]): UnarchivedRow[] {
  const records = modules.flatMap(({ payload }) => [...kitRecords(payload)].map(([, record]) => record));
  const ids = new Set(records.map((record) => (record as { id?: unknown } | null)?.id));
  return rows.filter(({ parentId }) => parentId !== null && ids.has(parentId));
}

/** Notes what a profile holds now, so that `writtenSince` can say later what was added or changed. */
export function markProfile(content: ProfileContent): ProfileMark {
  return new Set([...markedRecords(content)].flatMap(({ digests }) => digests));
}

/**
 * The records written or changed since `mark`, and `unarchived`, what no archive
 * carries and was written since as well: exactly what is gone when the profile is put
 * back to a moment before it. A record deleted since is not among them, because going
 * back loses nothing of it.
 */
export function writtenSince(
  mark: ProfileMark,
  content: ProfileContent,
  unarchived: readonly UnarchivedRow[],
): RestoreRecordGroup[] {
  const changed = [...markedRecords(content)].filter(({ digests }) => !digests.every((digest) => mark.has(digest)));
  return groupRecords([...changed, ...unarchived.map(({ module }) => ({ module, name: null }))]);
}
