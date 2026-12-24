import { chmodSync, lstatSync, readdirSync, rmdirSync, rmSync, unlinkSync } from "node:fs";
import type { Dirent } from "node:fs";
import { join } from "node:path";

/**
 * Removes a folder with everything in it, as far as that goes: what another
 * program holds open stays, without an error, and everything else goes.
 *
 * **Never through a link.** Other programs write into these folders too: an
 * archive opened from the app is unpacked beside its decrypted copy, and it can
 * bring a link to any folder of the user's. A link is removed as a link, and
 * what it leads to is not looked at.
 *
 * That is why it walks folder by folder. Node's recursive `readdir` goes into
 * links to folders, and on Windows `rmSync` goes through a junction and deletes
 * what is behind it. It also ends at the first file it cannot remove, which in
 * Electron's Node on Windows a read-only file is, and an opened copy is
 * read-only.
 */
export function eraseTree(path: string): void {
  if (!isFolder(path)) {
    removeEntry(path);
    return;
  }
  const folders = [path];
  // It grows while it is walked. A folder is only ever added after the one it is in.
  for (const folder of folders) {
    for (const entry of entriesOf(folder)) {
      const child = join(folder, entry.name);
      if (entry.isDirectory()) folders.push(child);
      else removeEntry(child);
    }
  }
  for (const folder of folders.reverse()) attempt(() => { rmdirSync(folder); });

  // Elsewhere the system's own call goes into no link, and it also removes a file
  // whose name is not valid text, which has no path here to remove it by.
  if (process.platform !== "win32") {
    attempt(() => { rmSync(path, { recursive: true, force: true }); });
  }
}

/** A junction and every other kind of link answer no: `lstat` looks at the link itself. */
function isFolder(path: string): boolean {
  return attempt(() => lstatSync(path).isDirectory()) ?? false;
}

/** What is in a folder. On Windows an entry that leads elsewhere, of whichever kind, is a link here and never a directory. */
function entriesOf(folder: string): Dirent[] {
  // One that may not be written keeps its files, and an archive can hold such a folder.
  attempt(() => { chmodSync(folder, 0o700); });
  return attempt(() => readdirSync(folder, { withFileTypes: true })) ?? [];
}

/** Removes a file or a link. Some links to a folder are removed only by `rmdir`, which takes the link and nothing behind it. */
function removeEntry(path: string): void {
  const removed = attempt(() => { unlinkSync(path); return true; });
  if (removed === undefined) attempt(() => { rmdirSync(path); });
}

/** Runs `remove`, and answers nothing where it could not: a file open in another program, a folder that still holds one. */
function attempt<T>(remove: () => T): T | undefined {
  try {
    return remove();
  } catch {
    return undefined;
  }
}
