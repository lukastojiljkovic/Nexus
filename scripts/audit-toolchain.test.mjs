import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { ALLOWED, advisoriesOf, judge } from "../.github/scripts/toolchain-allowlist.mjs";

/**
 * The Security workflow's build-toolchain scan lives in `.github/scripts/`, out
 * of this project's reach, so its tests live here. They import the allow-list
 * module, never `audit-toolchain.mjs`, which runs the audit when it is loaded.
 * An allowance is a judgement
 * about ONE package reached through named dependants, with no fix it can take;
 * each test below names a way the excuse could outlive that judgement.
 */

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const ENTRY = {
  ghsa: "GHSA-aaaa-bbbb-cccc",
  package: "tar",
  via: ["app-builder-lib", "node-gyp"],
  patched: ">=8.0.0",
  retireWhen: "a test fixture retires never",
};

/** One advisory as `pnpm audit --json` reports it, with the fields the scan reads. */
function advisory(overrides = {}) {
  return {
    github_advisory_id: ENTRY.ghsa,
    module_name: "tar",
    severity: "high",
    title: "fixture",
    vulnerable_versions: "<8.0.0",
    patched_versions: ">=8.0.0",
    findings: [
      {
        version: "7.5.24",
        paths: [
          "apps__desktop>electron-builder>app-builder-lib>tar",
          "apps__desktop>electron-builder>app-builder-lib>@electron/rebuild>node-gyp>tar",
        ],
      },
    ],
    ...overrides,
  };
}

describe("judge", () => {
  it("tolerates an allowed advisory reached only through its listed dependants", () => {
    const verdict = judge([advisory()], [ENTRY]);
    expect(verdict.blocking).toEqual([]);
    expect(verdict.stale).toEqual([]);
    expect(verdict.tolerated.map((t) => t.advisory.github_advisory_id)).toEqual([ENTRY.ghsa]);
  });

  it("blocks a high advisory nothing allows", () => {
    const verdict = judge([advisory({ github_advisory_id: "GHSA-zzzz-zzzz-zzzz" })], [ENTRY]);
    expect(verdict.blocking).toHaveLength(1);
    expect(verdict.blocking[0].reason).toMatch(/no allowance/);
  });

  it("does not judge an advisory below high", () => {
    const verdict = judge([advisory({ github_advisory_id: "GHSA-zzzz-zzzz-zzzz", severity: "moderate" })], []);
    expect(verdict.blocking).toEqual([]);
    expect(verdict.tolerated).toEqual([]);
  });

  it("blocks an allowed id found on another package", () => {
    const verdict = judge([advisory({ module_name: "minizlib" })], [ENTRY]);
    expect(verdict.blocking).toHaveLength(1);
    expect(verdict.blocking[0].reason).toMatch(/minizlib/);
  });

  it("blocks an allowed advisory reached through a dependant its allowance does not name", () => {
    const verdict = judge(
      [
        advisory({
          findings: [
            {
              version: "7.5.24",
              paths: [
                "apps__desktop>electron-builder>app-builder-lib>tar",
                "apps__desktop>some-new-tool>tar",
              ],
            },
          ],
        }),
      ],
      [ENTRY],
    );
    expect(verdict.blocking).toHaveLength(1);
    expect(verdict.blocking[0].reason).toMatch(/some-new-tool>tar/);
  });

  it("blocks an allowed advisory when upstream names a different fix", () => {
    const verdict = judge([advisory({ patched_versions: ">=7.5.25 <8.0.0 || >=8.0.0" })], [ENTRY]);
    expect(verdict.blocking).toHaveLength(1);
    expect(verdict.blocking[0].reason).toMatch(/>=7\.5\.25/);
  });

  it("blocks an allowed advisory whose findings name no path to check", () => {
    const verdict = judge([advisory({ findings: [] })], [ENTRY]);
    expect(verdict.blocking).toHaveLength(1);
    expect(verdict.blocking[0].reason).toMatch(/no dependency path/);
  });

  it("reports an allowance the audit no longer shows as spent", () => {
    const verdict = judge([], [ENTRY]);
    expect(verdict.stale).toEqual([ENTRY]);
  });
});

describe("advisoriesOf", () => {
  it("reads the advisories table of a report", () => {
    expect(advisoriesOf({ advisories: { 1: advisory() } })).toEqual([advisory()]);
    expect(advisoriesOf({ advisories: {} })).toEqual([]);
  });

  // With an empty allow-list nothing can be spent, so a report that is not an
  // audit at all would otherwise read as „no advisories" and pass.
  it("refuses a report with no advisories table", () => {
    expect(() => advisoriesOf({ error: { code: "ERR_PNPM_AUDIT_BAD_RESPONSE" } })).toThrow(/no advisories table/);
    expect(() => advisoriesOf({ advisories: null })).toThrow(/no advisories table/);
    expect(() => advisoriesOf(null)).toThrow(/no advisories table/);
  });
});

