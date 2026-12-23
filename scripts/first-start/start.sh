#!/bin/sh
# The start program of an app whose macOS download holds no Electron. At the first start, and again whenever this package's
# pins change, it fetches Electron's official zip and its codec-free FFmpeg zip from Electron's release page, checks each
# against the SHA-256 pinned in this package, and assembles the app in the user's Library, with the tools macOS has: it puts
# this package's app.asar in, swaps in the codec-free FFmpeg, sets the fuses and the app.asar integrity value, and signs the
# result ad hoc, because every one of these changes breaks the signature that Apple silicon asks for.
#
# Offline: both zips beside this app or in the user's Downloads folder; they are checked against the same pins.
#   --assemble-only     assembles and ends, for a check
#   --quiet             asks and shows nothing, for a check
set -eu
umask 022
PATH=/usr/bin:/bin:/usr/sbin:/sbin
LC_ALL=C
export PATH LC_ALL

contents=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd -P)
package="$contents/Resources"
pins="$package/electron-pins.json"
only= quiet=
for word in "$@"; do
  case $word in --assemble-only) only=1 ;; --quiet) quiet=1 ;; esac
done

pin() { plutil -extract "$1" raw -o - "$pins"; }
name=$(pin product.name 2>/dev/null) || name=
unread=
if [ -z "$name" ]; then unread=1 name=$(basename -- "$(dirname -- "$contents")" .app); fi
runtime="$HOME/Library/Application Support/$name/runtime"
app="$runtime/$name.app"
work="$runtime/new"
downloads="$HOME/Library/Caches/$name/electron"
shown=

exec 3>&2 # assemble sends the errors of its steps into a file, and these words go on to where they went
say() { printf '%s: %s\n' "$name" "$*" >&3; }
# box <text> <button> [the default button]: a small window. It prints what the person did: "cancelled", or "button returned:<button>, ...".
# The texts are arguments, never script. It takes the place of the shell that calls it, so call it in one of its own: $(box ...), or in the
# background, where that shell's number is the window's.
box() {
  exec osascript - "$1" "$name" "$2" "${3:-}" <<'SCRIPT'
on run argv
  set theText to item 1 of argv
  set theTitle to item 2 of argv
  set theFirst to item 3 of argv
  set theSecond to item 4 of argv
  try
    if theSecond is not "" then
      display dialog theText with title theTitle buttons {theFirst, theSecond} default button 2 cancel button 1 giving up after 3600
    else if theFirst is "Cancel" then
      -- No default button: Return, pressed once more than needed, must not stop the work.
      display dialog theText with title theTitle buttons {theFirst} cancel button 1 giving up after 3600
    else
      display dialog theText with title theTitle buttons {theFirst} default button 1 giving up after 3600
    end if
  on error number -128
    return "cancelled"
  end try
end run
SCRIPT
}
hide() { if [ -n "$shown" ]; then kill "$shown" 2>/dev/null || :; wait "$shown" 2>/dev/null || :; shown=; fi; }
# show <text>: the same window beside the work; its only button ends the work (see stopped).
show() { go_on; say "$1"; hide; if [ -z "$quiet" ]; then box "$1" Cancel >"$work/answer" & shown=$!; fi; }
# Only the person's own word stops the work. A window that ends for another reason leaves the work to go on without it.
stopped() {
  if [ -n "$shown" ] && ! kill -0 "$shown" 2>/dev/null; then
    ended=0; wait "$shown" || ended=$?; shown=
    [ "$(cat "$work/answer")" != cancelled ] || return 0
    say "the window ended by itself (exit $ended)"
  fi
  return 1
}
go_on() { if stopped; then exit 130; fi; }
# Whatever ends the work early leaves no half of an app behind.
clean() { hide; rm -rf "$work"; }
fail() { trap - EXIT; clean; say "$1"; if [ -z "$quiet" ]; then (box "$1" OK) >/dev/null 2>&1 || :; fi; exit "${2:-1}"; }
# The last word on every end. A step that fails without a message of its own gets one here: only the person's own Cancel ends in silence.
ended() {
  code=$?
  case $code in 0 | 130) clean; return ;; esac
  why=$(tail -1 "$work/said" 2>/dev/null) || why=
  fail "$name could not be put together, so it was not started. Open it again to try once more.${why:+ The step that failed says: $why}" 9
}
trap 'ended' EXIT
trap 'exit 130' INT TERM HUP

damaged="This copy of $name is damaged: its list of downloads is not readable. Download $name again."
if [ -n "$unread" ]; then fail "$damaged" 2; fi

sha() { shasum -a 256 "$1" | cut -c1-64; }

