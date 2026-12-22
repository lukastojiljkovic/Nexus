/**
 * The build-toolchain audit's allow-list, and the judgement that applies it.
 * `audit-toolchain.mjs` runs the audit; this module only decides, so its
 * tests (`scripts/audit-toolchain.test.mjs`) can import it without running
 * anything. The runner is kept apart on purpose: a guard asking „am I the entry
 * point" fails OPEN when it answers wrongly, and for a required security gate
 * that is a green job that audited nothing.
 *
 * SEC-SC-04 makes the dependency scan a blocking gate; SEC-VER-03 sets the bar
 * it blocks at — "any known-exploitable dependency vulnerability". Deciding
 * that a given advisory is not exploitable in this repo is a human judgement,
 * so each entry below has to carry the reasoning and the condition that ends
 * it. An entry that stops matching is itself a failure: upstream has moved and
 * the excuse must go, rather than sit here forever unread.
 *
 * The judgement is narrower than an advisory id, so the match is too. An entry
 * names its `package`, the dependants it was judged `via`, and the `patched`
 * range upstream gave when it was judged. The advisory blocks again when it is
 * found on another package, when a dependency path reaches the package through
 * a dependant the entry does not name, or when upstream names a different fix:
 * the first two are copies nobody judged, and the third means a release the
 * tree may be able to take now exists, which a lockfile never moves to by
 * itself while the old version still satisfies its range.
 *
 * The tests also hold the two hand-kept mirrors of this list to it:
 * `osv-scanner.toml`, and `allow-ghsas` in
 * `.github/workflows/dependency-review.yml`.
 */

const MINIMUM_SEVERITY = ["high", "critical"];

/** The dependants that bring `tar` 7 into the build toolchain. */
const TAR_VIA = ["app-builder-lib", "node-gyp"];

/** What retires every `tar` entry below: the same event ends all of them. */
const TAR_RETIRES = "app-builder-lib and node-gyp accept the fixed tar, or a tar 7 release carries the fix";

/** One `tar` entry: the shared judgement, with the fix upstream named for it. */
const tar = (ghsa, patched = ">=8.0.0") => ({ ghsa, package: "tar", via: TAR_VIA, patched, retireWhen: TAR_RETIRES });

/**
 * Advisories the build-toolchain scan tolerates, each with why it is not
 * exploitable here and what retires it.
 *
 * **Empty on 2026-08-07, and that is the healthy state.** The one entry it
 * carried — `GHSA-mh99-v99m-4gvg` on `brace-expansion` — argued that the fix
 * had shipped on 5.x alone and could therefore never reach the 1.x/2.x lines
 * `minimatch@3` and `minimatch@5/9` accept. Upstream has since backported it
 * (1.1.18, 2.1.4), the overrides in `pnpm-workspace.yaml` moved past it, and
 * the advisory stopped appearing at all — at which point the scan failed the
 * job on the SPENT allowance rather than letting the excuse sit here unread,
 * which is exactly what it was built to do.
 *
 * **One entry from 2026-10-05**, `GHSA-ch52-4w7c-c8xp` on
 * `http-cache-semantics`, an advisory with no fix to move to. Upstream withdrew
 * it on 2026-10-28, the audit stopped reporting it, and the job failed on the
 * spent allowance a second time. It was deleted on 2026-12-02.
 *
 * **Twenty-one entries since 2026-12-08, all on `tar`, and they are one
 * judgement.** Nineteen node-tar advisories published on 2026-12-01 and
 * 2026-12-02, and three more on 2026-12-05 and 2026-12-07, have no fix on the
 * 7.x line. Twenty-one are high and are listed below; the remaining one is
 * moderate, which is under this scan's bar. Their
 * fixes are in tar 8 alone (8.0.2 for GHSA-7c32-79xj-j3jp, 8.0.0 for the
 * rest), and tar 8 is a different API: promises and web streams, where 7 has
 * Node streams. Both packages that bring tar into this tree, app-builder-lib
 * (up to 26.18.0) and node-gyp (up to 13.1.0), ask for `^7.5.x` and call the 7
 * API, so an override to 8 would break the build instead of patching it.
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
 *
 * **One entry since 2026-12-21, on `plist`, and it is a different judgement:
 * the installed copy does not have the flaw.** GHSA-rwwr-mcmf-whxp is in
 * `parseBinary`, the binary property-list parser that plist gained in 5.0.0,
 * and its range is every version below the fix, 5.0.1. The copy here is 3.1.0,
 * whose only parser reads XML. app-builder-lib pins 3.1.0 exactly, its two
 * macOS helpers ask for `^3.x`, and plist 5 is an ES module with another
 * xmldom line, so an override would change the macOS packaging to fix nothing.
 * `scripts/audit-toolchain.test.mjs` fails when a plist from 5.0.0 on is
 * installed, because this reason ends there.
 */
