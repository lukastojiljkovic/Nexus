# Changelog

All notable changes to this project are documented here. The format is
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- **The privacy and security pages name every file Nexus writes and how it is
  protected**: also what is kept outside the encrypted database, what an account
  without a passcode, a remembered unlock and a system without a key store change,
  what stays after an account or a profile is deleted, and the language of the system
  and the cookies that go with a request.
- **The privacy page says what deleting a record does.** Most deleted records stay in
  the encrypted database, marked as deleted, until the profile or the account is
  deleted or a restore replaces the profile. The page said that they are removed.
- **The privacy and security pages name what is read when a card opens**, in the
  Downloads mode: the catalogue of the content packs, which the assistant also reads
  when it looks up a pack, and the list of map builds with the size of a region. No
  content is downloaded until you ask for it.
- **The website and the documents say what opens the private notes.** They have a key
  of their own. A password of their own or the account passcode opens it. The code of
  the account's Recovery Kit opens it too, if the notes have a recovery code. After
  the data folder moves to another computer or system account, the old password can be
  refused until the code has opened them once, and notes without a recovery code may
  then not open at all: export them before the move. There is no second kit.
- **The website and the documents say what an archive leaves out.** Private notes go
  along only when the archive has a password and Private is unlocked, and only a
  restore brings them back. A scheduled backup never carries them.

## [3.0.1] - 2026-12-24

A security release: every Nexus 3.0.0 user should update. It also carries the
dependency updates since 3.0.0.

### Changed

- **Electron 44.12.1**, from 44.9.3.
- **The assistant's language model runs on Vulkan on every graphics card.** On a
  computer with NVIDIA's CUDA installed it used CUDA until now. The CUDA libraries
  are no longer in the package, which makes the installed app about 520 MB smaller
  on Windows.
- **Mahjong has a new board, Fortress**, with 144 tiles in four layers. A game
  saved in an earlier version opens with the same tiles left, its time and its
  shuffles, laid out on the new board.
- **Every licence notice is in one place.** Settings → Licences also lists the
  parts inside the native libraries and the installers, every font and the data
  tables, each with its full text, and the texts are in the installed app under
  `resources/licences`. The sources of libvips, of the LGPL and MPL libraries
  built into it, of the AppImage's start program and of two of the Windows
  installer's plug-ins are attached to the release.
- **The AppImage no longer brings six system libraries of its own** (the tray
  icon's and notifications' among them). Nexus uses the ones the desktop has, as
  the tar.gz does.
- **The texts about the network are exact.** The privacy page, the README, the
  manual and Settings say what each network mode contacts, what a web search
  sends and how a download is checked. The sentence beside the assistant's web
  search switch now also names the pages it opens, each after you confirm it; it
  used to say that nothing but your query leaves the computer. ONNX Runtime, the
  library behind voice and translation, can send usage events on Linux and macOS;
  Nexus itself now switches that off. On Windows it has no such switch and sends
  nothing itself, but it writes trace events to Windows, as the privacy page explains.
- **The translator and the assistant say when Windows lacks what they need.** Both
  use Microsoft Visual C++ Redistributable (x64), which Nexus does not include.
  Where it is missing or out of date, the page now names it and has a button that
  opens Microsoft's download page in your browser.
- **Updated libraries:** the Tiptap editor 3.35.1, MapLibre GL 6.21.0,
  dxf-viewer 1.0.51, mathjs 15.3.0, KaTeX 0.19.1, Transformers.js 4.3.2,
  sharp 0.35.6, hash-wasm 4.13.0 (the Argon2id behind the passcode and the
  Recovery Kit), pbf 5.2.1 and music-metadata 13.6.3. three.js stays on 0.186,
  the line dxf-viewer accepts, so the app ships one copy of it. The third-party
  notices list the new versions.
- **Build tools:** electron-builder 26.18.0, Vite 7.3.8, Vitest 5.1.2 and
  Turborepo 2.11.13.

### Fixed

- **Nexus did not open on a Mac, in 3.0.0 or earlier.** The app in the macOS
  package was changed after it was signed, so macOS called it damaged or closed it
  at once. It is now signed last, and every release checks the finished package on a Mac before it is
  published. The first start needs **Open Anyway** in System Settings → Privacy &
  Security; the README has the steps.
- **Private notes refused their own password after the account was opened with
  its recovery kit on another computer, and the recovery code, which was meant to
  open them too, was asked for nowhere.** The Private lock screen now takes the
  recovery code and lets you set a new password; after a move to a new computer it
  asks for the code at once. If you made a new recovery code while private notes
  were locked, use their password: that code does not open them.
- **Private notes that open with the account passcode kept the old one after you
  changed it.** They now change with the account. If yours still open only with the
  previous passcode, enter the present one, then the previous one in the field that
  appears, and they are set right.
- **A new recovery code made while private notes were locked took their recovery
  away without a word.** Nexus now says so first. Enter the present code there, and
  the new one opens the private notes of every profile. Setting up private notes in
  a second profile asks the same.
- **A new recovery code could vanish from the screen before it was written down,**
  as soon as the window lost and got back the focus, or when its page was left while
  the code was being made. The code from before opened nothing any more by then.
  Nexus now shows the new one above every page until you press "Continue". If this has
  happened to you, make another new code in Settings.
- **A lock that came while private notes were being unlocked could leave them
  open:** at once after their own lock or a minimised window, and after a lock of
  Nexus at its next unlock, without their own password. They now stay locked.
- **A new passcode and a new recovery code made at the same moment could undo each
  other,** so that the one Nexus had just shown did not open the account. Settings now
  finishes one before it starts the other.
- **An open PDF preview kept Nexus running after its main window was closed, with
  the account still open.** Closing the main window now closes the previews too
  and ends the program.
- **On a Mac, Nexus stayed open without a window after it was closed, and the
  Dock brought it back without asking for the passcode.** Closing the window now
  ends the program, ⌘Q quits it, and a restart from the settings no longer leaves
  a second copy running.
- **On a Mac, ⌘R reloaded the page and ⌥⌘I opened the developer tools.** The menu
  bar no longer has them.
- **On a Mac, refusing or closing the Keychain question made the account look
  like data from another computer**, with only the recovery kit and deleting the
  account as ways on. Nexus now says that the Keychain did not answer and offers
  to open again, which brings the question back. The recovery kit still opens the
  account without the Keychain; its key then lies in a file only you can read, and
  goes back into the Keychain once that answers.
- **On a Mac the assistant said that there was not enough memory for any local
  model.** It counted only the memory that macOS keeps empty, which is close to
  nothing on every Mac. It now also counts what macOS frees as soon as a program
  asks for it.
- **The scanner read a picture and then showed no text and "Average confidence:
  0%", on every system.** The page now gets the lines that the engine read, each
  with its confidence.