# get <electron|ffmpeg>: that zip in $downloads, its bytes the pinned ones.
get() {
  file=$(pin "zips.$1.file") url=$(pin "zips.$1.url") want=$(pin "zips.$1.sha256")
  case $file in */* | .* | '') fail "$damaged" 2 ;; esac
  other=
  for beside in "$(dirname -- "$(dirname -- "$contents")")" "$HOME/Downloads"; do
    if [ ! -f "$beside/$file" ]; then continue; fi
    if [ "$(sha "$beside/$file")" = "$want" ]; then cp "$beside/$file" "$downloads/$file"; else other=" The $file in $beside is not the one that this version needs."; fi
  done
  if [ ! -f "$downloads/$file" ] || [ "$(sha "$downloads/$file")" != "$want" ]; then
    rm -f "$downloads/$file"
    show "Fetching $file from Electron's release page on GitHub. $name opens when it is done."
    curl --fail --location --proto '=https' --tlsv1.2 --silent --show-error --output "$downloads/$file.part" "$url" & fetch=$!
    while kill -0 "$fetch" 2>/dev/null; do
      if stopped; then kill "$fetch" 2>/dev/null || :; rm -f "$downloads/$file.part"; exit 130; fi
      sleep 1
    done
    got=0; wait "$fetch" || got=$?
    [ "$got" -ne 23 ] || fail "$file could not be saved. Make room on the disk and open $name again." 4 # curl could not write
    [ "$got" -eq 0 ] || fail "$file could not be fetched.$other Check the connection and open $name again, or put the file in Downloads: $url" 7
    [ "$(sha "$downloads/$file.part")" = "$want" ] || { rm -f "$downloads/$file.part"; fail "The $file that arrived is not the one this version of $name was made for, so it was not used." 3; }
    mv "$downloads/$file.part" "$downloads/$file"
  fi
}

# fuses <file> <wire>: writes one character per fuse over the wire that follows Electron's sentinel, "-" keeps Electron's own.
# A removed fuse (r) stays; an unknown wire version stops the assembly.
fuses() {
  at=$(grep -abo "$(pin fuses.sentinel)" "$1") || return 1
  [ "$(printf '%s\n' "$at" | wc -l | tr -d ' ')" = 1 ] || return 1
  at=$((${at%%:*} + 32))
  [ "$(byte "$1" "$at")" = 1 ] || return 1
  length=$(byte "$1" $((at + 1))) at=$((at + 2)) index=0 wire=$2
  while [ "$index" -lt "$length" ] && [ -n "$wire" ]; do
    state=${wire%"${wire#?}"} wire=${wire#?}
    have=$(byte "$1" $((at + index)))
    case $state$have in
      -* | ?114) ;;
      ?48 | ?49) printf %s "$state" | dd of="$1" bs=1 seek=$((at + index)) conv=notrunc 2>/dev/null; [ "$(byte "$1" $((at + index)))" = "$(printf %d "'$state")" ] || return 1 ;;
      *) return 1 ;;
    esac
    index=$((index + 1))
  done
}
byte() { dd if="$1" bs=1 skip="$2" count=1 2>/dev/null | od -An -tu1 | tr -d ' \n'; }

assemble() {
  rm -rf "$work"
  mkdir -p "$work" "$downloads"
  if [ -z "$quiet" ]; then
    word=$(box "$name needs Electron, the free program that it runs in. It is fetched once, about 125 MB, from Electron's release page on GitHub, and checked before it is used." Cancel Continue) || word=
    case $word in
      "button returned:Continue"*) ;;
      '') fail "$name could not ask whether it may fetch Electron, so it did not." 8 ;;
      *) exit 130 ;;
    esac
  fi
  get electron; electron=$file
  get ffmpeg; ffmpeg=$file
  show "Putting $name together."
  exec 2>"$work/said"
  { ditto -x -k "$downloads/$electron" "$work/electron" && ditto -x -k "$downloads/$ffmpeg" "$work/ffmpeg"; } || fail "Electron could not be unpacked. Is the disk full?" 4
  go_on
  new="$work/electron/Electron.app"
  resources="$new/Contents/Resources"
  rm -f "$resources/default_app.asar" "$resources/electron.icns"
  # -c: on the same volume the two copies share their blocks. macOS runs an app that was just downloaded from a volume of its own, and
  # there macOS 15 refuses to clone instead of copying.
  cp -cR "$package/." "$resources/" 2>/dev/null || cp -R "$package/." "$resources/"
  cp "$work/ffmpeg/libffmpeg.dylib" "$new/Contents/Frameworks/Electron Framework.framework/Versions/A/Libraries/libffmpeg.dylib"
  fuses "$new/Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework" "$(pin fuses.wire)" || fail "Electron's switches could not be set, so $name was not started." 5
  mv "$new/Contents/MacOS/Electron" "$new/Contents/MacOS/$name"
  plist="$new/Contents/Info.plist"
  for key in CFBundleName CFBundleDisplayName CFBundleExecutable; do plutil -replace $key -string "$name" "$plist"; done
  for key in CFBundleShortVersionString CFBundleVersion; do plutil -replace $key -string "$(pin product.version)" "$plist"; done
  plutil -replace CFBundleIdentifier -string "$(pin product.id)" "$plist"
  plutil -replace CFBundleIconFile -string icon.icns "$plist"
  plutil -replace LSApplicationCategoryType -string "$(pin product.category)" "$plist"
  plutil -replace ElectronAsarIntegrity -json "{\"Resources/app.asar\":{\"algorithm\":\"SHA256\",\"hash\":\"$(pin integrity)\"}}" "$plist"
  { codesign --force --deep --sign - "$new" && codesign --verify --deep --strict "$new"; } 2>"$work/codesign.txt" || fail "macOS could not sign $name: $(tail -1 "$work/codesign.txt")" 6
  go_on
  rm -rf "$app"
  mv "$new" "$app"
  rm -f "$downloads/$electron" "$downloads/$ffmpeg"
  exec 2>&3
  clean
}

# The copy is used again while it holds this package's pins, which name its version and app.asar, and its seal is whole. --deep: without it
# codesign looks only shallowly at nested code, and all of Electron is nested code.
if ! cmp -s "$pins" "$app/Contents/Resources/electron-pins.json" || ! codesign --verify --deep --strict "$app" 2>/dev/null; then assemble; fi
if [ -n "$only" ]; then say "assembled in $app"; exit 0; fi
# Through the system, so that the app, and not this program, has the icon in the Dock, the permissions and the documents.
word=$(open -n "$app" --args "$@" 2>&1) || fail "macOS did not open $name. It says: $word" 8
