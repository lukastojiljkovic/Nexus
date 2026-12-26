# Security policy

Nexus is a desktop application that keeps your data on your own device,
encrypted at rest except for what [PRIVACY.md](PRIVACY.md) lists as unencrypted,
and makes no network call of any kind unless you choose a
mode that allows one. There is no server to compromise and none to defend.
Security reports are welcome and are taken seriously.

## Supported versions

The current release line is **3.0.x**. The latest release is supported, and
nothing earlier is.

| Version | Supported |
| --- | --- |
| `3.0.x` (latest release) | Yes |
| Everything before 3.0 | No |
| `main` (development) | Not supported, but fixes land here first |

## Reporting a vulnerability

Use **GitHub private vulnerability reporting**:

<https://github.com/lukastojiljkovic/Nexus/security/advisories/new>

That is also reachable through the repository's **Security** tab, under
**Report a vulnerability**. Please do not open a public issue for a security
problem; a public issue is a working exploit notice for everyone running the
app.

Private vulnerability reporting is enabled on this repository. If GitHub is not
a route you can use, email **stojiljkovic.d.luka@gmail.com** instead.

A useful report contains the affected version or commit, the platform, what you
did, what happened, and a proof of concept if you have one. A report that says
"this looks wrong" is still worth sending.

## What is in scope

- **Encryption at rest and key handling** — the data key of a local account, the key
  chain that wraps it, the device secret, the remembered unlock, the Recovery Kit,
  the private-notes credential,
  the attachment containers, the archive format, and anything that would expose
  a key to a process, a log or a backup that should not see it.
- **The main/renderer boundary** — the IPC channel allowlist, the preload
  bridge, the per-field validators in the main process, and the renderer's
  sandbox settings (`contextIsolation`, `sandbox`, `nodeIntegration`).
- **The SQL stores and migrations** — `packages/db`, including SQL injection,
  cross-profile reads, and a validator that can be walked past.
- **File handling** — preview of untrusted documents, attachment storage, and
  archive import/export parsing.
- **The network boundary** — the three network modes, the request allowlist, the
  resolver block, and anything that would let a build in **Offline only** open
  a connection.
- **The update channel** — the pinned hosts, the release-asset URL check, the
  signature over the checksums, and anything that would let a party other than
  the pinned repository have an installer run.

## What is out of scope

- A compromised operating system, or a device an attacker already controls.
- Data you exported yourself: an archive, a CSV, a PDF copy of a note. Export
  is a deliberate plaintext path unless you give the archive a passphrase.
- Physical access to an unlocked device, or someone who knows your passcode.
- The absence of code signing, which makes Windows show a SmartScreen warning on
  first run. That is a known state of the project, not a vulnerability.
- A report about a third-party dependency that does not demonstrate an impact on
  Nexus.

## The security model

### Encryption at rest, and the keys

The records of a local account live in one SQLite database, opened through
SQLCipher with a raw 256-bit key. The key chain beside the database holds that key
only wrapped, and twice: once under a key derived from the Recovery Kit code, and
once for this device.

- **With a passcode**, the second wrap is under a key derived from the passcode and a
  device secret. The passcode is stretched with Argon2id.
- **Without a passcode**, the second wrap is under the device secret alone, so anyone
  who can use your session on the computer can open the account.
- **The device secret** is encrypted by the operating system's key store (DPAPI on
  Windows), which binds the key chain to this machine. The count of failed attempts
  and the lockout are inside the same encrypted blob, so a text editor cannot reset
  the throttle.
- **Without a usable key store**, such as on Linux without a keyring, the device
  secret and the count of attempts are in `guard.json`, a plain file that only your
  user can read. Whoever has a copy of the account's folder can then open an account
  without a passcode, and an edit of that file resets the count of attempts.
- **A remembered unlock**: when "Ask for the passcode" is set to anything but every
  time, the database key is also kept encrypted by the system's key store, without
  the passcode. It is removed when Nexus locks and at the first start after the
  chosen time; with "Never" it stays until Nexus locks. Without a usable key store
  nothing is remembered.

The wraps are AES-GCM, so a wrong passcode or a tampered key chain fails to open
rather than opening to something else.

Attachments and processed images are stored as their own AES-256-GCM containers
in a content-addressed store, keyed from the same data key, so a blob copied out
of the folder is not readable without it. The settings of the device and four short
lists of each profile are kept outside the database, unencrypted; the table in
[PRIVACY.md](PRIVACY.md) names every file and how it is protected.

