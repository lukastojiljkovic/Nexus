# Privacy

**Last updated:** 2026-12-26

Nexus is a desktop application with no server. It is built so that the answer to
"what does this app send?" is short, and so that the short answer can be checked
in the source rather than believed.

## The short version

- What you write lives in **one encrypted database per local account**, on your
  own device, with the files you attach stored encrypted beside it. Outside it,
  unencrypted, are the settings of the device and four short lists of each
  profile: the words you looked up in the dictionary, the files you opened in the
  Workshop, your 72-hour kit and the place you set in Astronomy. The table below
  names every file Nexus writes.
- **There is no telemetry, no analytics and no crash reporting.** Nexus contains
  no code for any of them, and starts the one dependency that brings its own
  telemetry with its sending switched off (see below). None can be added
  quietly: `scripts/check-egress.mjs` fails CI on a new network construct in the
  desktop app.
- **Nexus contacts nothing by default.** On the first start after 1.5.0 it asks
  once what it may use the network for, and the default — and the fail-closed
  answer — is **Offline only**, in which no connection is opened at all, not
  even a version check.
- **The app requires no online account.** A Nexus "account" is a local set of
  profiles on your machine, opened with a passcode or, if you choose so, without
  one; it is not registered anywhere and there is nothing to sign up for.
- **No Nexus server exists to send anything to.** No hosted backend has ever
  run, and Nexus has no online service to sign into.
- **Which parts of Nexus may touch the network is a mode of the whole device**,
  not a per-feature setting. There are three: **Offline only**, **Offline +
  update checks** and **Downloads**, each one allowing a short, compiled-in list
  of hosts and nothing else. The assistant's web search is a separate switch on
  top of a connected mode, off until you turn it on, and it asks before every
  request.

## What Nexus stores, and where

What Nexus keeps, it keeps in its own data folder. On Windows that is
`%APPDATA%\Nexus`, on Linux `~/.config/Nexus`, on macOS
`~/Library/Application Support/Nexus`. The **About** card in Settings prints the
exact path for your installation. In a portable build — one with the
`portable.txt` marker beside the executable — that folder is `NexusData` next to
the executable instead, on the USB stick or disk it was started from.

In the table, `<account>` stands for `accounts/<accountId>`, the folder of one
local account.