- **Almost every "Copy" button did nothing, on every system**, the recovery code's
  among them. They work now, and one that fails says so in the same place. Pages
  still cannot read the clipboard, and only Nexus's own page can write to it.
- **The full-screen button on a recorded video did nothing, on every system.** The
  video now fills the screen.
- **Text copied out of private notes stayed on the clipboard, although the notice
  said that it would be cleared.** Nexus now clears it after 30 seconds, also from
  the background or while locked, and at once when it closes. Whatever you copied
  since then stays. If Nexus could not read the clipboard, it says that the text
  stays there.
- **Backups that named a deleted Culture venue or a removed pantry item could
  not be restored.** A visit or plan whose venue was deleted, or a shopping line
  whose pantry item was removed, kept its link in the backup, and restoring
  refused the whole profile. Such backups, including the ones 3.0.0 wrote, now
  restore; the row keeps the venue's or the item's name.
- **The same happened after many other ordinary deletions**: a deck or a card
  that was already practised, a subject, an exam, an account, a subscription, or
  a task with subtasks. Such backups, including the ones 3.0.0 wrote, now
  restore. The preview lists by name the records that come back on their own and
  the few that cannot, such as a card without its deck, before you confirm. A
  deleted account that still has transactions comes back as archived, so the
  balances stay right, and so does a deleted subject that still has a deck or an
  exam, with its cards.
- **A backup with a recording or a music file over 50 MB could not be opened.**
  The limit is now the largest file Nexus itself accepts, 512 MB.
- **A backup could also be refused** because of an Anki card with an empty
  side, a payee or a note cut in the middle by a bank CSV import, a transfer
  between two accounts of which one later changed its currency, more than ten
  thousand changes in Pantry, or two odometer readings on one day in Car.
- **An export is now read back before it is written.** If a restore would refuse
  it, for its content or its size, nothing is written, the older file stays, and
  the message names the module and the record. An export that fails for any reason
  no longer destroys the file it was saved over.
- **An automatic backup that could not find some attached files counted as
  successful**, and older copies were deleted after it. It now says that files are
  missing. The copy is kept without them, and no older copy is deleted.
- **An automatic backup could delete the backups of another computer or another
  profile** with the same name in the same folder. The file name now says which
  profile on which computer wrote it, and only those files are cleaned up.
  Backups made by earlier versions stay until you delete them yourself.
- **Undoing an import or a restore also deleted everything written after it,
  without a word.** If newer work would be lost, Nexus now lists it and asks
  first; keeping it is the default. The profile's name, picture and settings count
  as well, and what Nexus writes by itself, such as a due subscription, does not.
  The practice history of deleted cards is not in a backup: a restore removes it,
  and so does undoing an import or a restore.
- **An undo also deleted what no backup carries**, even the undo of a small
  import: the loans in Library, the tickets in Culture, which recipes are in a
  Cookbook collection, the reading history in Reference, and the assistant's
  chosen model and its options. It now keeps them. A restore still deletes them,
  the preview says so, and its undo brings them back.
- **A restore and an import forgot the target retention of a single subject or
  deck.** The backups had it, those of 3.0.0 as well, and now it is read.
- **A restore or its undo that failed halfway could leave the profile without
  part of its data.** Both now change everything or nothing, modules included,
  and work for a study plan with several topics on one day.
- **A note moved in or out of Private could be lost, or show up in Notes again,
  when a restore or an import was undone afterwards.** Such a move now ends the
  option to undo, and both dialogs say so before you confirm. After a restore
  that also brought back private notes, undoing still works and takes the move
  back too.
- **A private note with a file larger than 50 MB could not be moved to Notes,
  and every try left an empty note there with some of its files.** The dialog now
  says that the file is too large, and a move that fails, or that a lock
  interrupts, leaves nothing of the note in Notes. An empty note from an earlier
  try is still there and can be deleted.
- **Words of a note you moved into Private could stay in the search index's
  data, inside the encrypted database.** Search no longer found them. A move into
  Private now clears them, and any that earlier moves left there.
- **A move into Private was reported as failed, although the note had moved,
  when one of the note's files could not be deleted from the disk.** The move now
  finishes and is reported as done; such a file stays on the disk, encrypted.
- **The assistant could still find and quote a note after you moved it into
  Private, and the text of its files, if it had read them before.** A move into
  Private now takes them away from the assistant. The first unlock after this
  update does the same for the notes you moved earlier, and clears the words they
  left in the search index. Answers that already quote such a note stay in their
  conversations.
- **The same happened when a restore, or undoing one, put a note back into
  Private:** the assistant could still find its text, and its words stayed in the
  search index's data. Both now clear them at once.
- **A second double click on the icon opened a second Nexus over the same data**,
  and the two could overwrite each other's private notes and settings. The window
  that is already open now comes up instead. A portable Nexus and an installed one
  still run side by side.
- **A start that failed said nothing**, so Nexus seemed not to open at all. A
  dialog now says what failed.
- **The source links of Cookbook recipes did nothing when clicked.** They now open
  in your browser.
- **Correcting a subscription could charge the months it had been paused.** After
  a pause, a change of its price, name or note wrote a payment for every month in
  between. Now only a change of its start date or of the days it falls on moves
  the next payment.
- **A recording longer than the automatic lock was lost**, and so was one that
  was running when Nexus was locked or closed. While the Recorder records, Nexus
  does not lock itself; locking or closing it ends the recording and saves it
  first. One that reached the largest size or length Nexus can store, or whose
  microphone or camera was unplugged, was lost too; it now ends there and is
  saved. One that cannot be saved, for example because the disk is full, is kept
  until Nexus closes, and a message offers to try again.
- **Changes made to an attached file in another program were lost** when Nexus
  locked, because the file it opens is a copy. The copy is now read-only, so the
  other program asks where to save, and the button says "Open a copy".
- **After one paste of more than 256 KB nothing typed later in that note was
  saved**, even when the paste was removed as the message asks. The note now goes
  on saving once the paste is removed.
- **In Culture, one visit or place could be saved over another.** With the form of
  one open, "Edit" on a second kept the first one's text, and "Save" wrote it over
  the second. Each now opens in its own form.
- **A visit, a place, a plan or a music entry in Culture that could not be saved was
  lost**, such as a visit without a date, because its form closed first; so was a
  change of the emergency card's own fields. The form now stays open and says so.
- **Two texts promised more than Nexus does.** An automatic backup has no private
  notes in it, and the transactions of a deleted account stay in the ledger.

### Security

- **An image on a canvas board could make Windows connect to another computer**
  (GHSA-6qfx-5jcg-2fc2, moderate), also in offline mode, and send it the signed-in
  user's NetNTLM credentials. The drawing had to be pasted, dropped or restored
  from somebody else. A board now keeps only the images embedded in it, and Nexus
  refuses every file address that names another computer, unless it runs from
  there itself.
