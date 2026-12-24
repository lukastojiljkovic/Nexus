import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { allowsOwnPage, type PageRequest } from "./pagePermissions.js";

const WRITING = "clipboard-sanitized-write";
const FULL_SCREEN = "fullscreen";

/** What Electron 44 passes for the page's own `navigator.clipboard.writeText` or `requestFullscreen` right after a press, recorded from a run. */
const request = (overrides: Partial<PageRequest> = {}): PageRequest => ({
  permission: WRITING,
  fromMainWindow: true,
  isMainFrame: true,
  requestingUrl: "file:///C:/Program%20Files/Nexus/resources/app.asar/out/renderer/index.html",
  ...overrides,
});
const DEV = "http://localhost:5173";

describe("what the app's own page is granted", () => {
  it("lets it write to the clipboard, and fill the screen with a video", () => {
    for (const permission of [WRITING, FULL_SCREEN]) {
      expect(allowsOwnPage(request({ permission }), null), permission).toBe(true);
      expect(allowsOwnPage(request({ permission, requestingUrl: `${DEV}/index.html#beleske` }), DEV), permission).toBe(true);
    }
  });

  it("grants nothing else that Electron can ask about, reading the clipboard least of all", () => {
    // The names come from the Electron in use, so one that a later version adds is asked here too.
    const types = readFileSync(createRequire(import.meta.url).resolve("electron/electron.d.ts"), "utf8");
    const [, names = ""] = /setPermissionRequestHandler\(handler: \(\(webContents: WebContents, permission: ([^,]+),/.exec(types) ?? [];
    const permissions = [...names.matchAll(/'([^']+)'/g)].map((m) => String(m[1]));
    // `clipboard-read` is also what a write without a press before it asks for.
    expect(permissions).toEqual(expect.arrayContaining(["clipboard-read", "display-capture", "geolocation", "media", "usb"]));
    expect([...permissions, ""].filter((permission) => allowsOwnPage(request({ permission }), null))).toEqual([WRITING, FULL_SCREEN]);
  });
});

describe.each([WRITING, FULL_SCREEN])("%s asked for by somebody else", (permission) => {
  it("is refused to another window, such as an open PDF", () => {
    expect(allowsOwnPage(request({ permission, fromMainWindow: false }), null)).toBe(false);
  });

  it("is refused to a frame inside the page, such as an article of the offline encyclopedia", () => {
    expect(allowsOwnPage(request({ permission, isMainFrame: false }), null)).toBe(false);
  });

  it("is refused to a page that is not the app's", () => {
    for (const requestingUrl of ["https://example.com/", "nx-zim://library/A/Article", "data:text/html,x", "not a url", ""]) {
      expect(allowsOwnPage(request({ permission, requestingUrl }), null), requestingUrl).toBe(false);
    }
    expect(allowsOwnPage(request({ permission, requestingUrl: `${DEV}/index.html` }), null)).toBe(false);
    expect(allowsOwnPage(request({ permission }), DEV)).toBe(false);
  });
});
