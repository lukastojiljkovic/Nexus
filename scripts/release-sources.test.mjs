import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { SOURCES_ARCHIVE, readSupplement } from "../apps/desktop/scripts/third-party.mjs";

/**
 * The sources a notice promises (`sources` in third-party.json names their pins)
 * are what the release workflow fetches, checks and attaches, as one archive.
 */
const ROOT = join(import.meta.dirname, "..");
const BUILD = join(ROOT, "apps", "desktop", "build");
const release = readFileSync(join(ROOT, ".github", "workflows", "release.yml"), "utf8");
const supplement = readSupplement();
const pinned = [...supplement.sourcesOf.keys()];
const pins = pinned.map((file) => JSON.parse(readFileSync(join(BUILD, file), "utf8")));

describe("the sources a release attaches", () => {
  it("are those of every record that names some", () => {
    expect(pinned).toEqual(["appimage-runtime-sources.json", "libvips-sources.json", "nsis-sources.json"]);
    expect([...release.matchAll(/apps\/desktop\/build\/([a-z-]+-sources\.json)/g)].map(([, file]) => file).sort()).toEqual(pinned);
  });

  it("are pinned: each file by its address and SHA-256, each recipe by its commit, and no two under one name", () => {
    const entries = pins.flatMap(({ files, recipes }) => [...files, ...recipes]);
    expect(new Set(entries.map(({ file }) => file)).size).toBe(entries.length);
    for (const { file } of entries) expect(file).toMatch(/^[A-Za-z0-9][A-Za-z0-9._-]*$/);
    for (const { file, sha256, url } of pins.flatMap(({ files }) => files)) {
      expect(url, file).toMatch(/^https:\/\//);
      expect(sha256, file).toMatch(/^[0-9a-f]{64}$/);
    }
    for (const { commit, file, repository } of pins.flatMap(({ recipes }) => recipes)) {
      expect(repository, file).toMatch(/^https:\/\/github\.com\/[^/]+\/[^/]+\.git$/);
      expect(commit, file).toMatch(/^[0-9a-f]{40}$/);
      expect(file).toMatch(/\.tar\.gz$/);
    }
  });

  it("are fetched, checked against the pins, attested and attached by the release workflow, as one named file", () => {
    expect(release).toMatch(/\.files\[\]/);
    expect(release).toMatch(/sha256sum --check --strict/);
    // A recipe is the commit it was pinned to, never a moving branch head.
    expect(release).toMatch(/\.recipes\[\]/);
    expect(release).toMatch(/rev-parse FETCH_HEAD\)" = "\$commit"/);
    const publish = release.slice(release.indexOf("\n  publish:"));
    expect(release).toContain(`--file "release-docs/${SOURCES_ARCHIVE}"`);
    const tick = "\\`";
    expect(release).toContain(`attached as ${tick}${SOURCES_ARCHIVE}${tick}.`);
    expect(publish.split("\n").filter((line) => line.trim().replace(/ \\$/, "") === `release-docs/${SOURCES_ARCHIVE}`)).toHaveLength(2);
    // The job that publishes takes files out of `release-docs` by name only: a file
    // with an installer's name in there must not reach the release page.
    expect(publish).not.toMatch(/release-docs\/\S*\*/);
  });

  it("are described in the notice of the record that names them, and all together in SOURCES.txt", () => {
    for (const [index, file] of pinned.entries()) {
      const notice = supplement.sourcesOf.get(file);
      expect(notice).toContain(SOURCES_ARCHIVE);
      for (const entry of [...pins[index].files, ...pins[index].recipes]) expect(notice, file).toContain(entry.file);
      expect(supplement.sources).toContain(notice);
    }
  });
});
