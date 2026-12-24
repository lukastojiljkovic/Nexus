import type { MenuItemConstructorOptions } from "electron";

/**
 * The application menu: none on Windows and Linux, and on a Mac one without the entries a finished app must not have.
 *
 * `Menu.setApplicationMenu(null)` removes the menu, with its shortcuts, on Windows and Linux only. On macOS a program
 * always has a menu bar, so Electron takes `null` as "leave it" and its default menu stays: Cmd+R reloads the page and
 * Cmd+Option+I opens the developer tools, on a window that holds decrypted data. A Mac also needs a menu for things the
 * other systems do without one: quitting, closing a window, and Cmd+C, Cmd+V and the rest in every text field.
 */
export function applicationMenu(platform: NodeJS.Platform): MenuItemConstructorOptions[] | null {
  if (platform !== "darwin") return null;
  return [
    { role: "appMenu" },
    { role: "fileMenu" },
    { role: "editMenu" },
    {
      // Not `role: "viewMenu"`: that one brings the reloads and the developer tools.
      label: "View",
      submenu: [
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    { role: "windowMenu" },
  ];
}
