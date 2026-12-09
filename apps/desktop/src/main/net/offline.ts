import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { dirname, join } from "node:path";

import { isFileUrlUnder, isHostlessFileUrl } from "../../shared/fileUrl.js";

/**
 * THE OFF SWITCH, AND WHY IT IS A BOUNDARY RATHER THAN A PREFERENCE.
 *
 * The founder's requirement is not „there is a setting". It is: *„da na desktop
 * app moze da se ugasi web funkcionalnost, da je ugašeno po difoltu"* — a user
 * who never turns cloud on must be in exactly the product 1.0.0 was, with no
 * network calls at all. `AGENTS.md` records the consequence: „This is a
 * structural guarantee, not a promise — the local-only path must not be *able*
 * to reach the network."
 *
 * A boolean consulted by the sync code is not that. It is a promise that every
 * future call site keeps voluntarily, and the first one that forgets is
 * indistinguishable from the ones that did not — the failure is a packet, and
 * packets are not visible in a code review. The security review was blunt about
 * it: the grep gate and the Node tripwire „are honesty checks, not boundaries",
 * and it found the shipped app already making two network calls nobody
 * intended (an `esm.sh` font fetch in dev, and Chromium's own spellcheck
 * dictionary download) while the privacy copy in `strings.sr.ts` told the user
 * the only outbound request was a version check.
 *
 * So the guarantee is asserted where a packet has to pass, in four independent
 * places, each of which alone would stop most of it:
 *
 *   1. `webRequest.onBeforeRequest` cancels every request whose scheme is not
 *      local. This catches everything Chromium initiates — `fetch`, `<img>`,
 *      `<link>`, a stylesheet `url()`, a redirect, a service worker.
 *   2. The proxy is pointed at a dead loopback port with loopback bypass
 *      disabled, so anything that slipped past (1) has nowhere to connect.
 *   3. `host-resolver-rules` maps every name to NOTFOUND, so DNS does not
 *      resolve at all. This one is a command-line switch and therefore cannot
 *      be lifted at runtime — see `cloudRequiresRestart` below, which is not a
 *      limitation but the reason the DEFAULT state is the strong one.
 *   4. The spellchecker, which is the one network client Chromium runs without
 *      being asked, is switched off and pointed at a `file:` base.
 *
 * Layer 3 is read once per launch, which makes the whole switch once-per-launch:
 * see `cloudRequiresRestart`, and the mistake its comment records.
 */

/**
 * Schemes a request may use while cloud is off. Everything else is cancelled.
 *
 * `file:` is not on the list: it is local only when it names no other machine
 * (`isHostlessFileUrl`), and `isRequestAllowed` asks that first. The renderer
 * bundle of a packaged build is a `file:///…` URL and passes it.
 */
const LOCAL_SCHEMES: readonly string[] = [
  // Chromium's own internals. Blocking these breaks devtools and the built-in
  // error pages while blocking nothing an attacker wants.
  "devtools:",
  "chrome-extension:",
  "chrome:",
  "blob:",
  "data:",
  "about:",
  // The two privileged schemes this app registers (ADR-014): attachment bytes
  // and private-vault bytes, both served from the local database by
  // `protocol.handle`. They never leave the process.
  "nx-blob:",
  "priv-blob:",
  // ADR-100: a content pack's own files, served by `main/packs/protocol.ts` from
  // an installed pack's folder. It never leaves the process either, and it is on
  // this list for the reason the other two are: the renderer cancels every
  // request whose scheme is not named here, so a pack's images would be blocked
  // in the app's DEFAULT mode - offline - without this line.
  "nx-pack:",
  // CULTURE's arts guide (ADR-091): an image inside an installed content pack,
  // served by the same kind of handler, from the disk, never from the network.
  "nx-pack:",
  // The offline library's read scheme (ADR-098): ZIM entries, served from a file
  // on this machine by `protocol.handle` in `main/zim/zimElectron.ts`. Nothing
  // about it leaves the process either — it is the sandboxed frame's only
  // possible source, which is what lets a pack's HTML be rendered with every
  // other origin blocked by its own CSP.
  "nx-zim:",
  // A downloaded map region (ADR-118), read by ranges from a file on this
  // machine by `modules/maps/main/regions/protocol.ts`.
  "nx-map:",
];

