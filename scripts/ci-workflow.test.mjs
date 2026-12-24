import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * The guard over the failure that made this file necessary: a gate that exists,
 * is wired into `package.json`, carries its own unit tests — and runs on nobody
 * machine but the author's.
 *
 * `.github/workflows/ci.yml` invoked `pnpm check:colours` and nothing else for
 * months. `check:contrast`, `check:css`, `check:strings` and `check:tokens`
 * were all written, all green locally, all absent from every pull request.
 * That is DC-08 in its purest form: a rule applied on one path is present, not
 * applied. Nothing about a green CI run looked different, because a gate's
 * whole job is to be silent.
 *
 * So the enumeration is derived, never listed here. Adding `check:whatever` to
 * `package.json` fails this test until CI runs it — which is the only ordering
 * that cannot be forgotten, since the next gate will be written by someone who
 * has never read this comment.
 */
describe("the CI workflow", () => {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const workflow = readFileSync(join(root, ".github", "workflows", "ci.yml"), "utf8");
  const gates = Object.keys(pkg.scripts).filter((name) => name.startsWith("check:"));

  it("has static gates to run at all", () => {
    // Guards the guard: if the filter ever matched nothing, every assertion
    // below would pass over an empty list and this file would prove nothing.
    expect(gates.length).toBeGreaterThanOrEqual(5);
  });

  it.each(gates)("runs %s", (gate) => {
    expect(workflow).toContain(`- run: pnpm ${gate}`);
  });

  it("still runs the four expensive checks the gates are cheap in front of", () => {
    for (const step of ["build", "typecheck", "lint", "test"]) {
      expect(workflow).toContain(`- run: pnpm ${step}`);
    }
  });
});

/**
 * Supply-chain pinning, asserted over EVERY workflow rather than the one above.
 *
 * A tag is a mutable pointer, and in March 2025 that stopped being theoretical:
 * an attacker repointed every tag of `tj-actions/changed-files` — years-old
 * ones included — at a single commit that printed CI secrets into the build log
 * (CVE-2025-30066). Everyone who had written `@v35` was running it within
 * minutes, with no change on their side to review.
 *
 * The test is here and not in a `check:actions-pinning` script because the rule
 * is three lines of regex over two files; a gate with its own npm script, its
 * own CLI and its own test file would be more ceremony than rule. It reads
 * every workflow by directory listing, so a third file added later is covered
 * on the day it appears rather than on the day somebody remembers this one.
 */
