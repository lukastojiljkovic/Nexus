import { originOf, selfOriginsFor } from "../modules/recorder/main/mediaAccess.js";

/**
 * What the app's own page may do when it asks: the page in the main window, in its main frame, and nothing else.
 *
 * `clipboard-sanitized-write` is every "Copy" in the app: they go through `navigator.clipboard.writeText`, and Chromium asks
 * for this permission first. It asks for the WRITING one only right after a press; a write that no press led to is asked for
 * as `clipboard-read`, like reading itself, and that stays refused. So the page can put something on the clipboard when the
 * person presses a button, and can neither see what is there nor change it on its own.
 *
 * `fullscreen` is the full-screen button on a recorded video. Refused, Chromium never answers the press and does not even ask
 * for the next one, so the button is dead until the page is loaded again.
 *
 * Only the request handler asks here. Electron 44 needs no yes from the check handler for either (recorded on Windows, Linux
 * and macOS), so nothing is granted there.
 */
const GRANTED: ReadonlySet<string> = new Set(["clipboard-sanitized-write", "fullscreen"]);

export interface PageRequest {
  readonly permission: string;
  readonly fromMainWindow: boolean;
  readonly isMainFrame: boolean;
  readonly requestingUrl: string;
}

export function allowsOwnPage(request: PageRequest, devOrigin: string | null): boolean {
  return (
    GRANTED.has(request.permission) &&
    request.fromMainWindow &&
    request.isMainFrame &&
    selfOriginsFor(devOrigin).includes(originOf(request.requestingUrl))
  );
}