- **Opening an attachment could run it as a program on Windows**
  (GHSA-fgcg-j6w2-8qr3, high), when its name held two extensions, such as
  `Ugovor.exe.pdf`, and Nexus did not recognise its content. The copy that is opened
  now has no extension then, whatever the name holds.
- **music-metadata 13.6.3**, which reads the tags of the music you import in
  Culture, replacing 12.2.2, for GHSA-6fmh-662p-w6f5 (moderate): a crafted M4A
  file could fill the app's memory and close it. Such a file is now refused as
  unreadable.
- **DOMPurify 3.5.1**, the sanitiser between a diagram's Mermaid source and
  the window, replacing 3.4.17, for GHSA-hrxw-jjj6-2g2j (high) and
  GHSA-qm7q-q8h9-jg8q (moderate): in its SAFE_FOR_TEMPLATES mode, which is
  off in Mermaid's defaults, sanitised output could put a template expression
  back together when it was parsed again.
- **es-toolkit 1.54.0**, replacing 1.50.0, for GHSA-mc5p-3gj7-h877 (high): its
  `template` function could run options from outside as code. It comes with
  Mermaid, which draws the canvas's diagrams and never calls that function.
- **cross-spawn 7.1.2**, replacing 7.0.6, for GHSA-ghv9-86vm-4v8m (critical)
  and GHSA-w3gc-668g-rf8f (high): on Windows, an argument passed to a batch file
  could break out of its quoting and run a command. The shipped copy comes
  through Excalidraw's `cross-env` and through node-llama-cpp.
- **cmake-js is no longer installed with the app.** Its copy of node-tar was
  affected by twenty node-tar advisories published on 2026-12-01 and
  2026-12-02, and it goes with it. node-llama-cpp runs cmake-js only to compile
  llama.cpp from source, which Nexus never does.
- **semver 7.8.6, 6.3.2 and 5.7.3**, for GHSA-rfgr-cjwv-66j6 (moderate): parsing
  a crafted version range could take very long. The shipped copy, 7.8.5 until
  now, comes through node-llama-cpp, which parses no range with it; the others
  are build tools.
- **http-cache-semantics 4.3.0** in the build toolchain, replacing 4.2.0, for
  GHSA-f27v-pv5m-c5g6. It is reached only through electron-builder's downloads.
- **node-tar 7.5.24** in the build toolchain, for GHSA-ph3c-p786-j4rp. The other
  node-tar advisories are fixed only in tar 8, which electron-builder and
  node-gyp do not accept yet. Their build-time copies read no untrusted archive
  and are tolerated in the toolchain audit, each with its reason.
- **fast-uri 3.1.9** in the build toolchain, replacing 3.1.8, for
  GHSA-wjr9-j795-jxcr, GHSA-w74x-v6f9-j3xg, GHSA-333x-w4r6-6crp and
  GHSA-xhq7-xmqj-769h. It is reached only through electron-builder's ajv.
- **minimatch 11** for eslint and typescript-eslint, for GHSA-g3hv-75wg-m249
  and GHSA-c859-jr93-m5j4. electron-builder's own copies, 10.2.6 and 9.0.9, are
  fixed only in minimatch 11, which it does not accept yet. They run at build
  time only and are tolerated in the scanner settings, each with its reason.

## [3.0.0] - 2026-10-24

This release removes the first-run questionnaire, makes the account passcode
optional, and closes the v2.5.1 defect round across Linux startup, the cookbook,
astronomy, Gallery, translator memory and content-pack downloads.

### Added

- **Gallery**, one searchable place for images from installed art packs, images
  found in downloaded Reference libraries, and personal pictures imported into
  encrypted local storage. Personal images have generated thumbnails, editable
  metadata, a full viewer, delete confirmation and archive round-trip support.
- **Translator model memory controls.** The Translate tab reports whether the
  selected NLLB model is absent, loading, resident or ejecting, and can load,
  translate and eject it explicitly. Ejecting terminates its worker and releases
  the memory.
- **Determinate content-pack downloads.** Downloads now show byte progress,
  received and total bytes, speed, elapsed time and file count, beside pause,
  resume and cancel.
- **A Milky Way sky and a textured Pluto** in the `planet-textures` pack and the
  solar-system view.
- **Cookbook filters that combine with search:** course, tag, collection,
  favourite, source and completeness.

### Changed

- **Accounts may have no passcode.** A no-passcode account is labelled as device
  convenience rather than a secret-protected boundary. Private notes still
  require their own independent credential.
- **Linux no longer requires a keyring.** Nexus uses the system Secret Service
  when available. Electron's plaintext `basic_text` backend is not treated as a
  vault; without a real backend Nexus writes an owner-only local guard with mode
  `0600` on POSIX.
- **The first-run questionnaire is gone.** Account creation names the personal
  profile with a localized default and opens the shell directly; every
  registered module is visible on a new install.
- **Content Packs is its own Settings category**, separate from Data.
- **Whisper tiers describe the actual trade-off.** `whisper-small` keeps its
  stable pack id and is labelled as the highest-accuracy, slowest tier rather
  than merely “small”.

### Fixed

- **Cookbook recipes save reliably.** Quotes, commas, blank time fields and an
  empty initial steps list round-trip through the real renderer-to-main path,
  and a main refusal is no longer reported as a missing title.
- **A planet-texture rebuild cannot inherit an old pack.** The builder stages
  the new folder and replaces the previous output, so stale images, a stale
  manifest or an old signature cannot survive beside fresh content.
- **Live QA layout defects:** undersized visibility arrows and astronomy labels,
  Scanner's native file target, overlapping Boards rows, and Calendar's template
  popover opening from an offscreen trigger.
- **Gallery validates encoded image dimensions before decoding**, so a tiny file
  declaring a decompression-bomb canvas is refused before a raster allocation.
  Its tag list now uses the active Serbian/English collation.
- **Account recovery publishes the owner guard safely** and restores the previous
  guard if the keychain commit fails, so a failed migration cannot strand an old
  keychain behind a new device secret.
- **Translator ejection never creates a worker just to dispose it.**
- **The assistant runtime closes without an exit/unload race.**
- **The tool-runner test waits for the child process to start** rather than
  assuming it will print inside a fixed 250 ms window under parallel load.

### Security

- **The release-signing key is rotated for 3.0.0.** The original private key is
  no longer available, so installed 2.5.0 and earlier copies cannot verify this
  release as an in-app update. Download 3.0.0 once by hand; later updates use
  the new key (ADR-121). The new catalogue and rebuilt pack manifests use the
  new key; existing pack manifests stay installable through the app's
  content-pack-only legacy keyring.
- **undici 6.29.1**, replacing 6.29.0 for
  GHSA-xjj6-f33q-929c. The affected copy is build-time only through
  electron-builder and `node-gyp`; the direct Electron download uses 7.x, which
  remains on the patched line.