export const ALLOWED = [
  // Extraction leaves the extraction directory through a symlink in the archive.
  tar("GHSA-mhqm-9wj8-w7r4"),
  tar("GHSA-jmj2-9c5q-vw73"),
  tar("GHSA-hqgx-p3r3-2cfg"),
  tar("GHSA-gvrf-jx37-rjv5"),
  tar("GHSA-6wwr-g865-f46r"),
  tar("GHSA-4pf9-5fpx-xmr6"),
  tar("GHSA-3wwj-8j6r-q339"),
  // A crafted header is parsed as something else: NUL bytes in names, PAX
  // records split on newlines, a PAX size applied to the wrong entry, and a
  // global PAX header that injects a link target.
  tar("GHSA-wpwg-r92p-fjjh"),
  tar("GHSA-rgjp-p5j7-w36x"),
  tar("GHSA-qv2w-fc3h-pm27"),
  tar("GHSA-ffhw-4r4q-5cwv"),
  // The packing case as well as a parsing one: a newline in a file name is
  // written into the PAX header as it is, and read back as a forged record.
  tar("GHSA-mpg7-vg3p-wc3m"),
  // A crafted archive hangs the extraction, crashes the process, or exhausts
  // its memory or CPU.
  tar("GHSA-25mm-r35j-6hgm"),
  tar("GHSA-98v3-7xjr-fg83"),
  tar("GHSA-72fp-85cc-g945"),
  tar("GHSA-7c32-79xj-j3jp", ">=8.0.2"),
  tar("GHSA-xm6h-2993-3ch9"),
  tar("GHSA-9hmx-4f52-v64x"),
  // The same, published later: a compressed archive inflates past
  // `maxDecompressionRatio` before the check runs, and a link target nested
  // deep enough makes the path reservations quadratic.
  tar("GHSA-9239-v992-p74f"),
  tar("GHSA-5qxq-cgm8-6j7r"),
  tar("GHSA-343g-5v7x-x325"),
  // The binary parser, which the installed plist does not have.
  {
    ghsa: "GHSA-rwwr-mcmf-whxp",
    package: "plist",
    via: ["app-builder-lib", "@electron/osx-sign", "@electron/universal"],
    patched: ">=5.0.1",
    retireWhen: "the advisory's range starts at 5.0.0, or electron-builder moves to plist 5.0.1 or later",
  },
];

/** The package that depends on the last one in an audit path such as `a>b>tar`. */
function dependantOf(path) {
  const parts = path.split(">");
  return parts.length >= 2 ? parts[parts.length - 2] : undefined;
}

/**
 * Sorts the audit's advisories against the allow-list. Returns what is
 * tolerated, what blocks (each with the reason), and the allowances nothing
 * matched, which are spent.
 */
export function judge(advisories, allowed = ALLOWED) {
  const tolerated = [];
  const blocking = [];
  const matched = new Set();

  for (const advisory of advisories) {
    if (!MINIMUM_SEVERITY.includes(advisory.severity)) continue;
    const id = advisory.github_advisory_id;
    const allowance = allowed.find((entry) => entry.ghsa === id);
    if (!allowance) {
      blocking.push({ advisory, reason: "no allowance names it" });
      continue;
    }
    if (allowance.package !== advisory.module_name) {
      blocking.push({ advisory, reason: `allowed on ${allowance.package}, found on ${advisory.module_name}` });
      continue;
    }
    matched.add(allowance);

    const paths = (advisory.findings ?? []).flatMap((finding) => finding.paths ?? []);
    const unjudged = paths.filter((path) => !allowance.via.includes(dependantOf(path)));
    if (paths.length === 0) {
      blocking.push({ advisory, reason: "the audit gives no dependency path to hold against its allowance" });
    } else if (unjudged.length > 0) {
      blocking.push({
        advisory,
        reason: `reached through ${unjudged.join(", ")}; its allowance covers only ${allowance.via.join(" and ")}`,
      });
    } else if (advisory.patched_versions !== allowance.patched) {
      blocking.push({
        advisory,
        reason:
          `upstream now names the fix as ${advisory.patched_versions}, not ${allowance.patched}: ` +
          "move to it if the tree can take it, or judge it again and update the entry",
      });
    } else {
      tolerated.push({ advisory, allowance });
    }
  }

  const stale = allowed.filter((entry) => !matched.has(entry));
  return { tolerated, blocking, stale };
}

/**
 * The advisories of an audit report. A report without the table is not an
 * audit that found nothing, and it throws: with an empty allow-list nothing
 * could be spent, so it would otherwise pass.
 */
export function advisoriesOf(report) {
  const table = report?.advisories;
  if (typeof table !== "object" || table === null) {
    throw new Error(`pnpm audit returned no advisories table: ${JSON.stringify(report)?.slice(0, 500)}`);
  }
  return Object.values(table);
}
