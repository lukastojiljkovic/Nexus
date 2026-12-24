import type { MenuItemConstructorOptions } from "electron";
import { describe, expect, it } from "vitest";
import { applicationMenu } from "./menu.js";

/** Every role in the template, with those inside it. */
function roles(items: readonly MenuItemConstructorOptions[]): string[] {
  return items.flatMap((item) => [
    ...(item.role === undefined ? [] : [item.role.toLowerCase()]),
    ...(Array.isArray(item.submenu) ? roles(item.submenu) : []),
  ]);
}

describe("applicationMenu", () => {
  it("is none on Windows and Linux, where nothing in the app needs one", () => {
    expect(applicationMenu("win32")).toBeNull();
    expect(applicationMenu("linux")).toBeNull();
  });

  it("carries on a Mac what only a menu gives there: quit, close, and the editing shortcuts", () => {
    const menu = applicationMenu("darwin") ?? [];
    expect(menu[0]?.role).toBe("appMenu"); // macOS takes the first entry for the program's own
    expect(roles(menu)).toEqual(expect.arrayContaining(["appmenu", "filemenu", "editmenu", "windowmenu", "togglefullscreen"]));
  });

  it("leaves every entry to the system, so none can do more than its role says", () => {
    const plain = (items: readonly MenuItemConstructorOptions[]): boolean =>
      items.every((item) => (Array.isArray(item.submenu) ? item.click === undefined && plain(item.submenu) : Object.keys(item).join() === "role" || item.type === "separator"));
    expect(plain(applicationMenu("darwin") ?? [{}])).toBe(true);
  });

  it("never reloads the page or opens the developer tools", () => {
    // `viewMenu` as a whole is Electron's own, with all three inside.
    const banned = ["reload", "forcereload", "toggledevtools", "viewmenu"];
    for (const platform of ["darwin", "win32", "linux"] as const) {
      expect(roles(applicationMenu(platform) ?? []).filter((role) => banned.includes(role))).toEqual([]);
    }
  });
});