| What | Where | Encrypted at rest? |
| --- | --- | --- |
| Your notes, tasks, calendar, documents, study cards, finances, habits, focus sessions and the rest | One database per local account: `<account>/nexus.db`, with `nexus.db-wal` and `nexus.db-shm` beside it while it is open | **Yes** — SQLCipher, opened with a raw 256-bit key |
| Everything kept as a file rather than a row: attachments on notes and tasks, document previews, and your profile picture | `<account>/blobs/` | **Yes** — an AES-256-GCM container per file |
| Files attached to private notes | `<account>/private-blobs/` | **Yes** — an AES-256-GCM container per file, under the key of the private notes |
| The list of local accounts, as the lock screen shows it (names and creation dates), and which one was used last | `accounts.json` | No, deliberately: the lock screen lists these before anything is unlocked |
| The key chain: the key of the database, wrapped, with the salts and parameters the wraps need | `<account>/keychain.json` | Wrapped twice. One wrap opens with the code of the Recovery Kit. The other opens with your passcode together with a secret of this device; in an account without a passcode, with that secret alone. The secret is encrypted by the system's key store (DPAPI on Windows) |
| That secret of the device and the count of wrong passcodes, where the system has no key store Nexus can use, such as Linux without a keyring | `<account>/guard.json` | No — a file only your system user can read. Whoever has a copy of the account's folder can open an account without a passcode; an account with one still needs its passcode or its Recovery Kit |
| Your choice under **Ask for the passcode** and, unless it is "Every time Nexus starts", the key of the database | `<account>/remembered-unlock.json` | The key is encrypted by the system's key store. While it is there, anyone who can use your session on this computer, and any program the key store answers, can open the account without the passcode. It is removed when Nexus locks and at the first start after the chosen time; with "Never" there is no such time, so it stays until Nexus locks |
| A decrypted copy of a file you asked to open in another application | `<account>/tmp-open/` | No — it is the plaintext file the other application needs. It is deleted when Nexus locks, unless another program still holds it open. Closing Nexus does not delete it. What is left is deleted at the next start, so close the file and lock Nexus before you close Nexus |
| The code generated from a circuit you ran in Electronics, with what its build made | `<account>/elec-run/` | No. It is replaced at the next run of that circuit, and it stays when the circuit is deleted |
| What a version from before encryption left, until the first unlock has encrypted it | `<account>/nexus.db.pre-encryption`, `<account>/attachments/` | No. It is deleted when the encrypted copy is in place |
| The network mode | `network.json` | No — it is a preference, not data |
| Which modules are shown, and their order | `visibility.json` | No — a preference |
| When the last update check ran | `updates/last-check.json` | No — a timestamp |
| The installer of an update you started. It stays after the update | `updates/` | No — a public file |
| A download that is not finished | `downloads/` | No — public content |
| Content packs you installed | `packs/` | No — public content, each pack signed and checked file by file |
| The Reader's search index of those packs, in a folder per profile | `reader-cache/` | No — text of the packs |
| Wikipedia and other Kiwix libraries you downloaded, and a list that also holds the paths of the ones you added from your disk | `zim/` | No — public content |
| Map regions you downloaded | `maps/` | No — public content |
| Language models you downloaded, and a list that also holds the paths of the ones you imported from your disk | `models/` | No — public files |
| Whether the assistant may search the web, and the SearXNG instance you named | `assistant-web.json` | No — a preference |
| A Brave Search key, if you gave one | `assistant-web-secrets.json` | **Yes** — by the system's key store (DPAPI on Windows), and never written to a log. Where the system has no key store, Nexus does not keep the key |
| Settings of this device: theme, accent, language, shortcuts, defaults and how pages are shown. After an upgrade from a version before 3.0.0 also your answers to the setup questions it asked, with your trade in your own words | `Local Storage/`, part of Chromium's own storage; in a portable build `session/Local Storage/` | No |
| Four lists of each profile: the words you looked up in the dictionary, the names and paths of the last files you opened in the Workshop, your 72-hour kit, and the coordinates of the place you set in Astronomy | The same `Local Storage/` | No. No archive carries them, and they stay when the profile or the account is deleted. The words and the files can be cleared on their pages, but traces of cleared text can stay in the files of this storage |
| The last diagram you typed into the Mermaid window of Canvas, one for all accounts of this computer | The same `Local Storage/` | No. It stays until you type another |
| On Windows, the key that the entries above marked "by the system's key store" are encrypted with | `Local State`, and an older copy in `Local State.before-2.0.3` after an upgrade from 2.0.0 to 2.0.2; in a portable build under `session/` | The key is, by Windows (DPAPI) |
| Caches and state that Chromium keeps for itself | `Code Cache/`, `GPUCache/`, `Network/`, `Preferences` and others beside them | No. Nexus does not write to them |

Nexus writes nothing else to that folder. It keeps **no record of the window's
position or size**, and it writes **no log file** of its own: diagnostics go to the
developer console, not to a file beside your data.

Outside that folder Nexus writes in two cases:

- **Where you tell it to**: an export, a backup, a PDF, a converted file, generated
  code.
- **In the system's temporary folder**, in a portable build too, while a job needs a
  file: the page the Reader is printing, the battery report in the Lab, and the
  working folder of the chess engine and of the converter of DWG drawings, with a
  copy of the drawing. Each is deleted when the job ends, but can stay behind after a
  crash. And when a very large list is sorted, such as a deck of tens of thousands of
  cards, a part of it, unencrypted, for as long as the sorting lasts.

A notification is handed to your operating system with its text, such as the title of
a task or an event.

## What leaves the machine

**Offline only (the default).** Nexus makes no network call of any kind. This is
enforced where a packet would have to pass, not by a setting somebody checks:
every request whose scheme is not local is cancelled, the proxy is pointed at a
dead loopback port, DNS is mapped to `NOTFOUND` at the Chromium command line,
and the spellchecker (the one client Chromium runs without being asked) is off.
See `apps/desktop/src/main/net/offline.ts`.

