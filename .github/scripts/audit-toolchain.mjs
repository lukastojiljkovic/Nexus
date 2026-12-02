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
 * SEC-SC-04 makes the dependency scan a blocking gate; SEC-VER-03 sets the bar
 * it blocks at — "any known-exploitable dependency vulnerability". Deciding
 * that a given advisory is not exploitable in this repo is a human judgement,
 * so each entry below has to carry the reasoning and the condition that ends
 * it. An entry that stops matching is itself a failure: upstream has moved and
 * the excuse must go, rather than sit here forever unread.
 */

import { exec } from "node:child_process";
import { promisify } from "node:util";

const MINIMUM_SEVERITY = ["high", "critical"];

/** What retires every `tar` entry below: the same event ends all of them. */
const TAR_RETIRES = "app-builder-lib and node-gyp depend on tar 8, or a tar 7 release carries the fix";

/**
 * Advisories this scan tolerates, each with why it is not exploitable here and
 * what retires it.
 *
 * **Empty on 2026-08-07, and that is the healthy state.** The one entry it
 * carried — `GHSA-mh99-v99m-4gvg` on `brace-expansion` — argued that the fix
 * had shipped on 5.x alone and could therefore never reach the 1.x/2.x lines
 * `minimatch@3` and `minimatch@5/9` accept. Upstream has since backported it
 * (1.1.18, 2.1.4), the overrides in `pnpm-workspace.yaml` moved past it, and
 * the advisory stopped appearing at all — at which point this script failed the
 * job on the SPENT allowance rather than letting the excuse sit here unread,
 * which is exactly what it was built to do.
 *
 * **One entry from 2026-10-05**, `GHSA-ch52-4w7c-c8xp` on
 * `http-cache-semantics`, an advisory with no fix to move to. Upstream withdrew
 * it on 2026-10-28, the audit stopped reporting it, and the job failed on the
 * spent allowance a second time. It was deleted on 2026-12-02.
 *
 * **Eighteen entries since 2026-12-02, all on `tar`, and they are one
 * judgement.** Nineteen node-tar advisories published on 2026-12-01 and
 * 2026-12-02 have no fix on the 7.x line. Eighteen are high and are listed
 * below; the nineteenth is moderate, which is under this scan's bar. Their
 * fixes are in tar 8 alone, and tar 8 is a different API: promises and web
 * streams, where 7 has Node streams. Both packages that bring tar into this
 * tree, app-builder-lib (up to 26.18.1) and node-gyp (up to 13.1.0), ask for
 * `^7.5.x` and call the 7 API, so an override to 8 would break the build
 * instead of patching it.
 *
 * What makes them tolerable is who writes the archive. Every one of them needs
 * tar to read an archive that an attacker wrote, or, in the one packing case,
 * to pack a file that an attacker named. At build time tar has three uses here:
 *
 *   - app-builder-lib PACKS the Linux tar.gz from this repository's own build
 *     output (`out/targets/archive.js`).
 *   - app-builder-lib UNPACKS electron-builder's own tool archives: NSIS, 7zip,
 *     the AppImage runtime and the icon bundle. Each is checked against a
 *     SHA-256 written in app-builder-lib before it is unpacked
 *     (`out/toolsets/`, `out/util/electronGet.js`).
 *   - node-gyp unpacks Node's header archive when it compiles a native addon,
 *     and nothing here compiles one: `npmRebuild: false` in
 *     `electron-builder.yml`, and `allowBuilds` in `pnpm-workspace.yaml`.
 *
 * So no archive from a user, and none from the network without a pinned
 * digest, reaches this copy of tar. The copy that SHIPPED, through
 * node-llama-cpp > cmake-js, gets no allowance: an override in
 * `pnpm-workspace.yaml` takes it out of the tree, and the shipped scan has no
 * exceptions.
 *
 * It is one entry per advisory because the spent-allowance check works per
 * entry: when upstream withdraws one of these, or a release moves past it,
 * that entry fails the job and must be deleted.
 */
