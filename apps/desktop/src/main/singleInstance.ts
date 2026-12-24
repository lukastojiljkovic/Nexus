import { existsSync, readlinkSync } from "node:fs";
import { join } from "node:path";

/** What a start does with the data folder. */
export type DataFolderClaim =
  /** This Nexus holds it. */
  | "mine"
  /** Nobody uses it, but it cannot be locked: a stick whose file system knows no links. */
  | "unlocked"
  /** A running Nexus was told of this start, and brings its window up. */
  | "taken"
  /** Something holds it and did not answer: a Nexus on another computer, or one that hangs. */
  | "unanswered";

export interface DataFolderLock {
  /** `app.requestSingleInstanceLock`. Its refusal does not say which of the last three it was. */
  request: () => boolean;
  inUse: () => boolean;
  now?: () => number;
  sleep?: (ms: number) => void;
}

/** How long Windows waits for a folder whose holder cannot be asked before it refuses the lock. */
const NO_ANSWER_MS = 5_000;
/** The longest a Nexus that is closing still holds the folder, saving what its editors owe. */
const CLOSING_MS = 3_000;
const LOOK_AGAIN_MS = 100;

function sleepNow(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Asks for the lock of the data folder, before there is any window to do something else with meanwhile. */
export function claimDataFolder({ request, inUse, now = () => performance.now(), sleep = sleepNow }: DataFolderLock): DataFolderClaim {
  const asked = now();
  if (request()) return "mine";
  const unanswered = now() - asked >= NO_ANSWER_MS;
  // The Nexus that was told may be the one a person has just closed, to start it
  // again: it still answers while it saves, and then it is gone.
  for (let waited = 0; ; waited += LOOK_AGAIN_MS) {
    if (!inUse()) {
      if (request()) return "mine";
      if (!inUse()) return "unlocked";
    }
    if (unanswered) return "unanswered";
    if (waited >= CLOSING_MS) return "taken";
    sleep(LOOK_AGAIN_MS);
  }
}

/** Whether the mark of Chromium's single-instance lock says that a running Nexus uses the data folder. */
export function dataFolderInUse(userData: string, platform: NodeJS.Platform = process.platform): boolean {
  // Held open while Nexus runs, and removed by the system when it ends.
  if (platform === "win32") return existsSync(join(userData, "lockfile"));
  try {
    // `<computer>-<process id>`. The computer's name can change while Nexus runs.
    process.kill(Number(readlinkSync(join(userData, "SingletonLock")).split("-").at(-1)), 0);
    return true;
  } catch {
    return false;
  }
}
