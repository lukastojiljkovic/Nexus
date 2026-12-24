# Nexus on Linux — AppImage and the Gentoo overlay

Gentoo has no installer file. Its native unit of installation is an *ebuild* in
a *repository* (an overlay), and for a prebuilt Electron application the correct
shape is a `-bin` ebuild that unpacks a release tarball into `/opt` — portage is
not going to rebuild Chromium out of this repo. So the Linux side of Nexus ships
as three things, produced by one build:

| Artifact | What it is for |
| --- | --- |
| `Nexus-<version>-x86_64.AppImage` | Runs on any glibc desktop with no packaging at all. Mark executable, double-click. |
| `nexus-<version>-linux-x64.tar.gz` | The payload the ebuild installs. Also a fine manual install: unpack anywhere, run `./nexus`. |
| `app-office/nexus-bin/nexus-bin-<version>.ebuild` | The real Gentoo installation — `emerge nexus-bin`, with a menu entry, an icon and a `/usr/bin/nexus` symlink. |

---

## 1. Building the artifacts

The build runs **on Linux**, and only on Linux. `scripts/dist.mjs` refuses any
other host on purpose — an AppImage wants Linux tooling, and nothing here has
ever produced or opened a cross-built artifact. This used to be a statement
about the SQLite native module, which was fetched per platform and would have
landed in the archive as a Windows `.node`. Since 13.0.3 the npm package
carries all eight platform binaries and `electron-builder.yml` keeps the
TARGET's, so that half of the reason is gone and the refusal now rests on the
packaging toolchain alone.

WSL is enough — it is a real Linux userspace and the artifacts it produces are
ordinary Linux artifacts. No Docker, no VM.

```sh
# In a Linux shell with Node >= 24 and pnpm 11 (a home-directory tarball
# install of Node is fine; nothing here needs root):
pnpm install --frozen-lockfile
pnpm build                          # required in a fresh tree — see below
pnpm --filter @nexus/desktop dist
```

`pnpm build` is not optional the first time: the `@nexus/*` workspace packages
resolve through their built `dist/`, and `dist.mjs` calls electron-vite directly
rather than going through turbo, so it does not build them for you. Skipping it
fails with a Vite „failed to resolve entry for package" and no other clue.

The repo root has a `Makefile` that runs exactly those three commands in that
order, and refuses a non-Linux host up front with the reason above rather than
letting you find out at the first query:

```sh
make linux
```

It is a convenience, not a requirement — it wraps the same pnpm scripts, and
needs GNU make and a POSIX shell.

Both artifacts land in `apps/desktop/release/`.

Nothing has to be installed system-wide to build the AppImage: electron-builder
downloads its own AppImage toolchain into `~/.cache/electron-builder`. It does
need network access on the first run.

---

## 2. The AppImage

```sh
chmod +x Nexus-<version>-x86_64.AppImage
./Nexus-<version>-x86_64.AppImage
```

**No FUSE required.** The build pins electron-builder's static AppImage runtime
(`toolsets.appimage`), not the default FUSE2 one. The default produces an image
that cannot start without `libfuse.so.2`, which Ubuntu 22.04+, Fedora 38+ and
Gentoo no longer install — it fails with `dlopen(): error loading libfuse.so.2`
before any application code runs.