**Offline + update checks.** Nexus contacts GitHub for one purpose: checking for
and downloading a new version of Nexus itself. That connection is limited to
three hosts, matched exactly, over `https` and nothing else:

- `api.github.com` — the release API the check reads;
- `github.com` — the release download URL the API names;
- `release-assets.githubusercontent.com` — where GitHub redirects a release
  asset.

The check itself is a single `GET` of
`https://api.github.com/repos/lukastojiljkovic/Nexus/releases/latest` with the
two headers GitHub's API asks for (`Accept: application/vnd.github+json` and
`X-GitHub-Api-Version: 2022-11-28`). As with any HTTP request, GitHub also sees
the device's IP address, and Chromium adds the user agent, which names Nexus, its
version and your operating system, and the language of your system. A cookie that a
host sets is kept in memory, goes back to it with a later request, and is gone when
Nexus closes. **Nothing about your notes, your files or your settings in Nexus is in that
request.** The automatic check runs at most once a day, and a check downloads the
release description and nothing else — an installer is fetched only after you
press Install.

**Downloads.** Everything above, and the content you choose to download: the
signed content packs and their catalogue, Wikipedia and other Kiwix libraries,
language models from Hugging Face, and map regions from Protomaps. The connection is limited to these hosts,
matched exactly, over `https`:

- the three GitHub hosts above, which also serve the content packs from
  `lukastojiljkovic/nexus-packs`;
- `opds.library.kiwix.org`, `lb.download.kiwix.org` and
  `mirror.download.kiwix.org` — the Kiwix library catalogue and its files;
- `huggingface.co` and `us.aws.cdn.hf.co` — model search and the model files;
- `build-metadata.protomaps.dev` and `build.protomaps.com` — the list of map
  builds, and the parts of one build a map region is cut from.

No content is downloaded until you ask for it. Two lists are read before that: the
catalogue, when the card of the content packs opens in Settings or the assistant
looks up a pack, and the list of map builds with the parts of the newest one that
give a region's size, when the card of that region opens on the map. A search for a model sends the words you typed to
Hugging Face; the catalogues and downloads send nothing about you beyond
your IP address, the user agent and the language of your system. Packs,
libraries and models are checked against a signature or a checksum; a map region
that is cut from a build has no published checksum and is checked by size.