describe("every workflow pins its actions", () => {
  const dir = join(root, ".github", "workflows");
  const files = readdirSync(dir).filter((name) => /\.ya?ml$/.test(name));

  it("has workflows to check", () => {
    expect(files.length).toBeGreaterThanOrEqual(2);
  });

  it.each(files)("%s uses only 40-hex SHAs", (name) => {
    const uses = readFileSync(join(dir, name), "utf8")
      .split(/\r?\n/)
      .map((line) => /^\s*-?\s*uses:\s*(\S+)/.exec(line)?.[1])
      .filter((ref) => ref !== undefined);

    expect(uses.length).toBeGreaterThan(0);
    for (const ref of uses) {
      // `owner/repo@<40 hex>`. A tag, a branch or a short SHA all fail.
      expect(ref, `${name}: ${ref} is not pinned to a full commit SHA`).toMatch(
        /^[^@]+@[0-9a-f]{40}$/,
      );
    }
  });

  it.each(files)("%s labels each pin with the tag it came from", (name) => {
    // A bare SHA bump is unreviewable; `# v7` → `# v8` is not. This is the
    // difference between a pin that stays current and one nobody dares touch.
    for (const line of readFileSync(join(dir, name), "utf8").split(/\r?\n/)) {
      if (!/^\s*-?\s*uses:/.test(line)) continue;
      expect(line, `${name}: ${line.trim()} has no version comment`).toMatch(/#\s*v?\d/);
    }
  });

  // A bump that misses one step leaves two versions of an action running side by
  // side, and nothing fails: that is how old pins survive. The rule is per
  // REPOSITORY, because `github/codeql-action/init` and `.../analyze` come from
  // one, and the analysis fails when their versions differ.
  it("pins each action's repository to one SHA under one label", () => {
    const pins = new Map();
    for (const name of files) {
      const text = readFileSync(join(dir, name), "utf8");
      for (const [, repository, pin] of text.matchAll(
        /^\s*-?\s*uses:\s*([^/\s]+\/[^/@\s]+)[^@\s]*@(\S+\s+#.*?)\s*$/gm,
      )) {
        pins.set(repository, (pins.get(repository) ?? new Set()).add(pin));
      }
    }
    expect(pins.get("actions/checkout")).toBeDefined();
    const split = [...pins].filter(([, found]) => found.size > 1);
    expect(split.map(([repository, found]) => `${repository}: ${[...found].join(" and ")}`)).toEqual(
      [],
    );
  });
});

/**
 * What a job leaves behind for the steps after it: the token a checkout keeps,
 * and the store a release build could restore. Both are options whose default
 * is the wrong one here, so a step added without them looks finished.
 */
describe("every workflow turns off the defaults it must not have", () => {
  const dir = join(root, ".github", "workflows");
  const files = readdirSync(dir).filter((name) => /\.ya?ml$/.test(name));

  /** Every step of one workflow that uses `action`, as text. A step starts at six spaces and a dash. */
  const stepsUsing = (name, action) =>
    readFileSync(join(dir, name), "utf8")
      .split(/^ {6}- /m)
      .filter((step) => new RegExp(`^\\s*uses:\\s*${action}@`, "m").test(step));

  it("keeps no checkout's token for the later steps", () => {
    const checkouts = files.flatMap((name) =>
      stepsUsing(name, "actions/checkout").map((step) => ({ name, step })),
    );
    // Every `uses:` line is one of the steps found, so none is outside the rule.
    const lines = files.flatMap(
      (name) =>
        readFileSync(join(dir, name), "utf8").match(/^\s*-?\s*uses:\s*actions\/checkout@/gm) ?? [],
    );
    expect(checkouts).toHaveLength(lines.length);
    expect(checkouts.length).toBeGreaterThan(0);
    const keeping = checkouts.filter(({ step }) => !/^ +persist-credentials: false\s*$/m.test(step));
    expect(keeping.map(({ name }) => name)).toEqual([]);
  });

  it("restores no package store in a release build", () => {
    const release = readFileSync(join(dir, "release.yml"), "utf8");
    // `cache:` is an input of both setup-node and pnpm/action-setup.
    expect(release).not.toMatch(/^\s+cache:/m);
    expect(release).not.toMatch(/^\s*-?\s*uses:\s*actions\/cache\b/m);
    const steps = stepsUsing("release.yml", "actions/setup-node");
    expect(steps.length).toBeGreaterThan(0);
    for (const step of steps) expect(step).toMatch(/^ +package-manager-cache: false\s*$/m);
  });
});

/**
 * The macOS app of 3.0.0 did not open on any Mac: the fuses are written into
 * Electron's framework after Electron's own signature, and nothing signed the
 * app again. Every step was green, because the job only looked whether a dmg
 * existed. Both halves are held here: the app is signed after the fuses, and the
 * finished dmg is checked before the job hands it on.
 */
describe("the macOS package", () => {
  const builder = readFileSync(join(root, "apps", "desktop", "electron-builder.yml"), "utf8");
  const release = readFileSync(join(root, ".github", "workflows", "release.yml"), "utf8");
  /** The jobs of the release, each with its own lines. */
  const jobs = Object.fromEntries(
    release.slice(release.indexOf("\njobs:")).split(/^ {2}(?=[\w-]+:\s*$)/m).slice(1).map((job) => [job.slice(0, job.indexOf(":")), job]),
  );
  const macos = jobs.macos ?? "";
  const steps = macos.split(/^ {6}- /m).slice(1);
  const stepWith = (text) => steps.findIndex((step) => step.includes(text));

  it("is signed after its fuses are written, with no certificate", () => {
    expect(builder).toMatch(/^electronFuses:\s*$/m);
    const mac = /^mac:\r?\n([\s\S]*?)(?=^\S)/m.exec(builder)?.[1] ?? "";
    // `null` means that nothing signs; "-" is codesign's ad-hoc identity.
    expect(/^ {2}identity:\s*(\S+)/m.exec(mac)?.[1]).toBe('"-"');
  });

  it("is checked as the finished dmg, after it is built and before it is handed on", () => {
    const built = stepWith("pnpm --filter @nexus/desktop dist");
    const checked = stepWith("node scripts/check-macos-app.mjs");
    const uploaded = steps.findIndex((step) => /^ +path: \|\s*\r?\n +apps\/desktop\/release\/\*\.dmg/m.test(step));
    expect(built).toBeGreaterThan(-1);
    expect(uploaded).toBeGreaterThan(-1);
    expect(checked).toBeGreaterThan(built);
    expect(checked).toBeLessThan(uploaded);
  });

  it("stops the release when its check is red: nothing may turn that into a note", () => {
    const step = steps[stepWith("node scripts/check-macos-app.mjs")] ?? "";
    // The whole step, so that neither a condition nor anything after the command can get in unseen.
    expect(step.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== "" && !line.startsWith("#"))).toEqual([
      "name: Check the app in the dmg",
      expect.stringMatching(/^timeout-minutes: \d+$/),
      'run: node scripts/check-macos-app.mjs --dmg apps/desktop/release --report "$RUNNER_TEMP/macos-app"',
    ]);
    // Nor a job that passes although one of its steps failed.
    expect(release).not.toContain("continue-on-error");
  });

  it("is what the signing and publishing jobs wait for", () => {
    for (const job of ["sign", "publish"]) {
      const needs = new RegExp(`^ {2}${job}:[\\s\\S]*?^ {4}needs: \\[(.*)\\]`, "m").exec(release)?.[1] ?? "";
      expect(needs.split(/, */)).toContain("macos");
    }
  });

  it("can be built and checked by hand before a tag exists, and that publishes nothing", () => {
    const starts = /^on:\r?\n([\s\S]*?)(?=^\S)/m.exec(release)?.[1] ?? "";
    expect(starts.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== "" && !line.startsWith("#"))).toEqual([
      "push:",
      'tags: ["v*"]',
      "workflow_dispatch:",
    ]);
    // A start by hand can name a tag as well, so what is for a tag alone asks how the run began, never what it runs on.
    const onTag = "if: github.event_name == 'push'";
    const conditions = (text, indent) => [...text.matchAll(new RegExp(`^ {${indent}}(if: .*?)\\s*$`, "gm"))].map((match) => match[1]);
    expect(Object.fromEntries(Object.entries(jobs).map(([name, job]) => [name, conditions(job, 4)]))).toEqual({
      windows: [onTag],
      linux: [onTag],
      macos: [],
      sign: [onTag],
      publish: [onTag],
    });
    const named = (step) => /^(?:name|id|uses|run): (.*?)\s*$/m.exec(step)?.[1] ?? step;
    expect(steps.flatMap((step) => conditions(step, 8).map((condition) => [named(step), condition]))).toEqual([
      ["The tag matches the application version", onTag],
      ["Keep what a failed check saw", "if: failure()"],
      ["upload", onTag],
    ]);
  });
});