## [2.5.0] - 2026-10-23

The translator reads 202 languages, the map is whatever part of the world you
download, and every planned content pack is out. The assistant's model runs as
you set it and keeps a long conversation going, and the solar system can be
explored body by body.

### Added

- **A translator for 202 languages.** The Translate tab translates as you type
  between any two of the languages NLLB-200 (Meta AI) reads, on your computer
  and with no internet. The model comes as a signed pack in three sizes: 600M
  (0.91 GB), 1.3B (1.94 GB) and 3.3B (4.47 GB); the larger ones translate
  better and more slowly, and with more than one installed a switch chooses.
  The source language is detected until you pick one, a language is found by
  its name in either interface language, its English name or its code, and
  Serbian can be shown in Latin or Cyrillic. The assistant opens the page with
  a text and a pair of languages. The models are CC BY-NC 4.0, named in their
  packs.
- **Maps of the world.** The Maps page opens on a world outline. A click on a
  territory opens its card: whether it is downloaded, the exact size at each
  detail (overview, towns and roads, or full detail) worked out before anything
  downloads, and download, update and delete. The card moves up to the
  territory's continent or the whole world. A region is cut, as it downloads,
  from the Protomaps daily build of OpenStreetMap; a download pauses, resumes
  and cancels, several regions draw together, and the search reads the places
  of every region downloaded. It needs the Downloads network mode. The largest
  countries at full detail (France, Australia, Brazil, China, the United
  States, Canada and Russia), Europe at full detail and the world at towns and
  roads are too large to plan and are refused with that reason; each of them
  downloads at less detail, and the whole world at full detail is the build
  file itself.
- **The world outline marks every disputed territory.** Disputed polygons are
  hatched and dashed over the map, and tiny disputed islands are points at world
  scale. A territory's card names every disputed area in or overlapping it and
  names the parties in alphabetical order in the reader's language, without
  saying who administers it or who is right. The layer comes from Natural
  Earth's 1:10m disputed areas, with explicit decisions for records whose notes
  are empty, outdated, or too narrow. Kosovo is drawn as part of Serbia and
  marked disputed.
- **Every planned content pack.** New in the catalogue: the planet textures for
  the solar system, the Stockfish 19 chess engine, GNU LibreDWG for DWG
  drawings, the scanner's OCR data for English and Serbian in both scripts, food
  preserving and cooking without power, the USDA canning recipes, the nonogram
  pictures and the three translator models.
- **Nonogram pictures.** With the nonograms-pictures pack, a nonogram of 10, 15
  or 20 cells a side is one of 230 pictures from game-icons.net (CC BY 3.0),
  each proven to have a single solution. A solved board names its picture and
  credits its author.
- **The solar system, body by body.** Dragging turns the view, a right-drag or
  Shift-drag moves it, and the wheel zooms toward the pointer. A click on a
  body or its name flies to it, follows it as time runs and opens its card: its
  distance from the Sun and from the Earth now, how long light from the Earth
  takes to reach it, the nearest body and the distances to the rest, and its
  facts from NASA's planetary fact sheets, generated from the published tables
  rather than typed. "Whole system" brings the camera back.
- **The assistant's runtime.** The "How the model runs" card shows which model
  is in memory and unloads it on request. Per profile, it sets the context
  size, the temperature, top-p, top-k and repeat penalty, each either yours or
  the model's own, and the minutes after which an idle model leaves memory (15
  unless you change it).
- **Summarizing a long conversation.** When a conversation outgrows what the
  model reads at once, its earlier messages are summarized before the answer,
  and the thread marks where; "Summarize earlier messages" does it on request.
  Every message is still kept and shown. The switch is per profile and on
  unless you turn it off. A restored conversation is summarized again when it
  next needs to be.

### Changed

- **Pack catalogue format 2.** 2.5 reads a new signed catalogue whose entries
  pin each pack's signed manifest instead of listing every file, so the list
  no longer grows with a pack's file count. Each pack is published in a release
  of its own. The format-1 catalogue stays as it was, for 2.1 and older.
- **Astronomy's header.** The clock sits in the page's header, and the four
  views and the active view's own switch share one toolbar.
- **The map's credit** names OpenStreetMap, Protomaps and ESA WorldCover.

### Fixed

- **The Nonograms tab opens.** Its zoom readout asked the number formatter for
  a pixel unit no formatter offers, so the tab showed "Screen failed to load"
  from 2.0.0 on. The size is now printed with "px" after it.
- **The map draws in the installed app.** MapLibre names its worker only when
  it is loaded over http, so at `file://` it started none that worked, and the
  outline and every region stayed blank; only development builds drew. The
  app now names the bundled worker.
- **Map regions and planet textures load.** The page read a region's file with
  `fetch` and a planet's image into WebGL, both from another origin than its
  own, and the two schemes refused any such read. They now allow it.
- **A downloaded Reference article opens.** The packaged page frames nx-zim:
  from its file origin, but the scheme and handler did not allow that
  cross-origin read and the renderer policy did not admit the frame. All three
  now do.
- **Cookbook opens recipe packs.** The recipes builder wrote a source's serving
  phrase as a string and wrote human licence names where the reader accepts an
  integer and an SPDX id. The builder now writes the schema the reader stores,
  and the reader normalises the already-published pack's two legacy spellings.
- **The Tuner opens.** Signals' Tuner tab failed the same way over a hertz
  unit; frequencies are now printed with "Hz" after them.
- **The map's search says "No place matches" only when nothing does.** It said
  so while each query was being read, and again after a pick wrote the place's
  name into the box. A pick now closes the list.
- **Voice input and output.** The voice worker's process loaded a module that
  defines its message loop without starting it, so every dictation and every
  spoken answer waited forever. The process now starts the loop.
- **The assistant reads the content packs.** Its knowledge index expected a
  table of contents no pack builder writes, so the seven published content
  packs (car help, make by hand, the English and Serbian references, survival,
  and the English and Serbian tales) were never indexed. They are now.
- **A model download shows its progress.** The models pane drew the answer that
  started a download and never read again, so it stayed at 0 MB and a finished
  model appeared only once the page was opened again. It now follows the
  download each second until it ends.
- **A turn that ends early says why.** A turn cut short by a full context or
  the step limit, or answered around a failed tool, drew its sentence and then
  lost it when the page read the conversation again, so the thread simply
  stopped. The sentence now stays.
- **The assistant's page opens at once.** It waited for the hardware probe
  before drawing anything, and its status row loaded the embedding model only
  to name it. The page now draws the chat while the probe runs, and the row
  reads the model's name from the disk.
- **English quotes in the English copy** of astronomy, the cookbook, the
  library, puzzles, timers and the translator, which used the Serbian „…“.

### Removed