describe("the live allow-list", () => {
  it("gives every entry the dependants it covers, the fix it waits for and what retires it", () => {
    for (const entry of ALLOWED) {
      expect(entry.ghsa).toMatch(/^GHSA(-[23456789cfghjmpqrvwx]{4}){3}$/);
      expect(entry.package).not.toBe("");
      expect(entry.via.length).toBeGreaterThan(0);
      expect(entry.patched).not.toBe("");
      expect(entry.retireWhen).not.toBe("");
    }
    expect(new Set(ALLOWED.map((e) => e.ghsa)).size).toBe(ALLOWED.length);
  });

  // Three scanners read this tree, and an exception the toolchain audit makes
  // has to be made in all three or one of them goes red on a judgement the
  // other two already accept. The lists are kept by hand, so they are compared.
  it("is mirrored in osv-scanner.toml", () => {
    const osv = readFileSync(join(REPO_ROOT, "osv-scanner.toml"), "utf8");
    const ignored = new Set([...osv.matchAll(/^id = "(GHSA-[^"]+)"/gm)].map((m) => m[1]));
    expect(ALLOWED.map((e) => e.ghsa).filter((id) => !ignored.has(id))).toEqual([]);
  });

  // The other direction. An entry of the allow-list that the audit no longer
  // reports fails the Security workflow as spent, but an entry that only
  // osv-scanner.toml has is below the audit's bar, and it would stay there
  // unseen after the copy it excuses is gone. So each of those is checked
  // against the lockfile here, with the range from its advisory.
  it("leaves nothing in osv-scanner.toml that the tree no longer needs", () => {
    const ranges = {
      "GHSA-p96f-8xj2-g85p": { package: "tar", from: "7.0.0", below: "8.0.0" },
      "GHSA-g3hv-75wg-m249": { package: "minimatch", from: "7.0.0", below: "11.0.1" },
      "GHSA-c859-jr93-m5j4": { package: "minimatch", from: "7.4.0", below: "11.0.8" },
      "GHSA-c6wh-w8c3-cv3g": { package: "glob", from: "0.0.0", below: "14.0.6" },
    };
    const osv = readFileSync(join(REPO_ROOT, "osv-scanner.toml"), "utf8");
    // Every `id` key, whatever its prefix or spacing: a CVE- or GO- entry
    // must meet the same rule as a GHSA- one.
    const ignored = [...osv.matchAll(/^\s*id\s*=\s*["']([^"']+)["']/gm)].map((m) => m[1]);
    expect(new Set(ignored).size).toBe(ignored.length);
    // A new entry needs its range above, and a removed one takes its range with it.
    const allowed = new Set(ALLOWED.map((e) => e.ghsa));
    expect(ignored.filter((id) => !allowed.has(id)).sort()).toEqual(Object.keys(ranges).sort());

    const lockfile = readFileSync(join(REPO_ROOT, "pnpm-lock.yaml"), "utf8");
    const before = (a, b) => a.localeCompare(b, "en", { numeric: true }) < 0;
    for (const [id, range] of Object.entries(ranges)) {
      const installed = [
        ...lockfile.matchAll(new RegExp(`^ {2}${range.package}@(\\d+\\.\\d+\\.\\d+):`, "gm")),
      ].map((m) => m[1]);
      expect(
        installed.filter((version) => !before(version, range.from) && before(version, range.below)),
        `${id}: no installed ${range.package} is in its range (${installed.join(", ")}); delete the entry`,
      ).not.toEqual([]);
    }
  });

  // The one entry that is not „no fix the tree can take" but „the flaw is not
  // in this copy": plist gained its binary parser in 5.0.0, and that parser is
  // what the advisory is about.
  it("excuses plist only while no installed copy has a binary parser", () => {
    const lockfile = readFileSync(join(REPO_ROOT, "pnpm-lock.yaml"), "utf8");
    const majors = [...lockfile.matchAll(/^ {2}plist@(\d+)\./gm)].map((m) => Number(m[1]));
    expect(majors).not.toEqual([]);
    expect(majors.filter((major) => major >= 5)).toEqual([]);
  });

  it("is exactly the dependency review's allow-ghsas", () => {
    const yml = readFileSync(join(REPO_ROOT, ".github/workflows/dependency-review.yml"), "utf8");
    const block = /allow-ghsas: >-\r?\n((?:[ \t]+GHSA[^\r\n]*\r?\n)+)/.exec(yml);
    expect(block).not.toBeNull();
    const allowed = block[1].split(/[\s,]+/).filter(Boolean).sort();
    expect(allowed).toEqual(ALLOWED.map((e) => e.ghsa).sort());
  });
});
