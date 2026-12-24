import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * sharp's platform builds carry libvips and the libraries built into it, several
 * of them under the LGPL and one (cairo) under the MPL 1.1, so every release
 * carries their source as assets: each library's release archive, the patches a
 * build applies, and the build recipes, pinned to the sharp-libvips release the
 * installed sharp uses (`apps/desktop/build/libvips-sources.json`). A sharp bump
 * that moves any of them, or adds a copyleft library, fails here until the pins
 * move with it.
 */
const ROOT = join(import.meta.dirname, "..");
const pins = JSON.parse(readFileSync(join(ROOT, "apps", "desktop", "build", "libvips-sources.json"), "utf8"));
const store = join(ROOT, "node_modules", ".pnpm");

/** Every installed copy of sharp's manifest in pnpm's store. */
function sharpManifests() {
  return readdirSync(store)
    .filter((entry) => entry.startsWith("sharp@"))
    .map((entry) => join(store, entry, "node_modules", "sharp", "package.json"))
    .filter((file) => existsSync(file))
    .map((file) => JSON.parse(readFileSync(file, "utf8")));
}

/** Every sharp platform build's package folder in the store. */
function sharpBuilds() {
  return readdirSync(store)
    .filter((entry) => entry.startsWith("@img+sharp-"))
    .flatMap((entry) => {
      const scope = join(store, entry, "node_modules", "@img");
      return existsSync(scope) ? readdirSync(scope).map((name) => join(scope, name)) : [];
    });
}

/** What every sharp platform build in the store says it holds (its `versions.json`). */
function statedVersions() {
  return sharpBuilds()
    .map((dir) => join(dir, "versions.json"))
    .filter((file) => existsSync(file))
    .map((file) => JSON.parse(readFileSync(file, "utf8")));
}

/** The libraries a build's README licensing table lists under copyleft terms. */
function copyleftLibraries() {
  const names = new Set();
  for (const dir of sharpBuilds()) {
    const readme = join(dir, "README.md");
    if (!existsSync(readme)) continue;
    for (const line of readFileSync(readme, "utf8").split(/\r?\n/)) {
      const row = /^\|\s*([A-Za-z0-9-]+)\s*\|\s*(.+?)\s*\|\s*$/.exec(line);
      if (row !== null && /GPL|Mozilla Public License/.test(row[2])) names.add(row[1]);
    }
  }
  return [...names].sort();
}

/** A library's version in a `versions.json`, whose keys drop the `lib` prefix. */
const versionIn = (versions, name) => versions[name] ?? versions[name.replace(/^lib/, "")];

describe("the libvips sources", () => {
  it("pins the sharp-libvips release the installed sharp uses", () => {
    const manifests = sharpManifests();
    expect(manifests.length).toBeGreaterThan(0);
    for (const manifest of manifests) {
      const libvips = Object.entries(manifest.optionalDependencies ?? {}).filter(([name]) => name.startsWith("@img/sharp-libvips-"));
      expect(libvips.length).toBeGreaterThan(0);
      for (const [, version] of libvips) expect(version).toBe(pins.sharpLibvips);
    }
    const builds = statedVersions();
    expect(builds.length).toBeGreaterThan(0);
    for (const versions of builds) expect(versions.vips).toBe(pins.vips);
  });

  it("has the source archive of every copyleft library the build lists, at the version it states", () => {
    const libraries = copyleftLibraries();
    expect(libraries).toContain("libvips");
    expect(libraries).toContain("cairo");
    const archives = pins.files.filter((file) => file.version !== undefined);
    expect(archives.map((file) => file.component).sort()).toEqual(libraries);
    for (const versions of statedVersions()) {
      for (const archive of archives) expect(archive.version, archive.component).toBe(versionIn(versions, archive.component));
    }
  });

  it("has the recipes of the two builds, at the releases this sharp-libvips names", () => {
    expect(pins.recipes.find((recipe) => recipe.component === "sharp-libvips").ref).toBe(`v${pins.sharpLibvips}`);
    expect(pins.recipes.find((recipe) => recipe.component === "build-win64-mxe").ref).toBe(`v${pins.vips}`);
  });
});
