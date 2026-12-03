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

  it("is exactly the dependency review's allow-ghsas", () => {
    const yml = readFileSync(join(REPO_ROOT, ".github/workflows/dependency-review.yml"), "utf8");
    const block = /allow-ghsas: >-\r?\n((?:[ \t]+GHSA[^\r\n]*\r?\n)+)/.exec(yml);
    expect(block).not.toBeNull();
    const allowed = block[1].split(/[\s,]+/).filter(Boolean).sort();
    expect(allowed).toEqual(ALLOWED.map((e) => e.ghsa).sort());
  });
});
