import { describe, expect, it } from "vitest";
import { allowsOwnPage, type PageRequest } from "./pagePermissions.js";

/** What Electron 44 passes for the page's own `navigator.clipboard.writeText` right after a press, recorded from a run. */
const request = (overrides: Partial<PageRequest> = {}): PageRequest => ({
  permission: "clipboard-sanitized-write",
  fromMainWindow: true,
  isMainFrame: true,
  requestingUrl: "file:///C:/Program%20Files/Nexus/resources/app.asar/out/renderer/index.html",
  ...overrides,
});
const DEV = "http://localhost:5173";

describe("who may write to the clipboard", () => {
  it("lets the app's own page in the main window write", () => {
    expect(allowsOwnPage(request(), null)).toBe(true);
    expect(allowsOwnPage(request({ requestingUrl: `${DEV}/index.html#beleske` }), DEV)).toBe(true);
  });

  it("lets nobody read it, and grants nothing else", () => {
    // `clipboard-read` is also what a write without a press before it asks for.
    for (const permission of ["clipboard-read", "deprecated-sync-clipboard-read", "media", "fullscreen", "notifications", ""]) {
      expect(allowsOwnPage(request({ permission }), null), permission).toBe(false);
    }
  });

  it("refuses another window, such as an open PDF", () => {
    expect(allowsOwnPage(request({ fromMainWindow: false }), null)).toBe(false);
  });

  it("refuses a frame inside the page, such as an article of the offline encyclopedia", () => {
    expect(allowsOwnPage(request({ isMainFrame: false }), null)).toBe(false);
  });

  it("refuses a page that is not the app's", () => {
    for (const requestingUrl of ["https://example.com/", "nx-zim://library/A/Article", "data:text/html,x", "not a url", ""]) {
      expect(allowsOwnPage(request({ requestingUrl }), null), requestingUrl).toBe(false);
    }
    expect(allowsOwnPage(request({ requestingUrl: `${DEV}/index.html` }), null)).toBe(false);
    expect(allowsOwnPage(request(), DEV)).toBe(false);
  });
});
