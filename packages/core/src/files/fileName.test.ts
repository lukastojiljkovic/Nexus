import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { cleanFileName, fileNameForType } from "./fileName.js";
import { extensionForMime, sniffMime } from "./sniff.js";

const UNKNOWN = "application/octet-stream";

/** One file of each type the sniffer knows, by its first bytes, and the extension it earns. */
const TYPES: ReadonlyArray<readonly [string, readonly number[], string]> = [
  ["a PNG", [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], ".png"],
  ["a JPEG", [0xff, 0xd8, 0xff, 0xe0], ".jpg"],
  ["a GIF", [0x47, 0x49, 0x46, 0x38, 0x39, 0x61], ".gif"],
  ["a WebP", [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50], ".webp"],
  ["a PDF", [0x25, 0x50, 0x44, 0x46, 0x2d], ".pdf"],
  ["a ZIP", [0x50, 0x4b, 0x03, 0x04], ".zip"],
  ["a text", [0x7a, 0x64, 0x72, 0x61, 0x76, 0x6f], ".txt"],
  ["a program", [0x4d, 0x5a, 0x90, 0x00], ""],
];

/**
 * The extension Windows goes by, worked out here and not taken from the code
 * under test: a name ends where an NTFS stream's begins, its trailing dots and
 * spaces are dropped, and the rest from the last dot on is the type. A leading
 * dot counts, unlike in Node: `.exe` is a program.
 */
function windowsExtension(name: string): string {
  let end = name.includes(":") ? name.indexOf(":") : name.length;
  while (end > 0 && (name[end - 1] === "." || name[end - 1] === " ")) end -= 1;
  const dot = name.slice(0, end).lastIndexOf(".");
  return dot === -1 ? "" : name.slice(dot, end);
}

/** Whether Windows keeps the name exactly as it is written, as a plain file. */
function staysAsWritten(name: string): boolean {
  const control = Array.from(name).some((ch) => ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f);
  const device = /^(con|prn|aux|nul|conin\$|conout\$|(com|lpt)[1-9\u00b9\u00b2\u00b3]) *(\.|$)/i.test(name);
  return !control && !device && !/[\\/:*?"<>|]/.test(name) && name !== "" && !/[. ]$/.test(name);
}

/** Names made of the pieces that mean something to Windows, some of them longer than a name may be. */
const hostileName = fc
  .array(
    fc.oneof(
      fc.constantFrom(".", "..", " ", ":", "::$DATA", "/", "\\", "?", '"', "_", ".exe", ".pdf", ".lnk", "a", "Ugovor", "đ"),
      fc.constantFrom("con", "NUL", "Com1", "LPT\u00b2", "\u0000", "\u007f", "\t", "\u00a0", "\u202e", " ".repeat(190), "x".repeat(199)),
      fc.string({ maxLength: 6 }),
    ),
    { maxLength: 12 },
  )
  .map((pieces) => pieces.join(""));

describe("fileNameForType", () => {
  it.each([
    ["Ugovor.exe.pdf", "Ugovor_exe"],
    ["a.exe..txt", "a_exe"],
    [".exe", "_exe"],
    ["a.exe.", "a"],
    ["a.exe. . .", "a"],
    ["a.b.exe .pdf", "a_b_exe"],
    ["a.exe:x.pdf", "a_exe_x"],
    ["a.exe::$DATA.pdf", "a_exe_$DATA"],
    [`a.exe${" ".repeat(250)}.pdf`, "a_exe"],
    [`a.exe.${"b".repeat(300)}`, `a_exe_${"b".repeat(194)}`],
    ["CON", "CON_"],
    ["nul.pdf", "nul_"],
    ["CONIN$", "CONIN$_"],
    [`NUL${" ".repeat(250)}x`, "NUL_"],
    ["nepoznato.bin", "nepoznato"],
    ["...", "prilog"],
    ["", "prilog"],
  ])("leaves %j no extension when the type is not known", (name, expected) => {
    expect(fileNameForType(name, UNKNOWN, "prilog")).toBe(expected);
  });

  it.each([
    ["Ugovor.exe.pdf", "Ugovor.exe.pdf"],
    ["Ugovor.pdf.exe", "Ugovor.pdf.pdf"],
    ["a.exe..txt", "a.exe.pdf"],
    ["a.exe.", "a.pdf"],
    [".exe", ".exe.pdf"],
    ["a.exe:x.pdf", "a.exe_x.pdf"],
    ["CON.pdf", "CON_.pdf"],
    ["com1 .stari.pdf", "com1 _.stari.pdf"],
    [`NUL${" ".repeat(250)}x`, "NUL_.pdf"],
    ["Račun — jun 2026.pdf", "Račun — jun 2026.pdf"],
    [`${"a".repeat(300)}.exe`, `${"a".repeat(196)}.pdf`],
    ["", "prilog.pdf"],
  ])("gives %j the extension of a known type, and keeps the rest", (name, expected) => {
    expect(fileNameForType(name, "application/pdf", "prilog")).toBe(expected);
  });

  it("keeps the dots inside a name whose type is known", () => {
    expect(fileNameForType("arhiva.tar.gz", "application/zip", "prilog")).toBe("arhiva.tar.zip");
    expect(fileNameForType("v1.2.3-beleske.txt", "text/plain", "prilog")).toBe("v1.2.3-beleske.txt");
  });

  it.each(TYPES)("names %s by its bytes and by nothing else, as Windows reads it", (_what, bytes, extension) => {
    const mime = sniffMime(new Uint8Array(bytes));
    expect(extensionForMime(mime)).toBe(extension);
    fc.assert(
      fc.property(hostileName, (name) => {
        const written = fileNameForType(name, mime, "prilog");
        expect(windowsExtension(written)).toBe(extension);
        expect(staysAsWritten(written)).toBe(true);
        expect(written.length).toBeLessThanOrEqual(200);
      }),
      { numRuns: 500 },
    );
  });
});

describe("cleanFileName", () => {
  it.each([
    ["Ugovor.docx", "Ugovor.docx"],
    [".gitignore", ".gitignore"],
    ["a.exe:x.pdf", "a.exe_x.pdf"],
    ["a.exe. .", "a.exe"],
    ["aux.h", "aux_.h"],
    ['Plan "A"?.pdf', "Plan _A_.pdf"],
    [`${"a".repeat(300)}.docx`, `${"a".repeat(195)}.docx`],
    [`a.${"b".repeat(300)}`, `a.${"b".repeat(198)}`],
  ])("keeps the type %j says it has, and writes the name as Windows would", (name, expected) => {
    expect(cleanFileName(name, "prilog")).toBe(expected);
  });

  it("drops the marks that turn the reading order round, so a type is where it is shown", () => {
    // With the first of them this one is drawn as "Ugovorexe.pdf".
    for (const mark of "\u202e\u202a\u202b\u202c\u202d\u2066\u2067\u2068\u2069\u200e\u200f\u061c") {
      expect(cleanFileName(`Ugovor${mark}fdp.exe`, "prilog"), mark.charCodeAt(0).toString(16)).toBe("Ugovorfdp.exe");
    }
  });

  it("writes a name that Windows keeps, and that is clean already the second time", () => {
    fc.assert(
      fc.property(hostileName, (name) => {
        const written = cleanFileName(name, "prilog");
        expect(staysAsWritten(written)).toBe(true);
        expect(written.length).toBeLessThanOrEqual(200);
        expect(cleanFileName(written, "prilog")).toBe(written);
      }),
      { numRuns: 1000 },
    );
  });
});