- **The Bergamot translator** and its six `translate-*` packs, which NLLB
  replaces. 2.5 neither lists nor reads them; the format-1 catalogue keeps them
  for 2.1.

### Security

- **DOMPurify 3.4.17**, the sanitiser between a diagram's Mermaid source and
  the window, for three advisories against 3.4.16 published on 2026-10-22, one
  of them critical.

## [2.1.1] - 2026-10-21

Nexus moves to Electron 44.9.0 and the current releases of the libraries it
ships. Nothing else changes in how it works.

### Changed

- **Electron 44.9.0**, from 44.7.0. It brings Chromium 152.0.7977.167, Node.js
  24.22.0 and fixes backported from upstream Chromium and V8. Two of its fixes
  reach code Nexus runs: the Wikipedia catalogue, which is read through
  `session.fetch`, no longer fails for good after Chromium's network service
  restarts, and a utility process, where the assistant's model and its voice
  run, no longer loses a message it posts just before it exits.
- **Updated libraries:** React 19.3.1, the Tiptap editor 3.32.0, MapLibre GL
  6.15.0, music-metadata 12.2.2 and dxf-viewer 1.0.50. The third-party notices
  list the new versions.
- **Build tools:** electron-vite 6.0.0, Vitest 5.0.5, ESLint 10.13.0,
  typescript-eslint 8.71.2 and Turborepo 2.11.9.

## [2.1.0] - 2026-10-16

The assistant reaches every module. It reads and changes your tasks, notes,
calendar, money, studies, training, habits, timers, settings, dashboard,
drawings, circuits and games, asking before every change, and it can sit beside
any page and know which one that is. The pages share one way of drawing a
header, an empty list, a failed read, a question and an undo.

### Added

- **The assistant works in every module.** It has tools for:
  - tasks: lists, projects and their sections, tags, templates, dependencies,
    and moving or re-dating several tasks at once;
  - notes: folders, tags, categories, versions, templates, checklists turned
    into tasks, and flashcard decks;
  - calendar: events, repeating series, templates and the semester;
  - finance, study, fitness, habits, timers, focus, notifications and settings;
  - the dashboard and its boards;
  - canvas (it can draw a sketch, or turn a note into a diagram) and
    electronics (it can build, wire and simulate a circuit);
  - chess, cards, board games, puzzles, the arcade and the mini-apps;
  - people and documents, files and packs, the translator, the calculator, the
    workshop and the scanner.

  Every change asks first. Some things stay with you by design: grading a study
  card, the private vault, a note's attachments, and the network, passcode and
  privacy settings.
- **The assistant beside any page.** Ctrl+J or the title bar opens it as a
  resizable panel next to the page you are on, sharing its conversations with
  the full page. Docked, it opens each place a tool names as the result
  arrives, the page beside it reads again after a turn that changed it, and the
  assistant is told which page is open, so "this" and "here" mean something.
- **The Tools drawer from the chat.** The assistant finds a tool by name or
  purpose, opens it with its fields filled, and runs the eleven everyday tools
  and thirteen of the developer tools in place, through the same functions
  their pages use, so the figures agree.
- **The assistant shows what each tool did.** Every tool call in a turn is a
  line in plain words, such as "Add a task" or "Read the tasks", marked as
  running, done or not done. The mark comes from the tool's own result, not
  from the model's sentence about it, so an answer that claims a change the
  tool refused or failed is visible as such. The outcome is stored with the
  conversation and carried in its backup.
- **A Wikipedia citation opens the article.** A source the assistant cited from
  a downloaded Wikipedia opens that article in the Wiki module.
- **Reading goals and loans.** The library keeps a yearly goal per kind or
  overall, and records whom a book was lent to, when, an optional due date and
  its return. A culture plan carries its tickets, as a photo or a PDF.
- **Recipe collections.** A recipe can sit on several shelves of the cookbook,
  and a pack that names a collection fills its shelf.
- **Retention per subject and per deck.** A deck or a subject may set its own
  target retention; the profile's is the default.
- **Three dashboard cards:** Reminders, Quick actions and the week's Stats.
- **Browser bookmarks as notes.** A bookmarks file exported from Chrome,
  Firefox or Edge becomes one note per folder under one tag, with a preview and
  an undo.
- **Emergency and signals.** A 72-hour kit checklist and a water and food
  ration calculator; NATO spelling, Grade 1 Braille and a periodic table.
- **Smaller additions:** edit a car service entry; discard a saved board game
  from the lobby; set a task's description and an event's notes and category in
  their forms.

### Changed

- **One way to draw each part of a page.** The pages share the kit's header
  (one main action, with the rest folding behind a ⋯ button in a narrow
  window), its empty states, its loading and failure states with a retry, its
  notices, its questions and its undo offers. A question about a deletion opens
  with focus on its cancelling answer.
- **Deletions ask first** for a canvas board, a circuit, a pantry item or
  location, a calculator history entry and a timer preset. New game asks before
  it throws away a saved puzzle.
- **The tools offered follow the page.** A turn offers the open page's tools
  first, a Serbian word finds its tool when it is inflected or written in
  Cyrillic, and with an embedding model installed the tools closest in meaning
  join them.
- **The chat model stays loaded between turns.** A model in the catalogue can
  carry its own context cap, thinking budget and sampling.
- **A turn ends cleanly.** When its steps or the model's window run out, a last
  step answers without tools. Writes run one at a time, in the order the model
  asked for them, and the answer's language, script and claims are checked, with
  one corrective request when they are wrong.
- **The assistant answers in the language and script you wrote in.** The app
  decides the reply's language, and for Serbian its script, from your message
  and tells the model as a fact. A Serbian Latin answer that drifts into
  Cyrillic, the script of the Serbian Wikipedia's articles, is transliterated.
- **Only the sources an answer used are listed.** Sources the answer cites by
  number are kept and renumbered in order. When it cites none, a source is kept
  only if the answer shares words with it. A safety pack's source is always
  kept, so its notice still shows.
- **General knowledge is allowed, numbers from memory are not.** When your
  library has nothing on a question, the assistant may answer a well-known fact
  and says that it is general knowledge. It never gives a number or a date from
  memory, and questions of health, medicine, law, money and safety are still
  answered only from a source. A small model used to refuse "what is the
  capital of France".
- **The app draws the safety notice.** Under an answer that draws on a safety
  pack, the page shows the notice verbatim. The model is no longer asked to
  quote it, which a small model often did not do.
- **The assistant says when web search is off**, instead of answering a request
  to search the internet as if it had searched.
- **Global shortcuts wait for an open dialog.** A shortcut such as Alt+2 or
  Ctrl+J does nothing while the launcher, the palette or a question is open.
- **A scan can be cancelled**, and leaving the scanner stops a scan in progress.
- **The user manual covers every module**, and the specification, the product
  documents and the architecture records were brought up to date.

### Fixed

