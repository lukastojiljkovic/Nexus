#!/usr/bin/env node
/**
 * The Security workflow's build-toolchain dependency scan.
 *
 * The shipped side of the tree is guarded by a plain `pnpm audit --prod
 * --audit-level low` with no exceptions of any kind. This scan covers what is
 * left — the build toolchain, plus electron itself, a devDependency that very
 * much ships — and it is the only place an exception may exist.
 *
 * It exists as a script rather than a flag because pnpm has no way to skip an
 * advisory for a single run: `--ignore` WRITES `auditConfig.ignoreGhsas` into
 * pnpm-workspace.yaml, and that key then applies to every audit invocation
 * including the shipped-dependency one. An allow-list here cannot reach that
 * scan, which is the whole point.
 *
 * The allow-list, the reasoning behind each entry and the rules that apply it
 * are in `toolchain-allowlist.mjs`. This file only runs the audit and reports,
 * and it runs whenever it is loaded: nothing here asks whether it is the entry
 * point, because a wrong answer to that would pass the job without an audit.
 */

import { exec } from "node:child_process";
import { promisify } from "node:util";

import { advisoriesOf, judge } from "./toolchain-allowlist.mjs";

/** Runs the audit and returns its JSON report. A non-zero exit is expected whenever findings exist. */
async function runAudit() {
  // Through a shell, and deliberately: pnpm is a `.cmd` shim on Windows, which
  // Node refuses to spawn directly. The command is a fixed literal with no
  // interpolation, so there is nothing for a shell to mis-parse.
  const { stdout } = await promisify(exec)("pnpm audit --json", {
    maxBuffer: 32 * 1024 * 1024,
  }).catch((error) => {
    // `pnpm audit` exits non-zero when it finds anything, which is the normal
    // case here — the report is still on stdout. A genuinely broken run gives
    // us no stdout to parse, and that must not pass silently.
    if (error.stdout) return { stdout: error.stdout };
    throw error;
  });
  return JSON.parse(stdout);
}

const { tolerated, blocking, stale } = judge(advisoriesOf(await runAudit()));

for (const { advisory, allowance } of tolerated) {
  console.log(`· tolerated  ${advisory.github_advisory_id}  ${advisory.module_name}  — ${allowance.retireWhen}`);
}
for (const { advisory, reason } of blocking) {
  console.error(
    `::error::${advisory.severity} in ${advisory.module_name} ` +
      `(${advisory.vulnerable_versions}) — ${advisory.github_advisory_id}: ${advisory.title} — ${reason}`,
  );
}
for (const entry of stale) {
  console.error(
    `::error::${entry.ghsa} (${entry.package}) no longer appears in the audit. ` +
      `Its allowance in .github/scripts/toolchain-allowlist.mjs is spent — delete it.`,
  );
}

if (blocking.length > 0 || stale.length > 0) process.exit(1);

console.log(
  `Build toolchain: no blocking advisories (${tolerated.length} tolerated, each documented in toolchain-allowlist.mjs).`,
);
