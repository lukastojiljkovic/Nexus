import { extensionForMime } from "./sniff.js";

/**
 * File names made out of names that came with data: an attachment's, a page's
 * title, a result somebody named. Such a name is text that anyone may have
 * written, and Windows reads more out of it than a person does. It opens a file
 * by what follows the last dot, takes what follows a `:` for a stream of the file
 * before it, drops trailing dots and spaces, and gives `NUL.txt` to a device.
 *
 * So the names built here are the ones that mean on disk exactly what they say.
 */

/** Every C0 control character and DEL, built from character codes so the source file never has to carry a raw control byte. */
function controlCharRange(): string {
  let chars = "";
  for (let code = 0; code <= 0x1f; code += 1) chars += String.fromCharCode(code);
  return chars + String.fromCharCode(0x7f);
}

/** What NTFS does not take in a name, and every control character: the inside of a character class. */
export const FORBIDDEN_NAME_CHARS = `/\\\\:*?"<>|${controlCharRange()}`;

const FORBIDDEN_RUN = new RegExp(`[${FORBIDDEN_NAME_CHARS}]+`, "g");

/** The marks that change the reading order: after one of them `fdp.exe` is drawn as `exe.pdf`. */
const DIRECTION_MARKS = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/** Device names, which Windows reserves in any case and with any extension, and with spaces before the dot. */
const DEVICE_NAME = /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(?:COM|LPT)[1-9\u00b9\u00b2\u00b3]) *$/i;

const MAX_NAME_LENGTH = 200;

/** Longer than this, what follows the last dot is a part of the name. */
const MAX_EXTENSION_LENGTH = 20;

/**
 * A trailing run of dots and white space removed, in one pass. Windows silently
 * drops the dots and spaces, which would otherwise collapse two distinct names
 * into one, or uncover the extension before them.
 *
 * A scan rather than `/[. ]+$/`, which re-walked the run from every position in
 * it: a note title of a hundred thousand dots spent seconds here, and a title is
 * as hostile as the archive it came from.
 */
export function trimTrailingDotsAndSpaces(text: string): string {
  let end = text.length;
  while (end > 0 && /[.\s]/.test(text.charAt(end - 1))) end -= 1;
  return text.slice(0, end);
}

/**
 * A name with a device's stem gets a `_`, on the STEM and not at the end:
 * `CON.txt_` still has the stem `CON` and stays reserved, while `CON_.txt` is an
 * ordinary name.
 */
export function escapeDeviceName(name: string): string {
  const dot = name.indexOf(".");
  const stem = dot === -1 ? name : name.slice(0, dot);
  return DEVICE_NAME.test(stem) ? `${stem}_${name.slice(stem.length)}` : name;
}

/** The name without what Windows would refuse, drop or read as something else. */
function tidy(name: string): string {
  return trimTrailingDotsAndSpaces(name.replace(DIRECTION_MARKS, "").replace(FORBIDDEN_RUN, "_").trimStart());
}

/** What the name says its type is, dot included. A leading dot starts a name, so `.gitignore` says nothing. */
function claimedExtension(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 && name.length - dot <= MAX_EXTENSION_LENGTH ? name.slice(dot) : "";
}

/**
 * The whole name, never too long. The cut can uncover a dot, a space or a device
 * name, so what follows it looks again. A name of which only a `_` is left says
 * nothing, so it is as good as none.
 */
function assemble(stem: string, extension: string, fallback: string): string {
  const room = MAX_NAME_LENGTH - extension.length;
  const whole = escapeDeviceName(stem);
  const cut = whole.length > room ? trimTrailingDotsAndSpaces(whole.slice(0, room)) : whole;
  const empty = cut === "" || (cut === "_" && extension === "");
  return escapeDeviceName(`${empty ? fallback : cut}${extension}`);
}

/**
 * A display name as a file name, with the extension it came with: for a place
 * where a person sees the name and decides, such as a save dialog. `fallback`
 * is the name when nothing usable is left.
 */
export function cleanFileName(name: string, fallback: string): string {
  const clean = tidy(name);
  const extension = claimedExtension(clean);
  return assemble(clean.slice(0, clean.length - extension.length), extension, fallback);
}

/**
 * A display name as the name of a file whose type is known from its bytes: the
 * extension it came with is replaced by the one the type earns.
 *
 * A TYPE THAT IS NOT KNOWN EARNS NONE, and then no dot may stay. Taking off the
 * last extension is not enough: `Ugovor.exe.pdf` would become `Ugovor.exe`, a
 * program under the name of a document. It becomes `Ugovor_exe`, and Windows
 * asks a person what should open it.
 *
 * With a known type the dots inside stay, because `arhiva.tar.zip` is the name
 * people know the file by, and only the last extension counts.
 */
export function fileNameForType(name: string, mime: string, fallback: string): string {
  const clean = tidy(name);
  const stem = trimTrailingDotsAndSpaces(clean.slice(0, clean.length - claimedExtension(clean).length));
  const extension = extensionForMime(mime);
  return assemble(extension === "" ? stem.replaceAll(".", "_") : stem, extension, fallback);
}