- **A tool call written loosely still runs.** Before a call is checked, a day
  written as "sutra", "tomorrow", "za 3 dana" or "16.10.2026.", a number
  written as text or with a decimal comma, a unit spelled out, a listed value in
  the wrong case and an empty optional field are read as what they mean. The
  model may now leave an optional field out, and a day field is decoded as a
  date. A call that is still wrong is described to the model without repeating
  it, and after two failures the model is told to stop and say why.
- **A tool call you declined is not asked again in the same turn.**
- **Completing a repeating task completes that occurrence.**
- **A paused or cancelled countdown leaves no alarm behind.** The alarm fires
  only for the end it was set for.
- **The undo offers on Canvas and Electronics can be dismissed.**

## [2.0.3] - 2026-10-15

The assistant works in the installed app: it loads a model, answers within the
model's window, reads the Wikipedia you downloaded, and can answer with a model
you found yourself. Accounts made with 1.x are back, and the first launch moves
what 2.x stored into the folder 1.x used.

### Added

- **A model you found or imported can answer.** A model downloaded through the
  Hugging Face search, or imported from a `.gguf` file, served none of the three
  tiers, so the assistant could never use it. Its row under Models now has "Use
  for answers". The choice belongs to the account, choosing a tier again goes
  back to the tier's pick, and a backup does not carry it, because the model file
  stays on this computer.

### Changed

- **The privacy policy describes the app that ships.** Since 2.0.0 it still
  said the update check was the only connection Nexus could make. It now covers
  the Downloads mode and the hosts it reaches, what a model search sends, the
  assistant's web search (a separate consent, confirmed request by request) and
  where packs, libraries and models are stored. The README, the website and
  `llms.txt` name macOS, the three network modes and the modules 2.0 added.

- **TriPeaks and Golf let you turn the stock at any time.** They allowed it
  only when no card on the table could be played, as the Wikipedia articles they
  follow describe. Holding a card back to build a longer run is the main
  decision in both games, so the stock is now open while it has cards. The Golf
  solver answers "unknown" more often as a result: the same search bound now
  covers many more lines.

- **The assistant's instructions are shorter.** The local models it runs have a
  small window, and its standing instructions took a fifth of the room each
  request has. They are now short rules, a quarter shorter, and no rule was
  dropped.

- **Gemma 4 E2B is the fast model.** The three recommended models were ranked by
  file size, and Gemma's smaller models carry large lookup tables that make the
  file big without making each word more work. The ranking now uses the
  parameter count each model's card states, so on a laptop with an 8 GB graphics
  card the picks are Gemma 4 E2B, Qwen3.5 4B and Gemma 4 E4B. Qwen3.5 2B and
  Qwen3-VL 4B are no longer recommended; a copy you installed keeps working.

### Fixed

- **The installed app loads a local model.** Since 2.0.0 the assistant worked
  only in a development checkout. The installer unpacked `node-llama-cpp`
  without the packages it imports, so the worker failed at its first import;
  past that, the library's pre-load test of each llama.cpp build cannot run
  inside an Electron utility process, so every build was refused. The whole
  closure is unpacked now and `pnpm check:unpack` keeps it complete, the test is
  skipped there, and a GPU build that does not load falls back to the CPU one.

- **Accounts from 1.x are back, and nothing made in 2.x is lost.** From 2.0.0
  Nexus kept its data in `%APPDATA%\@nexus\desktop` instead of `%APPDATA%\Nexus`
  (and in `@nexus/desktop` on Linux and macOS), because one module asked
  Electron for the folder before the app had its name, and Electron keeps the
  first answer. So an upgrade from 1.x opened with none of its accounts. The
  folder is `Nexus` again, and the first launch moves into it what 2.x made: its
  accounts with their names, the packs, libraries and models it downloaded, and
  its settings. Nothing is deleted, and an account that exists in both folders is
  never written over. On Windows, a computer with accounts from both versions can
  keep only one of the two keys that guard their passcodes. Nexus keeps the 2.x
  one, so the accounts in use unlock as before, and each 1.x account asks once
  for its Recovery Kit.

- **The uninstaller asks in English, and removes the 2.x data folder too.** Its
  question about deleting local data was only in Serbian. If you choose to
  delete, it now also removes `%APPDATA%\@nexus\desktop`, where 2.0.0 to 2.0.2
  kept their data.

- **Web search names the version that is running.** Its requests said
  `Nexus/1.5.0`, and the model search's said `Nexus/2.0`. Both now send the
  running version with the project's address and a contact, as Wikimedia's
  User-Agent policy asks.

- **The assistant answers.** Every turn on the installed app ended in an error:
  the descriptions and schemas of all 37 tools, written into the request twice,
  did not fit the model's 8192-token window beside the conversation, and the
  context budget never counted them. Each message now offers the model only the
  tools it is about, at most eight and within a set share of the window. The
  system prompt names them instead of repeating their descriptions, and the
  budget counts what they cost. When the model does fail, its reason goes to the
  app's log. Two built-in workflows named tools that do not exist; they name
  real ones now.

- **The assistant's answers end with the answer.** A model that reasons before
  it answers, as Qwen3.5 does, spent the whole reply on its reasoning and
  stopped mid-sentence. Reasoning may now take half of the reply, it shows only
  while the model is writing, and the conversation keeps the answer. The
  assistant is also told today's date, so a task for "tomorrow" gets a real day.

- **The assistant reads the Wikipedia you downloaded.** Its knowledge base was
  built to read the Wiki module's libraries, but nothing connected the two, so
  a downloaded library never reached an answer. For each question it now looks
  up the titles the question names in every library on the computer (for a
  Serbian one also in Cyrillic and without the case ending, so "o Beogradu"
  finds Београд), and cites the opening section of the few articles that
  match.

- **The assistant cites only the articles a question is about.** A Wikipedia
  title list matches the start of a word, so "Šta imam od zadataka za danas?"
  cited a film and a newspaper, and a Serbian question about the capital of
  France lost Француска to titles that only began like it. The assistant now
  reads more titles than it cites and keeps those the question names and that
  carry at least two of its words, best first. A Serbian library's titles and
  passages reach the model in Latin, the script the app writes Serbian in, and a
  tool call is no longer refused for an optional field the model left empty.

## [2.0.2] - 2026-10-14

The downloads that 2.0.0 introduced never finished, and the card table that
2.0.1 added could not be played. Both work now, and the pages that read as
rows keep to one width, centred in the window.

### Fixed

- **Downloads work.** No content pack, Wikipedia library or model ever finished
  downloading. Every file Nexus fetches answers its first request with a
  redirect, and Electron's `fetch` refuses to hand a redirect back to the caller
  that checks each hop against the allowlist. Downloads now go through
  `net.request`, which does.