/**
 * The dev server, and the one hole this file deliberately leaves.
 *
 * `pnpm dev` serves the renderer over http on loopback, so in development the
 * boundary must admit exactly that origin and nothing else. It is read from
 * `ELECTRON_RENDERER_URL`, which electron-vite sets and which is `undefined` in
 * every packaged build — so the hole cannot exist in a shipped app, and it does
 * not depend on anyone remembering to remove it.
 */
export function devServerOrigin(env: NodeJS.ProcessEnv): string | null {
  const url = env["ELECTRON_RENDERER_URL"];
  if (url === undefined || url === "") return null;
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/**
 * The decision, as a pure function, so it can be tested without an Electron
 * session and so the rule is readable in one place.
 *
 * `allowedRemoteOrigins` is EMPTY while cloud is off. When cloud is on it holds
 * exactly the Supabase project's REST and Realtime origins — never a wildcard,
 * never „any https". A compromised renderer that wants to exfiltrate then has
 * one reachable host, which is the one that already holds the ciphertext.
 *
 * `ownFileRoot` is `ownFileRootOf`'s answer: null unless the app runs from
 * another machine, and then the one folder of `file://host/…` URLs it may load.
 */
export function isRequestAllowed(
  url: string,
  allowedRemoteOrigins: readonly string[],
  devOrigin: string | null,
  ownFileRoot: string | null = null,
): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    // Unparseable is not „harmless": `onBeforeRequest` reports the URL
    // Chromium is about to fetch, and a URL this code cannot understand is one
    // whose destination it cannot vouch for.
    return false;
  }
  // `file://host/share` is an SMB connection on Windows (`shared/fileUrl.ts`).
  if (parsed.protocol === "file:") {
    return isHostlessFileUrl(url) || (ownFileRoot !== null && isFileUrlUnder(url, ownFileRoot));
  }
  if (LOCAL_SCHEMES.includes(parsed.protocol)) return true;
  if (devOrigin !== null && parsed.origin === devOrigin) return true;
  return allowedRemoteOrigins.includes(parsed.origin);
}

/**
 * The `file:` folder the app's own files load from, as a URL ending in `/`, when
 * that folder is on another machine — or null when it is not.
 *
 * An install on a UNC path (the installer lets the folder be chosen) loads its
 * own page as `file://host/…/index.html`, and the hostless rule would cancel it
 * and leave a blank window. The app is already reached over SMB to run at all,
 * so its own folder adds no machine to talk to; nothing outside it is admitted.
 * `rootHref` is the folder's `file:` URL (`pathToFileURL` of the `resources`
 * folder, which holds `app.asar` and every file the renderer loads).
 */
export function ownFileRootOf(rootHref: string): string | null {
  const root = rootHref.endsWith("/") ? rootHref : `${rootHref}/`;
  let parsed: URL;
  try {
    parsed = new URL(root);
  } catch {
    return null;
  }
  // A root that is not a folder below a host's root would admit far more than
  // the app's own files (`file:/` is a prefix of every file URL), so anything
  // else answers null and admits nothing.
  if (parsed.protocol !== "file:" || parsed.host === "" || parsed.pathname === "/") return null;
  return parsed.href;
}

// ── The device-level switch ──────────────────────────────────────────────────

/**
 * DEVICE-LEVEL, not per-account and not per-profile, and that is deliberate.
 *
 * „Cloud is off on this computer" has to be answerable before any account is
 * unlocked — the boundary is installed while the app is starting, long before
 * anybody has typed a passcode, and a setting stored inside an encrypted
 * profile database cannot be read at that moment. It sits beside
 * `accounts.json` in `userData` for the same reason that file does.
 *
 * Being outside the encrypted database also means it is world-readable and
 * user-writable, so it is NOT a security control in the „an attacker cannot
 * change it" sense. It does not need to be: an attacker who can write this file
 * is running as the user and can replace the whole application. What it needs
 * to be is UNAMBIGUOUS and FAIL-CLOSED, which is what the parsing below is for.
 */
export interface CloudSwitch {
  readonly enabled: boolean;
}

const CLOUD_FILE = "cloud.json";

export function cloudSwitchPath(userData: string): string {
  return join(userData, CLOUD_FILE);
}

/**
 * Reads the switch. ANY doubt reads as off.
 *
 * Missing file, unreadable file, malformed JSON, a JSON value that is not an
 * object, an `enabled` that is not literally `true` — every one of them
 * answers `{ enabled: false }`. There is no repair, no default-on branch and no
 * error propagated to the caller, because every one of those has a path where
 * the app comes up with the boundary down. „I could not tell" and „it is off"
 * must be the same outcome, or the guarantee is conditional on the filesystem.
 */