**The Chromium sandbox is on where the host allows it.** It needs unprivileged
user namespaces. The FUSE2 toolset passes `--no-sandbox` always, so
`appImage.executableArgs` in `electron-builder.yml` states an empty list. The
start program of the static toolset (`AppRun`, electron-builder's) still tests the
host with `unshare -Ur true` first, and adds `--no-sandbox` by itself where that
fails: Nexus then starts without this layer, and says nothing about it. Nexus
shows documents and attachments the user supplied, which is what the sandbox is
for, so it is worth allowing.

Two hosts refuse the namespaces in practice:

* **Ubuntu 23.10+**, which restricts unprivileged `CLONE_NEWUSER` through
  AppArmor. Either install an AppArmor profile for the AppImage, or run
  `sudo sysctl kernel.apparmor_restrict_unprivileged_userns=0`.
* **A kernel built without `CONFIG_USER_NS`.** Use the ebuild instead — it
  installs the SUID sandbox helper, which is the supported fallback.

Gentoo's own kernels enable user namespaces, so the AppImage runs there as-is.
The program in the `tar.gz`, started by hand, makes no such test. On those two
hosts it stops with this line instead:

> `The SUID sandbox helper binary was found, but is not configured correctly.`

---

## 3. The Gentoo overlay

### 3.1 Add the repository

The overlay is the `gentoo/` directory itself — `metadata/layout.conf`,
`profiles/` and `app-office/nexus-bin/`. Point portage at a copy of it:

```sh
sudo mkdir -p /var/db/repos/nexus
sudo cp -a apps/desktop/build/gentoo/. /var/db/repos/nexus/
sudo chown -R portage:portage /var/db/repos/nexus
```

```sh
# /etc/portage/repos.conf/nexus.conf
[nexus]
location = /var/db/repos/nexus
masters = gentoo
auto-sync = no
```

### 3.2 Licence

Nothing to do. Nexus is Apache-2.0, which is a free licence the default profile
accepts. **This section used to ask for an `ACCEPT_LICENSE` entry**, because the
package was proprietary until 2026-10-02; if you have an
`app-office/nexus-bin all-rights-reserved` line in
`/etc/portage/package.license/`, it is now unused and can be deleted.

The package is `~amd64`, so it also needs an accept-keywords entry:

```sh
# /etc/portage/package.accept_keywords/nexus
app-office/nexus-bin ~amd64
```

### 3.3 Give portage the tarball

`SRC_URI` names the GitHub release, so portage fetches the tarball itself, and
the committed `Manifest` beside the ebuild is the digest of exactly that file:
`nexus-<version>-linux-x64.tar.gz` as the release workflow published it, the same
bytes `SHA256SUMS.txt` and the build attestation on the release describe.

**A version bump regenerates the Manifest from the published tarball, never
from a local build.** One was committed for 1.1.0 and survived two bumps — to
1.2.0 and to 1.3.0 — as a digest of a file the ebuild would never fetch again: a
hash that authenticates nothing while reading as though it authenticates
something. Once the new release is out:

```sh
cd /var/db/repos/nexus/app-office/nexus-bin
sudo ebuild nexus-bin-<version>.ebuild manifest
```

### 3.4 Install

```sh
sudo emerge --ask app-office/nexus-bin
```

You get `/opt/nexus`, a `/usr/bin/nexus` symlink, an icon in the hicolor theme
and `rs.stojiljkovic.nexus.desktop` in the application menu. That desktop-file
name is not cosmetic: Electron derives its Wayland/X11 `app_id` from
`desktopName` in the app's `package.json`, and the entry's `StartupWMClass` has
to match it or the running window shows up as a second, nameless icon in the
dock instead of attaching to its launcher.

---

## 4. What Nexus needs from the desktop

**A Secret Service provider is preferred but not required.** gnome-keyring,
KWallet, or KeePassXC with Secret Service enabled lets the device-bound half of
the key chain use Electron's `safeStorage`. Without a real provider — including
the case where Electron selects its plaintext `basic_text` backend — Nexus uses
an owner-only `guard.json` with mode `0600`, beside the encrypted database. The
account can then use a passcode or explicit device-convenience mode. Private
notes keep their own mandatory credential under either account mode
([ADR-018](../../../../docs/architecture/adr/018-local-account-passcode.md),
[ADR-120](../../../../docs/architecture/adr/120-optional-account-passcode.md)).

Everything else is ordinary Chromium runtime: GTK 3, NSS, ALSA, dbus, mesa. The
ebuild's `RDEPEND` lists them; the AppImage assumes they are already there,
which on a desktop system they are.

User data lives in `~/.config/Nexus` — an SQLCipher-encrypted database plus the
key-chain files. Network use is a mode of the whole device: **Offline only** is
the default and makes no network call at all, **Offline + update checks** adds
the update check against GitHub, and **Downloads** adds the content you choose
to fetch. The mode is asked once at first start and can be changed in Settings.

---

## 5. What has and has not been proved

**Proved by running it**, on Ubuntu 24.04 under WSLg with no `libfuse2` present:
the AppImage launches, stays up, and creates `~/.config/Nexus`. The packaged tree
was also started directly on a host that began with no desktop libraries at all,
after installing exactly the Debian equivalents of the ebuild's `RDEPEND` — which
is what makes that list complete rather than plausible.

**Not proved:** the ebuild has not been run through portage, because there is no
Gentoo machine here. It is written against EAPI 8 and the `desktop`/`xdg`
eclasses, and every path in it corresponds to a file verified present in the
tarball, but `emerge` has not executed it. The first real install is the test.