- **The pack catalogue lists every pack again.** One pack's attribution had line
  breaks, which the manifest check refuses, and the catalogue is read
  all-or-nothing. The dictionary pack is republished as `2026.10.1` with a
  one-line attribution, and the catalogue is re-signed.
- **Model downloads from Hugging Face are allowed.** `huggingface.co` and its
  download CDN, `us.aws.cdn.hf.co`, are on the downloads allowlist.
- **The first Wikipedia or model download on a profile starts.** The space
  check measured a folder that did not exist yet and read the error as a full
  disk.
- **Current Kiwix files open.** Format 6.3 files keep their title index in an
  entry rather than in the header. The reader refused them at open; it now
  reads that entry, so title search works too.
- **The card table has its width.** Every panel of the Cards page shared its class
  name with the playing card and so was a playing card's 3.4rem wide, which
  squeezed the shelf, the table and the record into one narrow strip.
- **A card goes where it is put.** A click on a destination played the first legal
  move out of the chosen pile, wherever that went; it now plays the move into the
  pile that was clicked.
- **Klondike, FreeCell and Spider build on their columns.** A column holding cards
  was never a destination, Klondike's columns could not be picked up at all, and
  FreeCell's columns had no card a click could take. Each now picks up and builds
  as its rules say, and a column a chosen card may go to is lit.
- **TriPeaks is dealt the right way up.** The table of which cards cover which was
  read backwards, so the peaks lay open and the row of ten was buried; the row of
  ten is now face up at the foot and a card turns over once both cards over it are
  gone, drawn as three peaks above the row.
- **The stock turns with one click** wherever turning it is all it does, rather
  than being picked up with nowhere to put it.
- **Every card on the table can be read.** A covered card shows its rank and suit
  side by side in the band left visible, Golf draws its columns whole, the trick
  in Hearts and Spades and the Tablić table lie in a row, the three computer seats
  are named west, north and east, and Tablić's stock is drawn while it holds
  cards. The Spades bids and the Tablić captures are the app's own buttons.
- **Pages that read as rows keep to one width, centred.** Habits, Focus, Files,
  Study, Fitness, Recorder and Library held their 1180px measure against the left
  edge and left the rest of a wide window as an empty band; they now sit in the
  middle. Reference, Car, Pantry, Timers, Calculator, Signals, The Lab, Reader,
  Translator, Emergency card and Assistant take the same measure instead of
  stretching a row's name and its buttons a thousand pixels apart. Calendar, the
  boards, maps, games and viewers keep the whole width.
- **The Assistant's models are readable before a model is installed.** With no
  conversation list beside it, the models panel was squeezed into that list's
  260px column and broke its text a word per line.
- **Dialogs are set in the app's typeface.** Every dialog drawn over the page,
  All modules among them, fell back to Times New Roman.
- **An empty list's line reads as two sentences**, where its title ran straight
  into its description, and Library's „Create a collection" keeps a button's
  width rather than stretching across a third of the page.

## [2.0.1] - 2026-10-12

The nine card engines that shipped in 2.0.0 reached no screen: they could not be
dealt, played or saved from anywhere in the app. This release is the card table.

### Added

- **The Cards module, one shelf for all nine games.** Six solitaires dealt by the
  player — Klondike, FreeCell, Spider, Pyramid, TriPeaks and Golf — and three
  against the computer — Hearts, Spades and Tablić — each with the variants it
  actually has (one or three at a time, one, two or four suits, one pass), a seed
  you can type, a hint, `Back` to undo, and `Check the deal` for the solitaires
  the solver can settle. The computer's three games think in a dedicated worker,
  so the table never blocks on a search. Serbian and English throughout, and the
  games-in-progress card on the dashboard opens the module where a game was left.
- **A manual page for the module**, in both languages, and its mark in the icon
  set: two cards laid on each other, because the shelf holds nine games and the
  mark names the shelf rather than any one of them.

### Notes

- No schema moves. `CardGameStore` and migration 081 already held the record and
  the games in progress, so this release adds no migration.
- ADR-111 records the three decisions a later reader would otherwise re-derive:
  where the computer thinks, what one press of `Back` means at a table, and how a
  board draws a legal move without re-deriving a rule.

## [2.0.0] - 2026-10-11

Nexus is offline first, and this release is the one that makes that mean
something: the app now ships with a way to hold public knowledge on the machine,
and with twenty-five modules to read, use and work through it — all of them
working without a network, because the app has no other mode.

### Added

- **Content packs, and the catalogue that lists them.** A pack is a folder of
  public content — a dataset, a map, a set of articles, a model, a tool built
  from someone else's open source release — signed with Nexus's own key. The
  app accepts one only when the signature and every file's SHA-256 check out,
  whether it arrives from a folder on a USB stick or from the pack catalogue
  under **Settings → Content packs**. Every pack carries its own licence,
  source and attribution, which are shown in the app before anything is
  downloaded. Downloads need the third network mode, **Downloads**, which is a
  superset of update checks: it reaches a compiled-in list of hosts, one
  request at a time, and every file is pinned by a signed manifest. Offline
  mode is unchanged and still makes no network call at all.
- **Twenty-five modules, each one a folder.** The module kit turns a module
  into a self-contained folder the shell discovers, which is what made it
  possible to add, in one release: the Reader (article packs with search,
  bookmarks and printing), Maps, the offline Wikipedia (its own ZIM reader),
  the Translator, the Assistant, the astronomy corner, Library, Culture,
  Cookbook, Pantry, Car, Recorder, Emergency card, Calculator, Signals,
  mini-apps, Timers, and the games — arcade, cards, boards, puzzles and chess.
- **A local assistant, with no cloud in it.** A model you choose (or import as
  a `.gguf`), running in the app, with a knowledge base built from your own data
  and packs, tools over your tasks and notes, a voice mode, and web search that
  is off until you turn it on.
- **macOS, as a third platform.** Nexus now builds a `.dmg` beside the Windows
  installer and the Linux AppImage. The macOS build is unsigned and Apple
  silicon only; the release notes say what that means for the first launch and
  `electron-builder.yml` records why.

### Changed

- **Settings is organised by category**, with a search over the whole page, and
  a card for each module that has a preference.
- **The navigation rail groups modules** (Plan, Knowledge, Life, Culture, Make,
  Play), and a module can be hidden without being removed: one setting for the
  whole app, not per profile.
- **Everything public says offline**: the README, the site, the privacy policy
  and the security policy describe the app that exists, with sync and the web
  app on hold permanently.

### Fixed

- **Every screen is photographed in both languages, at the size of a real
  window.** The screenshot harness now lands on every module the registry
  declares, in Serbian and in English, and at the display's own work area rather
  than a fixed 1600 px — which is how the two defects it could not see were
  found: empty states whose text was capped at a quarter of the pane, and
  sub-views of the newer modules that no scene had ever opened.

## [1.5.0] - 2026-10-08

### Added