const ALLOWED = [
  // Extraction leaves the extraction directory through a symlink in the archive.
  { ghsa: "GHSA-mhqm-9wj8-w7r4", package: "tar", retireWhen: TAR_RETIRES },
  { ghsa: "GHSA-jmj2-9c5q-vw73", package: "tar", retireWhen: TAR_RETIRES },
  { ghsa: "GHSA-hqgx-p3r3-2cfg", package: "tar", retireWhen: TAR_RETIRES },
  { ghsa: "GHSA-gvrf-jx37-rjv5", package: "tar", retireWhen: TAR_RETIRES },
  { ghsa: "GHSA-6wwr-g865-f46r", package: "tar", retireWhen: TAR_RETIRES },
  { ghsa: "GHSA-4pf9-5fpx-xmr6", package: "tar", retireWhen: TAR_RETIRES },
  { ghsa: "GHSA-3wwj-8j6r-q339", package: "tar", retireWhen: TAR_RETIRES },
  // A crafted header is parsed as something else: NUL bytes in names, PAX
  // records split on newlines, a PAX size applied to the wrong entry, and a
  // global PAX header that injects a link target.
  { ghsa: "GHSA-wpwg-r92p-fjjh", package: "tar", retireWhen: TAR_RETIRES },
  { ghsa: "GHSA-rgjp-p5j7-w36x", package: "tar", retireWhen: TAR_RETIRES },
  { ghsa: "GHSA-qv2w-fc3h-pm27", package: "tar", retireWhen: TAR_RETIRES },
  { ghsa: "GHSA-ffhw-4r4q-5cwv", package: "tar", retireWhen: TAR_RETIRES },
  // The packing case as well as a parsing one: a newline in a file name is
  // written into the PAX header as it is, and read back as a forged record.
  { ghsa: "GHSA-mpg7-vg3p-wc3m", package: "tar", retireWhen: TAR_RETIRES },
  // A crafted archive hangs the extraction, crashes the process, or exhausts
  // its memory or CPU.
  { ghsa: "GHSA-25mm-r35j-6hgm", package: "tar", retireWhen: TAR_RETIRES },
  { ghsa: "GHSA-98v3-7xjr-fg83", package: "tar", retireWhen: TAR_RETIRES },
  { ghsa: "GHSA-72fp-85cc-g945", package: "tar", retireWhen: TAR_RETIRES },
  { ghsa: "GHSA-7c32-79xj-j3jp", package: "tar", retireWhen: TAR_RETIRES },
  { ghsa: "GHSA-xm6h-2993-3ch9", package: "tar", retireWhen: TAR_RETIRES },
  { ghsa: "GHSA-9hmx-4f52-v64x", package: "tar", retireWhen: TAR_RETIRES },
];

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

const report = await runAudit();
const advisories = Object.values(report.advisories ?? {});

const blocking = [];
const matched = new Set();

for (const advisory of advisories) {
  if (!MINIMUM_SEVERITY.includes(advisory.severity)) continue;
  const id = advisory.github_advisory_id;
  const allowance = ALLOWED.find((entry) => entry.ghsa === id);
  if (allowance) {
    matched.add(id);
    console.log(`· tolerated  ${id}  ${advisory.module_name}  — ${allowance.retireWhen}`);
    continue;
  }
  blocking.push(advisory);
}

for (const advisory of blocking) {
  console.error(
    `::error::${advisory.severity} in ${advisory.module_name} ` +
      `(${advisory.vulnerable_versions}) — ${advisory.github_advisory_id}: ${advisory.title}`,
  );
}

const stale = ALLOWED.filter((entry) => !matched.has(entry.ghsa));
for (const entry of stale) {
  console.error(
    `::error::${entry.ghsa} (${entry.package}) no longer appears in the audit. ` +
      `Its allowance in .github/scripts/audit-toolchain.mjs is spent — delete it.`,
  );
}

if (blocking.length > 0 || stale.length > 0) process.exit(1);

console.log(
  `Build toolchain: no blocking advisories (${matched.size} tolerated, each documented in this script).`,
);