**Web search in the assistant** is not a mode. It needs Offline + update checks
or Downloads, and your own consent in the assistant's settings, and it is off
until both hold. Each search and each page the assistant opens is shown to you
first, with the host it goes to, and nothing is sent unless you confirm it. A
search sends the query to the provider you chose: Wikipedia (the default, in the
app's language), a SearXNG instance you name, or Brave Search with your own key.
A page is fetched from its own site, and from the site it redirects to if it does.

**Docker, if you use it for circuit code, makes a connection of its own.** The
Docker profile of the runner in Electronics starts Docker on your computer, and on
the first run Docker, not Nexus, downloads an image from Docker Hub, in every
network mode, Offline only included. The runner is off until you enable it, and
the dialog says this before you press Run.

**In every mode there is no telemetry, no analytics and no crash reporting.** No
code in Nexus implements one, and the egress gate above would fail CI on the
first network construct added to the app.

One dependency contains telemetry of its own: ONNX Runtime, Microsoft's library
that runs the voice and translation models. On Linux and macOS it can send usage
events to Microsoft; Nexus starts it with that switched off
(`ORT_DISABLE_TELEMETRY`). On Windows the library has no such switch and sends
nothing itself: it writes trace events to Windows' own event tracing (ETW),
which are recorded only while a tracing session collects them. Nexus starts no
such session. What Windows itself collects is set in Windows, under Diagnostics
& feedback.

## Choosing a network mode

Nexus asks the network question once, on the first start after 1.5.0, of a new
installation and of a device upgrading from an older version alike, because no
earlier version ever recorded a choice. The question is asked before any
account is unlocked.

**Offline only (the default).** No network call. A device that has never
answered the question, or whose answer is missing or unreadable, is in this
mode — "I could not tell" and "it is off" are the same outcome.

**Offline + update checks.** Only the update check described above.

**Downloads.** The update check, the downloads you start yourself, and the two lists
described above.

You can change the mode at any time in **Settings → Privacy → Network and
updates**. The change takes effect after a restart, because the network boundary
is installed while the application is starting; that is a property of the
boundary, not an inconvenience to be removed later.

## Backups and exports

- **A manual export** writes a portable archive to the path you choose in the
  system save dialog. You can protect it with a passphrase at creation time, in
  which case the archive is sealed under a key derived from it (Argon2id). If
  you leave the passphrase empty, the archive is a plain file — that is a
  deliberate, confirmed choice, and the copy is then no better protected than
  the folder you put it in. Private notes are in the archive only when it has a
  passphrase and Private is unlocked during the export.
- **A scheduled backup** copies the same archive, without the private notes, to a
  folder you choose, and it is always encrypted: a schedule cannot ask for confirmation, so this surface
  has no plaintext branch at all. The passphrase is stored wrapped under your
  data key and is only readable while the application is unlocked.
- **Neither form is sent anywhere.** Both are written to a location you named,
  on this device or on a drive you mounted.

## Retention and deletion

- **Deleting a local account** from the application erases that account's
  directory, with its database, its attachments and its key chain. It is immediate,
  and there is no grace period and no undo; the dialog reminds you to export first.
  A file that another program holds open is erased at the next start.
- **Outside the account's directory** nothing is erased with an account. The lists and
  settings of its profiles stay in Chromium's storage, and so does the Reader's search
  index in `reader-cache/`. So does what belongs to the device: its preferences, a Brave
  Search key, and downloaded packs, libraries, maps and models with their lists.
- **After a profile is deleted**, the same lists, settings and search index of that
  profile stay. Its Gallery pictures and the tickets of its Culture plans stay in the
  encrypted attachment store, and code generated from its circuits stays unencrypted in
  `elec-run/`, until the account is deleted.
- **Deleting a note, a task or another record** takes it off its page and out of
  the search. Most kinds of record are only marked as deleted: the row stays in
  your encrypted database until the profile or the account is deleted or a
  restore replaces the profile, and a file attached to it usually stays in the
  encrypted attachment store. Where Nexus offers an undo, it takes that mark
  away. Private notes and conversations with the assistant are not marked but
  removed.
  - A notification that was already shown keeps its title.
  - The assistant can still quote a deleted record until its index is refreshed,
    which happens when you first use the assistant after an unlock.
  - An export still names a deleted subject or account that other records use.
  - What is removed from the database is not overwritten at once. How long it can
    still be found inside the file is a property of SQLite's own page handling.
  - There is no copy on a server, because there is no server.
- **Uninstalling** the application does not delete your data folder. The
  uninstaller offers to remove it — with the update cache and the folder Nexus
  2.0.0 to 2.0.2 wrote under `%APPDATA%\@nexus\desktop` by mistake — and keeps
  them by default.

## Your rights, and the law

Everything you put into Nexus stays on your device, and there is no Nexus
service that receives anything. In Offline only nothing is transmitted at all.
In the connected modes, the hosts named above see your IP address, and a search
you confirm sends its words to the provider you chose; those services handle
that under their own privacy policies.
If you are in the EU or in Serbia, the remedies you have over the data on your
device are the ones your local law gives you over your own equipment.

Nexus has no account server, and there is no Nexus service to sign into.
Should Nexus ever offer an online service, this document will name the
controller, the hosting region and the retention window **before** that release,
not after.

Requests about personal data, and questions about this document, go to
**stojiljkovic.d.luka@gmail.com**.

The supervisory authority in Serbia is the **Poverenik za informacije od javnog
značaja i zaštitu podataka o ličnosti** (Commissioner for Information of Public
Importance and Personal Data Protection), <https://www.poverenik.rs/>.

## Changes to this document

Every material change gets an entry in [CHANGELOG.md](CHANGELOG.md) and a new
"last updated" date here. If telemetry is ever added — it is not planned, and it
would change the first paragraph of this document — it would have to be opt-in
and this document would have to say so **before** the release that adds it.