### Electron hardening

The renderer is untrusted. It runs with `contextIsolation` on, `sandbox` on and
`nodeIntegration` off, it reaches the main process only through a frozen,
one-method-per-channel preload bridge, and every payload is validated in main
with a per-field validator before it is used. Navigation is denied and no window
may be opened. At packaging time the app's Electron fuses are set so the
executable cannot be started as a Node interpreter, cannot take `NODE_OPTIONS`
or `--inspect` from the environment, encrypts cookies through the OS key store,
verifies the asar archive's SHA-256 at load, and will not load an app directory
beside the executable.

### The network boundary

There are three modes, chosen once for the device, and the default is the strong
one.

**Offline only** installs four independent layers: every request whose scheme is
not local is cancelled, the proxy points at a dead loopback port, DNS is mapped
to `NOTFOUND` at the Chromium command line, and the spellchecker is off and
pointed at a `file:` base. The resolver rule is a command-line switch, so it
cannot be lifted at runtime, and that is why a mode change requires a restart.

**Offline + update checks** admits exactly three `https` hosts — `api.github.com`,
`github.com` and `release-assets.githubusercontent.com` — matched exactly, with
no wildcard and no subdomain rule, for the release API and the release download
URLs it names.

**Downloads** admits everything the update check admits, and in addition the
hosts the content you choose to fetch is served from, matched exactly over
`https`:

- `opds.library.kiwix.org`, `lb.download.kiwix.org` and `mirror.download.kiwix.org`
  — the Kiwix catalogue and its files;
- `huggingface.co` and `us.aws.cdn.hf.co` — model search and the model files;
- `build-metadata.protomaps.dev` and `build.protomaps.com` — the list of map builds,
  and the byte ranges of one build a map region is cut from.

No content is downloaded until you ask for it. The catalogue of the content packs
and the size of a map region are read when the card that shows them opens, and the
catalogue also when the assistant looks up a pack. The assistant's web search is a separate switch on top of a connected mode, off until
you turn it on, and it asks before every request.

### Update verification

The updater reads the release API of the one pinned repository over `https` and
accepts an asset only under that repository's release-download path, with no
`userinfo`, no port, no query and no fragment. Before an installer runs, the app
downloads `SHA256SUMS.txt` and its detached **Ed25519 signature**, verifies the
signature against a public key compiled into the binary, checks the installer's
SHA-256 against the signed list, and hashes the file a second time immediately
before launching it. Anything that does not verify is deleted and never run.
Replies are read under size caps and deadlines, so a hostile server cannot make
an installed copy allocate without bound.

### Build provenance

Releases are built by CI from a tag whose version matches the application's own,
with every action pinned to a commit SHA and no dependency cache. The installer
artifacts are checksummed and signed by a separate job that runs no project
tooling, and the release is created as a **draft** for a human to inspect before
it is published. A CycloneDX SBOM and the third-party notices are attached to
each release, and the build carries a GitHub build-provenance attestation, so
`gh attestation verify <file> --repo lukastojiljkovic/Nexus` answers which commit
and workflow produced a binary. Code signing is deliberately not done yet, which
is why Windows warns on first run; that is a known limitation of the release,
not a property of the code.

## What to expect

Nexus is maintained by one person, in their own time. There is **no service
level agreement and no bug bounty**, and there is no fund behind one. Reports
are read as soon as possible, and a security report is always read before
anything else. If it has been a while and you have heard nothing, a second
message is welcome rather than rude.

## Disclosure

Please give a fix a chance before writing publicly about the issue. Once a fix
is out, the finding is described in the release notes, and you are credited by
name or handle if you want to be.

## How the guarantees are enforced

Three source-level guarantees you may want to test yourself, because they are
mechanical rather than promises:

- **A local-only build cannot reach the network.** `scripts/check-egress.mjs`
  fails CI on any new network construct, and the runtime assertion lives in
  `apps/desktop/src/main/net/offline.ts`.
- **A local-only build cannot be configured into one that can.** The network
  mode is read once per launch, the switch is fail-closed on every kind of
  doubt, and a change requires a restart — see the same file.
- **A command line is never data.** `scripts/check-runner.mjs` names every file
  in the app that may start a process and enforces the same rules on each: no
  shell, no exec-family call, and no command assembled from data.