- **Nexus now asks once, on first start, how it may use the network — and
  remembers the answer.** **Offline only** is the default and makes no network
  call at all, exactly as every release so far. **Offline + update checks** lets
  Nexus contact GitHub for one purpose: checking for and downloading a new
  version of itself. Your notes and data never leave the computer in either
  mode; in update-check mode GitHub sees your IP address, as any website does.
  The question is asked of a new install and of a device upgrading from an older
  version alike.
- **An update check you can turn on.** In **Offline + update checks** mode Nexus
  looks for a new version at most once a day and whenever you press **Check
  now** on the **About** card, shows the version and its release notes, and
  downloads nothing until you press **Download and install**. Every download is
  verified against a key built into the app; anything that does not verify is
  deleted and never run. On Linux the release page is offered instead of a
  self-install. The mode lives in **Settings → Privacy → Network and updates**,
  and a change takes effect after a restart.

### Removed

- **electron-updater is no longer bundled**, so sixteen fewer third-party
  packages ship.

### Security

- A crafted CSV, Anki deck or subtitle file can no longer freeze the import
  while it is being read: the patterns that measured, trimmed and stripped that
  text re-scanned the tail of the file once for every place a match could start,
  so a small file built to repeat one prefix could spend minutes of CPU; the
  markup of a single Anki field at the reader's 256 KiB cap cost nine seconds.
  Each step now scans its input in one pass, and a file with 50 000 repetitions
  answers in well under the time a keystroke takes. The `<script>` and `<style>`
  strip removes the leftmost complete element and repeats until none is left,
  all in one walk of the field, so no arrangement of tags sends it down a slow
  path.
- A `<script>` or `<style>` element whose tags are split around another element,
  so that removing the inner one completes the outer, is now removed with its
  contents instead of surviving into the text of an Anki import, and a subtitle
  line's length no longer counts a tag left behind by nesting one inside
  another. Imported text is shown as text and never run, so both changes are
  about what is counted and displayed.
- The private-attachment, CSV, Markdown and profile-picture picks open each
  chosen file once and read it through that handle, so a file replaced between
  the size check and the read is neither read nor measured against the wrong
  file's size.
- The interface copy tables refuse `__proto__`, `constructor` and `prototype`
  when a language is folded onto them, so a table carrying one of those names
  can no longer write through to `Object.prototype`.
- The screenshot harness writes its lock file owner-only and escapes every
  value it splices into a script it evaluates in the renderer; a report cell
  escapes backslashes as well as pipes.

### Changed

- **Settings is organised into categories.** The page was one column of
  twenty-seven cards with a wrapping chip index above it; it now has eight
  categories — profile and security, appearance, keyboard, modules,
  notifications, data, privacy, about — with the categories beside the cards on
  a wide window and a drill-down list on a narrow one. The card that held
  eleven separate things keeps backup, auto-backup and restore and is now
  "Backup and restore", while the seven importers and the calendar export are
  each their own page under "Import and export". Searching still reaches every
  setting, and now shows results from every category at once, grouped under its
  heading.

## [1.4.0] - 2026-10-05

The first public release. No earlier version was tagged or published; this one
carries the Apache-2.0 licence, the release pipeline and the corrections below.

### Added

- The project is licensed under **Apache-2.0** (`LICENSE`, `NOTICE`), and
  ADR-087 records the decision that supersedes ADR-080's closed-source premise.
- Community and policy documents: `SECURITY.md`, `CONTRIBUTING.md`,
  `CODE_OF_CONDUCT.md`, `PRIVACY.md`, `TERMS.md`, `SUPPORT.md`, `ROADMAP.md`.
- Issue templates and a release workflow that produces checksums, an SBOM,
  build provenance and the third-party notices for a tagged release.
- A project website, published with the repository by a Pages workflow.
- Every page in the renderer is its own chunk, so the canvas engine and the
  other large surfaces left the startup path. The tools drawer fetches a
  toolkit when one of its tools is opened, and it no longer ships with the
  rest of the shell.
- **The interface ships in English as well as Serbian**, and the language is a
  first-class preference: on first run the app follows the system language
  (Serbian for `sr*`, English otherwise), remembers the choice, and switches at
  runtime from Settings → Appearance — including the main process's native
  dialogs, OS notifications and the demo profile's seeded content. Dates,
  numbers, money and alphabetical order follow the same choice, and the food
  and electronics catalogues, the generated Arduino sketch and ROS package
  carry English text too.

### Fixed

- **The sync housekeeping job is scheduled by a migration** rather than by hand
  in the SQL editor, idempotently and with the `pg_cron` extension created if
  needed.
- The Supabase README no longer claims the migration forces RLS on
  `storage.objects` and `realtime.messages` — it cannot, and the migration's
  header says so.
- Row ids minted in the same millisecond sort in the order they were minted.
- Leaving a canvas board no longer writes an empty board, and the canvas
  autosave keeps one write per board on the wire.
- Every exit that closes an editor waits for the last edit to reach disk, so
  closing a note or a canvas no longer loses it.
- The harness sandbox is applied before `ready`, so renderer storage lands in
  the sandbox rather than in the developer's own profile.

### Security

- **The packaged executable is hardened with Electron fuses**: `RunAsNode`,
  `NODE_OPTIONS` and the CLI inspect arguments are off, cookie encryption is on,
  embedded asar integrity validation is on, and the app loads only from the
  asar. `GrantFileProtocolExtraPrivileges` stays on because the renderer still
  loads from `file://`.

## 1.3.0 - 2026-09-23

The first entry summarises everything up to this version, because the project
grew from its own first commit in one line rather than through a series of
announced releases. Nothing before this has ever been published: there are no
tags and no downloads.

### Added

- **The desktop application**, an offline-first life-management workspace:
  tasks, calendar, notes, documents, study, habits, focus timer, fitness and
  nutrition, finance, canvas, the professional toolkits, and Electronics — an
  Arduino and Raspberry Pi workbench that derives a wiring sketch, a ROS 2
  package and a URDF from a circuit, and can run a plan on the user's own
  toolchain.
- **Encrypted local storage** — one SQLite database under a passcode-derived
  key, with a Recovery Kit, multiple local accounts, and no network dependency.
- **The optional sync substrate** — an end-to-end encrypted design in which the
  server holds ciphertext only, with the local data key, a master sync key and
  per-profile content keys kept apart. The engine, the transport and the server
  schema are built and tested; no hosted backend has ever been deployed, and
  cloud access is off by default.
- **Generated third-party notices**, read from the shipped dependency tree and
  shown in the application, rather than written by hand.
- **Linux builds** — AppImage, tarball and a Gentoo ebuild.

[1.5.0]: https://github.com/lukastojiljkovic/Nexus/releases/tag/v1.5.0
[1.4.0]: https://github.com/lukastojiljkovic/Nexus/releases/tag/v1.4.0
