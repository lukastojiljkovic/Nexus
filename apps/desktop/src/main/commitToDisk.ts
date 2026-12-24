import type { NexusDatabase } from "@nexus/db";

/**
 * Runs `write` in one transaction and answers once it is on the disk.
 *
 * Every other commit is left to the system for a while (`synchronous` is NORMAL, and the log is synced only when it is
 * folded into the database), so a power cut can take back what was committed just before it. That is no harm on its own.
 * It is where something else was synced together with it: the account's own file would then have the new key, and the
 * private sections the one before.
 */
export function commitToDisk<T>(raw: NexusDatabase["raw"], write: () => T): T {
  const before = Number(raw.pragma("synchronous", { simple: true }));
  raw.pragma("synchronous = FULL");
  try {
    return raw.transaction(write)();
  } finally {
    raw.pragma(`synchronous = ${before}`);
  }
}
