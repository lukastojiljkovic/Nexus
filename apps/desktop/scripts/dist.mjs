// Builds the packaged app for the HOST platform (--publish never):
//   Windows → NSIS x64 installer
//   Linux   → AppImage x64 + tar.gz (the payload build/gentoo/ installs)
//   macOS   → dmg, Apple silicon (the `mac` block in electron-builder.yml says
//             why the Intel half is a stated gap rather than a line here)
//
// It builds for the host and only the host, on purpose — but the reason is no
// longer the one that used to be written here. It USED to be the native module:
// the old apparatus fetched a single prebuild for `process.platform`, so a
// cross-built archive carried a Windows .node and failed at the first query
// with an error about the module rather than about the build. That is gone.
// better-sqlite3-multiple-ciphers 13.0.3 ships all eight platform binaries in
// the npm package, and the `files` list keeps the TARGET's rather than the
// host's, so the native module would now cross-build correctly.
//
// What did not change is everything else: an AppImage wants Linux tooling and
// an NSIS installer wants Windows', nothing here has ever produced or opened a
// cross-built artifact, and an installer that has never been run is not a
// shipped installer. Refusing is still the honest outcome; the Linux artifacts
// are built by running this script under Linux (WSL is enough — see
// build/gentoo/README.md).

import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

import { appImageToolsPath, assertAppImage } from "./appimage-tools.mjs";
import { assertSinglePrebuild, resourcesDir } from "./packaged-binary.mjs";
import { assertPackagedNotices } from "./packaged-notices.mjs";
import { platformNoticeEntriesHere } from "./platform-notices.mjs";
import { DEFAULT_DATA_FILE, renderNotices } from "./render-notices.mjs";

const require = createRequire(import.meta.url);

// One line per platform: the electron-builder flag, the target architecture and
// the output directory. The architecture is declared EXACTLY ONCE, here, because
// two declarations are two things to keep in step — electron-builder's `${arch}`
// macro in electron-builder.yml expands to the TARGET arch, not the host's, so
// the `--arch` flag below and the check at the end have to agree, and they can
// only be made to agree by reading the same value.
//
// macOS is arm64 and only arm64. `mac`'s own block says why an Intel dmg is a
// stated gap rather than a second line: every native dependency in this tree was
// installed for the architecture of the runner that ran `pnpm install`, so an
// x64 dmg built here would carry arm64 bytes under x64 paths.
//
// The directory names are `platformPackager.js`'s: `<platform><arch suffix>`,
// with the suffix dropped for the platform's default arch and `-unpacked`
// appended everywhere except macOS, whose directory holds the `.app` BUNDLE
// rather than a flat tree — which is why `packaged-binary.mjs` looks inside it
// for the resources.
const PLATFORM = {
  win32: { flag: "--win", arch: "x64", unpacked: "win-unpacked" },
  linux: { flag: "--linux", arch: "x64", unpacked: "linux-unpacked" },
  darwin: { flag: "--mac", arch: "arm64", unpacked: "mac-arm64" },
};

