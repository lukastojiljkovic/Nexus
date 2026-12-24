// The toolset electron-builder makes the AppImage with, minus the shared libraries it
// would copy into it: libappindicator, libindicator, libnotify, libgconf, libXss and
// libXtst, most of them under the LGPL. Nexus asks for none of them by name; Electron
// loads what a desktop has of them from the system, as in the tar.gz.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const DESKTOP = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Copies `toolset` to `out` without its lib/, and leaves the empty lib/x64 electron-builder looks for. */
export function withoutLibraries(toolset, out) {
  rmSync(out, { recursive: true, force: true });
  cpSync(toolset, out, {
    recursive: true,
    // mksquashfs is a link to a script that finds its binary beside itself.
    verbatimSymlinks: true,
    filter: (source) => relative(toolset, source).split(sep)[0] !== "lib",
  });
  mkdirSync(join(out, "lib", "x64"), { recursive: true });
}

/**
 * Fetches the toolset electron-builder.yml names (electron-builder checks its SHA-256)
 * and answers the folder of its copy without the libraries, for APPIMAGE_TOOLS_PATH.
 */
export async function appImageToolsPath() {
  const version = /^ {2}appimage: "([^"]+)"/m.exec(readFileSync(join(DESKTOP, "electron-builder.yml"), "utf8"))?.[1];
  if (version === undefined) throw new Error("appimage-tools: electron-builder.yml names no toolsets.appimage");
  const fromBuilder = createRequire(createRequire(import.meta.url).resolve("electron-builder/package.json"));
  const { Arch } = fromBuilder("builder-util");
  const { mksquashfs } = await fromBuilder("app-builder-lib/out/toolsets/linux.js").getAppImageTools(version, Arch.x64);
  const out = join(DESKTOP, "..", "..", "node_modules", ".cache", "nexus-appimage-tools");
  withoutLibraries(dirname(mksquashfs), out);
  return out;
}

/** The files under usr/lib in an AppImage, which unpacks itself without FUSE. */
function librariesIn(file) {
  const cwd = mkdtempSync(join(tmpdir(), "nexus-appimage-"));
  try {
    const { status, error, stderr } = spawnSync(resolve(file), ["--appimage-extract", "usr/lib/*"], { cwd, encoding: "utf8" });
    if (status !== 0) throw new Error(`${file} did not unpack itself: ${error?.message ?? stderr}`);
    const lib = join(cwd, "squashfs-root", "usr", "lib");
    return existsSync(lib) ? readdirSync(lib, { recursive: true }) : [];
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

/**
 * Reads a built AppImage back: throws unless it starts with the pinned runtime, whose
 * notice and sources the package and the release carry, and holds no library in usr/lib.
 */
export function assertAppImage({ file, runtime, libraries = librariesIn }) {
  const start = Buffer.alloc(runtime.size);
  const fd = openSync(file, "r");
  try {
    readSync(fd, start, 0, start.length, 0);
  } finally {
    closeSync(fd);
  }
  if (createHash("sha256").update(start).digest("hex") !== runtime.sha256) {
    throw new Error(`Packaging check failed: ${file} does not start with type2-runtime ${runtime.release}, whose notice it carries.`);
  }
  const found = libraries(file);
  if (found.length > 0) {
    throw new Error(`Packaging check failed: ${file} carries libraries without a notice:\n  ${found.join("\n  ")}`);
  }
}
