/**
 * Whether a `file:` URL names a file without naming a host.
 *
 * "`file:` is local" is false on Windows. `file://host/share/x` is a UNC path:
 * Chromium's file loader opens `\\host\share\x`, which is an SMB connection
 * (and an NTLM handshake) that no proxy, `host-resolver-rules` mapping or
 * request allowlist ever sees. So a rule that admits a `file:` URL because it is
 * a `file:` URL lets whatever writes the URL choose a machine to connect to.
 *
 * Only the canonical spelling of a hostless file is admitted: `file:///` and
 * then a path that does not start with another `/` or `\`. That is what
 * Chromium hands `webRequest` (`details.url` is its canonical URL, and it
 * rewrites `file:////host`, `file:///\\host` and `file:\\host` to
 * `file://host/`), and what the renderer's own asset URLs are. Everything else
 * is refused, including spellings a URL parser would forgive: WHATWG folds
 * `localhost` to no host and reads `file:////host/share` with an empty host, so
 * a rule built on `new URL(url).host` admits both. The test is on the raw text,
 * which is why a space or a control character anywhere refuses it too: both
 * parsers delete tabs and line breaks and trim the ends before they read a URL,
 * so `file:///<TAB>/host` would be `file:////host` by the time it is fetched,
 * while a canonical URL never carries one (a space is `%20`). And the RESOLVED
 * form must pass as well: `file:///../..//host` (or `%2e%2e`) climbs to
 * `file:////host` once its dot segments are resolved.
 *
 * What it does not promise: a drive letter can be mapped to a share, so
 * `file:///Z:/x` may still be an SMB connection. That one goes to the server
 * the user mapped; content cannot name the host.
 */
const HOSTLESS_FILE_URL = /^file:\/\/\/[^/\\]/i;

/** Whether `url` holds a space, a C0 control or DEL: what a URL parser trims or deletes before reading. */
function hasParserDroppedCharacter(url: string): boolean {
  for (let index = 0; index < url.length; index += 1) {
    const code = url.charCodeAt(index);
    if (code <= 0x20 || code === 0x7f) return true;
  }
  return false;
}

export function isHostlessFileUrl(url: string): boolean {
  if (!HOSTLESS_FILE_URL.test(url) || hasParserDroppedCharacter(url)) return false;
  let resolved: string;
  try {
    resolved = new URL(url).href;
  } catch {
    return false;
  }
  return HOSTLESS_FILE_URL.test(resolved);
}

/**
 * Whether `url` lies under `root`, a `file:` folder URL ending in `/`, compared
 * without regard to case (Windows paths are not case-sensitive) and refused
 * outright for anything a URL parser would delete or trim.
 */
export function isFileUrlUnder(url: string, root: string): boolean {
  return !hasParserDroppedCharacter(url) && url.toLowerCase().startsWith(root.toLowerCase());
}