function run(command, args) {
  const result = spawnSync(command, args, { stdio: "inherit" });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

const target = PLATFORM[process.platform];
if (target === undefined) {
  console.error(
    `Nexus is not packaged for ${process.platform}. Run this on Windows, Linux or macOS ` +
      "(see the header for why the host platform is the only target).",
  );
  process.exit(1);
}

// require.resolve("electron-vite") only exposes the package's public export
// map, which does not declare the bin script as a subpath; the bin file is
// resolved relative to the package directory instead.
const electronViteBin = join(
  dirname(require.resolve("electron-vite/package.json")),
  "bin/electron-vite.js",
);
run(process.execPath, [electronViteBin, "build"]);

if (process.platform === "linux") process.env.APPIMAGE_TOOLS_PATH = await appImageToolsPath();

const electronBuilderCli = require.resolve("electron-builder/cli.js");
run(process.execPath, [
  electronBuilderCli,
  target.flag,
  `--${target.arch}`,
  "--publish",
  "never",
]);

assertPackaged();
if (process.platform === "linux") assertBuiltAppImage();
writeTargetNotices();

/**
 * Reads back what was actually packaged — `packaged-binary.mjs` and
 * `packaged-notices.mjs` own the rules and the reasons for them, because
 * `dist-portable.mjs` builds a second artifact with the exact same failure modes.
 */
function assertPackaged() {
  const unpackedDir = join("release", target.unpacked);
  try {
    const only = assertSinglePrebuild({ unpackedDir, platform: process.platform, arch: target.arch });
    const { parts, texts } = assertPackagedNotices({ resources: resourcesDir(unpackedDir, process.platform) });
    console.log(
      `\nPackaging check: ${only} is the only prebuild in the package, each of its ${parts} binaries and fonts ` +
        `has a notice, and ${texts} licence texts lie beside it.`,
    );
  } catch (error) {
    console.error(`\n${error.message}`);
    process.exit(1);
  }
}

/** Reads the AppImage back: its start program is the one the notices name, and no library travels beside the app. */
function assertBuiltAppImage() {
  const { runtime } = JSON.parse(readFileSync(join("build", "appimage-runtime-sources.json"), "utf8"));
  try {
    const { version } = JSON.parse(readFileSync("package.json", "utf8"));
    const built = readdirSync("release").filter((name) => name.endsWith(".AppImage") && name.includes(version));
    if (built.length === 0) throw new Error(`Packaging check failed: release/ holds no AppImage of ${version}.`);
    for (const name of built) assertAppImage({ file: join("release", name), runtime });
    console.log(`Packaging check: ${built.join(", ")} starts with type2-runtime ${runtime.release} and carries no library in usr/lib.`);
  } catch (error) {
    console.error(`\n${error.message}`);
    process.exit(1);
  }
}

/**
 * The third-party notices for the installer this run just built, written beside
 * it as `release/THIRD-PARTY-NOTICES.md` (`directories.output` in
 * `electron-builder.yml`).
 *
 * WHAT IT ADDS TO THE COMMITTED NOTICES. `licences.json` — what the app's own
 * Licence screen shows — is generated once and committed, so it must read the
 * same on the Linux CI runner and in a Windows checkout, and the generator
 * therefore names no PLATFORM package (`isPlatformBuild`: `os` or `cpu` is
 * declared, so the package installs only on the machine that can run it). It does
 * carry the licences of what those packages contain, for every system, as its
 * `part:` entries, so the release's own document owes nothing. This one names the
 * packages of this target as well: `@img/sharp-win32-x64`, the
 * `@node-llama-cpp/win-x64*` builds and their like.
 *
 * WHY HERE, AND NOT IN THE GENERATOR. This script runs on the machine it
 * packages for — the header says why an installer is built by a platform that
 * can run it — so the platform builds in this tree are the ones electron-builder
 * just copied in, and `platform-notices.mjs` reads their notices off disk with
 * the same code the committed file is built from. Nothing is invented and
 * nothing is listed by hand.
 *
 * It throws rather than warns when pnpm's licence list cannot be read: a
 * document that silently omits a package the installer carries is the defect
 * this function exists to remove.
 */
function writeTargetNotices() {
  const data = JSON.parse(readFileSync(DEFAULT_DATA_FILE, "utf8"));
  const platform = platformNoticeEntriesHere(process.platform);
  const document = renderNotices({ ...data, packages: [...data.packages, ...platform] });
  const outFile = join("release", "THIRD-PARTY-NOTICES.md");
  writeFileSync(outFile, document);
  const names = platform.map((entry) => `${entry.name}@${entry.version}`).join(", ");
  console.log(
    `Packaging notices: ${outFile} carries ${data.packages.length + platform.length} packages` +
      `, ${platform.length} of them platform builds this installer ships` +
      (names === "" ? "." : ` (${names}).`),
  );
}