export function readCloudSwitch(userData: string): CloudSwitch {
  let raw: string;
  try {
    raw = readFileSync(cloudSwitchPath(userData), "utf8");
  } catch {
    return { enabled: false };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { enabled: false };
  }
  if (typeof parsed !== "object" || parsed === null) return { enabled: false };
  // `=== true`, not truthiness: the string "false", the number 1 and the object
  // `{}` are all truthy, and each is a plausible thing to find in a file a
  // human or a half-finished migration has edited.
  return { enabled: (parsed as { enabled?: unknown }).enabled === true };
}

export function writeCloudSwitch(userData: string, next: CloudSwitch): void {
  const path = cloudSwitchPath(userData);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify({ enabled: next.enabled }, null, 2)}\n`, "utf8");
}

/**
 * Whether moving from `from` to `to` needs the app restarted before the change
 * is fully in effect. BOTH directions do.
 *
 * The first version of this function returned `from && !to` and its comment
 * claimed „turning cloud ON takes effect immediately — the three runtime layers
 * lift, and DNS was never the layer doing the work". That was wrong, and wrong
 * in the direction that produces a bug report rather than a breach: the
 * resolver block is installed at LAUNCH, from `cloud.json`, and
 * `host-resolver-rules` is a Chromium command-line switch fixed for the life of
 * the process. A user who enables cloud mid-session gets layers 1 and 2 lifted
 * and layer 3 still mapping every name to NOTFOUND — so the transport resolves
 * nothing, forever, with every setting reading „on".
 *
 * The honest rule is that this switch is read once per launch and any change to
 * it needs another one. That is also the simpler thing to explain to a user,
 * and it keeps the guarantee unconditional: the state a launch establishes is
 * the state it stays in.
 */
export function cloudRequiresRestart(from: boolean, to: boolean): boolean {
  return from !== to;
}

/** True when this launch should install the resolver-level block. */
export function shouldBlockResolver(userData: string): boolean {
  return !readCloudSwitch(userData).enabled;
}

/** `true` when `cloud.json` has never been written — i.e. a first run. */
export function cloudSwitchIsUnset(userData: string): boolean {
  return !existsSync(cloudSwitchPath(userData));
}

// ── The network mode (ADR-089, ADR-092) ──────────────────────────────────
//
// A SECOND device-level switch, beside cloud.json, and a narrower one: it does
// not decide whether Nexus may reach a server — cloud does that, and there is
// no server yet — it decides which of three things Nexus may reach ON ITS OWN:
// nothing (`"offline"`, the product's default and byte-for-byte the 1.4.0
// boundary), GitHub, to check for and download a new version of ITSELF
// (`"updates"`), or that plus a download the user starts from a compiled-in
// host list (`"downloads"`, ADR-092).
//
// THE THREE MODES ARE ORDERED, AND EACH IS A SUPERSET OF THE ONE BEFORE. That
// is what makes the choice explainable in one sentence to a user, and it is why
// the third mode cost the update check nothing: everything `"updates"` allows,
// `"downloads"` allows too. It is also why a fourth mode, if one ever arrives,
// will not have to re-decide the three that exist.
//
// It is NOT a boolean, and `version` is not decoration. The file is a small
// forward-compatible record whose mode is one of `"offline"`, `"updates"` and
// `"downloads"`, so a later release can add a mode by teaching this parser
// about it, without a migration pass over every device — which is how the third
// one arrived, with the version UNCHANGED, because that number describes the
// file's SHAPE and the shape did not move. The parser is fail-closed on EVERY
// kind of doubt, exactly as `readCloudSwitch` is: a missing file, an unreadable
// one, malformed JSON, a version this build does not understand, a mode that is
// not literally one of the three — each answers `"offline"`.

/** Which network mode this device is in. `"offline"` is the default and the fail-closed answer. */
export type NetworkMode = "offline" | "updates" | "downloads";

/** The one version this build writes and understands. A future version is a future parser. */
const NETWORK_MODE_VERSION = 1;

const NETWORK_FILE = "network.json";

export function networkModePath(userData: string): string {
  return join(userData, NETWORK_FILE);
}

/**
 * The stored mode, or `null` when no VALID choice is recorded.
 *
 * Exported because two callers ask different questions of the same bytes: the
 * resolver wants "which mode", and the first-run choice screen wants "is a
 * choice recorded at all". A malformed file is `null` — which both callers
 * read as "offline, and ask again", never as "the user chose offline".
 */
export function readNetworkChoice(userData: string): NetworkMode | null {
  let raw: string;
  try {
    raw = readFileSync(networkModePath(userData), "utf8");
  } catch {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const record = parsed as { version?: unknown; mode?: unknown };
  // `=== 1` and the literal modes, not truthiness: `"1"`, `2`, `"updates "`
  // and an object with a `mode` that merely looks like one all have to land on
  // the same answer as a corrupt file, or a half-finished future migration
  // would come up with the boundary down.
  if (record.version !== NETWORK_MODE_VERSION) return null;
  if (record.mode === "offline") return "offline";
  if (record.mode === "updates") return "updates";
  if (record.mode === "downloads") return "downloads";
  return null;
}

/** The mode this launch runs under. Missing, unreadable or malformed is `"offline"`. */
export function readNetworkMode(userData: string): NetworkMode {
  return readNetworkChoice(userData) ?? "offline";
}

/**
 * Whether a VALID choice is recorded on this device — the first-run screen's
 * trigger, and true for new installs and upgrades alike on the first 1.5.0
 * launch, because no earlier version ever wrote this file.
 */
export function networkChoiceRecorded(userData: string): boolean {
  return readNetworkChoice(userData) !== null;
}

/**
 * Records the user's choice, atomically.
 *
 * The `network:set-mode` handler is the only writer on the user's behalf: it
 * serves the choice screen's Continue and the card's Save, and selecting a
 * radio and then closing the window must record nothing, so this is
 * deliberately not wired to `onChange`. The harness sandbox is the one other
 * caller — the smoke and shots runs record the default at startup so a sweep
 * photographs the app rather than the question.
 *
 * Atomic for `writeRegistry`'s reason in `accounts.ts`: a crash partway through
 * a plain write leaves a truncated file, and `readNetworkChoice` reads a
 * truncated file as "no choice" — which re-asks the question on a device that
 * already answered it. A sibling `.tmp`, fsynced and closed before the rename,
 * means a reader sees either the old choice or the new one, never half of one.
 */
export function writeNetworkMode(userData: string, mode: NetworkMode): void {
  const path = networkModePath(userData);
  mkdirSync(dirname(path), { recursive: true });
  const tmpPath = `${path}.tmp`;
  const fd = openSync(tmpPath, "w");
  try {
    writeSync(fd, `${JSON.stringify({ version: NETWORK_MODE_VERSION, mode }, null, 2)}\n`);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmpPath, path);
}

/**
 * Whether moving from `from` to `to` needs the app restarted. BOTH directions
 * do, for `cloudRequiresRestart`'s exact reason: the resolver block is a
 * command-line switch installed at launch, so the mode a process came up under
 * is the mode it keeps.
 */
export function networkModeRequiresRestart(from: NetworkMode, to: NetworkMode): boolean {
  return from !== to;
}

/**
 * The mode this launch may ACT on: the one it came up under, and only for as
 * long as the stored choice still names it.
 *
 * A stored change is a restart owed, not a live change — the resolver block and
 * the session's rule were both built at launch — so between the moment the user
 * saves a different mode and the moment they restart, the honest answer to
 * "which mode is running" is NONE. That is why a disagreement answers
 * `"offline"` rather than either side of it: it is the one mode that can never
 * be too wide, and the user's own choice takes effect the moment the process
 * comes back up in it.
 */
export function activeNetworkMode(running: NetworkMode, stored: NetworkMode): NetworkMode {
  return running === stored ? running : "offline";
}

/**
 * The update check may reach the network in `"updates"` and in `"downloads"`,
 * because the modes are a superset chain — the third mode does not take the
 * update check away, it adds downloads to it.
 */
export function modeAllowsUpdates(mode: NetworkMode): boolean {
  return mode === "updates" || mode === "downloads";
}

/** Updates may reach the network only while the launch and the stored choice agree on a mode that allows them. */
export function updatesActive(running: NetworkMode, stored: NetworkMode): boolean {
  return modeAllowsUpdates(activeNetworkMode(running, stored));
}

/** Downloads may reach the network in `"downloads"` alone — the widest mode, and the only one that adds to `"updates"`. */
export function modeAllowsDownloads(mode: NetworkMode): boolean {
  return mode === "downloads";
}

/**
 * The three hosts the update session may reach, matched EXACTLY — no wildcard
 * and no subdomain. They are the whole of ADR-089's pinned chain, verified on
 * 2026-10-07 with `curl.exe -sIL` on a real release asset:
 *
 *   - `api.github.com`            the release API that answers `releases/latest`
 *   - `github.com`                the `/releases/download/…` URL the API names
 *   - `release-assets.githubusercontent.com`  where `github.com` 302-redirects
 *
 * If GitHub ever moves release assets elsewhere the download fails closed —
 * the chain is not re-derived at runtime and the release page is offered
 * instead — which is the behaviour ADR-089 requires.
 */
export const UPDATE_HOSTS: readonly string[] = [
  "api.github.com",
  "github.com",
  "release-assets.githubusercontent.com",
];

/**
 * The hosts a DOWNLOAD may reach, matched exactly as the update hosts are.
 *
 * A compiled-in constant, never fetched and never widened at runtime: the whole
 * point of the mode is that the set of reachable names is a fact about the
 * binary rather than about a manifest that arrived over the wire. It is the
 * three update hosts — a pack is the release asset's sibling case — followed by
 * the content hosts, each pinned below with the request that checked it.
 *
 * ADDING A HOST IS ONE LINE BELOW, and the test beside this module holds the
 * two invariants that make that line safe: every entry is a bare host name —
 * https-only, no scheme, no port, no wildcard, no slash — and `UPDATE_HOSTS` is
 * a subset of this list, because `"downloads"` is a superset of `"updates"` and
 * a list that had drifted narrower would take the update check away from a user
 * who chose the wider mode.
 */
export const DOWNLOAD_HOSTS: readonly string[] = [
  "api.github.com",
  "github.com",
  "release-assets.githubusercontent.com",
  // --- Kiwix, for the offline library (ADR-098) ---------------------------
  //
  // Three hosts, each checked with a real request on 2026-10-10, and each the
  // host of something this app actually asks for:
  //
  //   - `opds.library.kiwix.org`    the catalogue (OPDS 1.2 / Atom), answered 200
  //     with `application/atom+xml;profile=opds-catalog`
  //   - `lb.download.kiwix.org`     a pack's `.zim.meta4` (Metalink 4, RFC 5854),
  //     answered 200; the SAME host 302-redirects a `.zim` to a mirror, and this
  //     app never follows that hop — it reads the mirror list out of the
  //     Metalink and picks a host from THIS list
  //   - `mirror.download.kiwix.org` the Kiwix project's own mirror, answered 200
  //     with `content-length: 2029773550` and `accept-ranges: bytes` for the
  //     Serbian Wikipedia mini pack
  //
  // WHAT IS DELIBERATELY ABSENT, and why the list can be this short: the
  // catalogue's other mirrors are not stable names. A real `.meta4` for
  // `gutenberg_sr_all_2026-01` ranked `mirror.accum.se`, `ftp.nluug.nl` and
  // `mirror.download.kiwix.org`, and the research run measured the same pack's
  // redirect chain ending on two different hosts in the same week. A pinned list
  // cannot name them, so `catalog.ts`'s `pickMirror` walks the file's OWN
  // priority order and takes the first host this list admits — which is the
  // project's mirror, on purpose: it is the one name that belongs to Kiwix
  // rather than to whichever volunteer is fastest this afternoon, and a download
  // that cannot reach it fails with a sentence rather than by following a
  // redirect out of the allowlist (ADR-092, rule 2).
  "opds.library.kiwix.org",
  "lb.download.kiwix.org",
  "mirror.download.kiwix.org",
  // --- Hugging Face, for the assistant's models (ADR-096) -----------------
  //
  // Two hosts, checked with real requests on 2026-10-14:
  //
  //   - `huggingface.co`    the Hub's API (search, a repository's file tree and
  //     card) and every model file's `/resolve/main/` address
  //   - `us.aws.cdn.hf.co`  where that address 302-redirects: every curated
  //     model and both projectors in `catalogue.json`, and three uncurated
  //     repositories besides, answered with this host after one hop, and it
  //     answered a `Range` request with 206, so a paused model resumes
  //
  // Without them the search was refused before its first request and every
  // model download failed on the redirect. A file that redirects anywhere else
  // fails with the service's `"url"` refusal, which names the host it refused.
  "huggingface.co",
  "us.aws.cdn.hf.co",
  // --- Protomaps, for the map's regions (ADR-118) -------------------------
  //
  // Two hosts, checked with real requests on 2026-10-22:
  //
  //   - `build-metadata.protomaps.dev`  `builds.json`, the list of the daily
  //     planet builds (62 of them), each with its size and MD5
  //   - `build.protomaps.com`  the builds themselves, one PMTiles file each; it
  //     answered a `Range` request with 206, an exact `Content-Range` and an
  //     `ETag`, with no redirect, which is all a region's cut asks of it
  //
  // A region is cut out of a build with range requests (`modules/maps/main/`),
  // so these two are the only hosts a map download ever reaches.
  "build-metadata.protomaps.dev",
  "build.protomaps.com",
];

/** The bare-host-name shape both lists are allowed to contain: labels, dots, no wildcard, no port, no scheme. */
const HOST_NAME_PATTERN = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

/** True when `host` is a bare lower-case host name and nothing else. Exported for the list test. */
export function isBareHostName(host: string): boolean {
  return HOST_NAME_PATTERN.test(host);
}

/**
 * The one URL rule every host list is read through: **https only, and the host
 * matched EXACTLY**.
 *
 * `parsed.host` includes a port, so `api.github.com:8443` is refused, and an
 * equality test refuses `evil-api.github.com` and `api.github.com.evil.tld` as
 * well — the two shapes an `endsWith` would wave through. There is no wildcard
 * and no subdomain rule. Extracted here rather than written twice: the update
 * list and the download list are the same rule over two constants, and two
 * copies of it would be two places for the next mode to get it wrong.
 */
export function isHttpsHostAllowed(url: string, hosts: readonly string[]): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    // Unparseable is a destination this code cannot vouch for, not a harmless
    // one — the same rule the renderer's allowlist above applies.
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  return hosts.includes(parsed.host);
}

/**
 * The hosts a launch that came up in `mode` may reach, or `null` when it may
 * reach none at all.
 *
 * This is where the superset order is made real: `"offline"` reaches nothing,
 * `"updates"` the update hosts, `"downloads"` the download list — which
 * contains the update hosts, so the wider mode never costs the narrower one its
 * exception.
 */
export function allowedHostsFor(mode: NetworkMode): readonly string[] | null {
  if (mode === "offline") return null;
  return modeAllowsDownloads(mode) ? DOWNLOAD_HOSTS : UPDATE_HOSTS;
}

/**
 * The dedicated network session's ONE rule, as a pure function of the launch
 * mode and the URL it is about to request.
 *
 * Everything that reaches the network outside the renderer's own session goes
 * through this: the update check's three hosts, and every hop of a download's
 * redirect chain. In `"offline"` it answers `false` for every URL, which is
 * what keeps the dedicated session as dead as the renderer's in the mode that
 * promises no connection at all rather than merely unused.
 *
 * The mode is the one the process CAME UP UNDER, never the stored file: this
 * rule is installed once, at launch, beside the resolver block it has to agree
 * with (see `networkModeRequiresRestart`).
 */
export function isSessionRequestAllowed(mode: NetworkMode, url: string): boolean {
  const hosts = allowedHostsFor(mode);
  return hosts !== null && isHttpsHostAllowed(url, hosts);
}

/**
 * The value for Chromium's `host-resolver-rules`, or `null` when no block
 * should be installed at all (cloud on).
 *
 * `"MAP * ~NOTFOUND"` is unchanged, byte for byte, in offline mode — that is
 * the 1.4.0 boundary and this change may not widen it. In the two modes that
 * allow a connection the same mapping carries one `EXCLUDE` per host that
 * mode's allowlist holds — the smallest edit that lets the dedicated session
 * resolve those names and nothing else, and the reason the resolver and the
 * session cannot drift into admitting different names: both read the same
 * constant (`allowedHostsFor`). Cloud on keeps its own untouched behaviour: the
 * resolver block is not installed at all, so sync can reach its Supabase
 * origins.
 */
export function resolverRules(userData: string): string | null {
  if (!shouldBlockResolver(userData)) return null;
  const hosts = allowedHostsFor(readNetworkMode(userData));
  if (hosts === null) return "MAP * ~NOTFOUND";
  return `MAP * ~NOTFOUND, ${hosts.map((host) => `EXCLUDE ${host}`).join(", ")}`;
}
