import type { PrivReopenErrorReason, PrivStatus } from "../../shared/ipc.js";
import { passcodeMeetsPolicy } from "./AuthGate.js";
import { strings } from "./strings.js";

/**
 * What the private section's lock screen shows first, and what it says, decided from `priv:status` alone. Apart from the
 * page so that every case can be checked without drawing it.
 */
export interface LockFace {
  first: "password" | "code";
  /** Whether the way in with the recovery code is offered: only where main has something that code opens. */
  offersCode: boolean;
  /** A sentence that stands above the password field, or null. */
  note: string | null;
}

export function lockFace(status: PrivStatus): LockFace {
  const offersCode = status.hasRecoveryKit;
  return {
    first: status.needsRecoveryCode && offersCode ? "code" : "password",
    offersCode,
    note: lockNote(status),
  };
}

function lockNote(status: PrivStatus): string | null {
  if (status.keychainRefused) return strings.priv.lock.keychainRefused;
  return status.needsRecoveryCode && !status.hasRecoveryKit ? strings.priv.lock.otherComputerNoCode : null;
}

/** What stops the recovery-code form before it is sent, or null. The account passcode has no rule here: main proves it. */
export function codeFormProblem(status: PrivStatus, newCredential: string, confirm: string): string | null {
  if (status.usesAccountPasscode) return null;
  if (!passcodeMeetsPolicy(newCredential)) return strings.priv.setup.weak;
  if (newCredential !== confirm) return strings.priv.setup.mismatch;
  return null;
}

/** Every refusal of `priv:reopen` as its own sentence. */
export function reopenErrorMessage(reason: PrivReopenErrorReason): string {
  const s = strings.priv.lock;
  switch (reason) {
    case "noRecoveryCode":
      return s.noRecoveryCode;
    case "wrongRecoveryCode":
      return strings.auth.error.wrongRecoveryCode;
    case "recoveryRecordUnusable":
      return s.recoveryRecordUnusable;
    case "wrongPreviousPasscode":
      return s.wrongPreviousPasscode;
    case "wrongPasscode":
      return s.wrongPasscode;
    case "weakCredential":
      return strings.priv.setup.weak;
    case "throttled":
      return strings.auth.error.throttled;
    case "notSetUp":
      return s.error; // the page re-reads the status instead of showing this
  }
}
