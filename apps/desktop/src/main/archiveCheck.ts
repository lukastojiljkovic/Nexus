import { createHash } from "node:crypto";
import {
  archiveModuleOf,
  archiveRecordName,
  parseImportArchive,
  type ExportArchive,
  type ExportModuleData,
} from "@nexus/core";
import type { ArchiveRefusal } from "../shared/ipc.js";
import { ArchiveReadError, createEntryMeter, DEFAULT_ARCHIVE_LIMITS, type ArchiveLimits } from "./archiveReader.js";
import { ModuleImportError } from "./moduleIpc.js";

/** An archive that a restore would refuse, found before anything of it was written. */
export class ArchiveUnreadableError extends Error {
  constructor(
    readonly at: ArchiveRefusal,
    detail: string,
  ) {
    super(`A restore would refuse this archive: ${detail}`);
    this.name = "ArchiveUnreadableError";
  }
}

/**
 * Reads a built archive the way a restore reads the file, and throws
 * `ArchiveUnreadableError` when the restore would refuse it: first for its
 * sizes, then for what is in it. The writer and the reader state the same rules
 * in two places; this is where a difference between them shows while the data is
 * still there to be backed up.
 *
 * It works on the entries in memory, so it costs a fraction of what building
 * them did. The files of the archive are only named here, not read, and count
 * with the size their rows state.
 */
export function assertArchiveReadable(
  archive: Pick<ExportArchive, "files" | "binaries">,
  assertImportable: (modules: readonly ExportModuleData[]) => void,
  limits: ArchiveLimits = DEFAULT_ARCHIVE_LIMITS,
): void {
  const meter = createEntryMeter(limits);
  const measure = (path: string, size: number): void => {
    try {
      meter(path, size);
    } catch (error) {
      if (!(error instanceof ArchiveReadError)) throw error;
      // Past the sum of all of them, the entry it stopped at is only the last one.
      const alone = size > limits.maxEntryBytes;
      throw new ArchiveUnreadableError(
        { tooLarge: error.code === "too-large", module: alone ? archiveModuleOf(path) : null, recordName: null },
        error.message,
      );
    }
  };
  const ydocs = new Map<string, Uint8Array>();
  const blobNames = new Set<string>();
  const privateBlobNames = new Set<string>();
  for (const [path, content] of archive.files) measure(path, Buffer.byteLength(content, "utf8"));
  for (const entry of archive.binaries) {
    measure(entry.path, entry.kind === "bytes" ? entry.bytes.byteLength : entry.sizeBytes);
    if (entry.kind === "bytes") ydocs.set(entry.path, entry.bytes);
    else if (entry.kind === "attachment") blobNames.add(entry.sha256);
    else privateBlobNames.add(entry.id);
  }
  const { data, problems } = parseImportArchive({
    files: archive.files,
    ydocs,
    blobNames,
    privateBlobNames,
    hash: (content) => createHash("sha256").update(content, "utf8").digest("hex"),
  });
  if (data === null) {
    const { code, path, line, detail } = problems.find(({ severity }) => severity === "error") ?? {};
    const file = path === undefined ? undefined : archive.files.get(path);
    throw new ArchiveUnreadableError(
      {
        tooLarge: false,
        module: path === undefined ? null : archiveModuleOf(path),
        recordName: file === undefined || line === undefined ? null : archiveRecordName(file, line),
      },
      [code, path, line, detail].filter((part) => part !== undefined).join(" "),
    );
  }
  try {
    assertImportable(data.modules);
  } catch (error) {
    throw new ArchiveUnreadableError(
      { tooLarge: false, module: error instanceof ModuleImportError ? error.moduleId : null, recordName: null },
      error instanceof Error ? error.message : String(error),
    );
  }
}
