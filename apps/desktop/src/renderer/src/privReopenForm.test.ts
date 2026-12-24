import { describe, expect, it } from "vitest";
import { PRIV_CODE_LOSSES, type PrivReopenErrorReason, type PrivStatus } from "../../shared/ipc.js";
import { authErrorMessage } from "./AuthGate.js";
import { codeFormProblem, lockFace, reopenErrorMessage } from "./privReopenForm.js";
import { strings } from "./strings.js";

const status = (overrides: Partial<PrivStatus> = {}): PrivStatus => ({
  setUp: true,
  unlocked: false,
  usesAccountPasscode: false,
  hasRecoveryKit: true,
  needsRecoveryCode: false,
  keychainRefused: false,
  autoLockMinutes: 5,
  lockOnMinimize: true,
  ...overrides,
});

describe("lockFace", () => {
  it("opens on the password, and offers the code only where a wrap for it exists", () => {
    expect(lockFace(status())).toEqual({ first: "password", offersCode: true, note: null });
    expect(lockFace(status({ hasRecoveryKit: false }))).toEqual({ first: "password", offersCode: false, note: null });
  });

  it("opens on the code after the recovery kit was used on a new computer", () => {
    expect(lockFace(status({ needsRecoveryCode: true }))).toEqual({ first: "code", offersCode: true, note: null });
  });

  it("says so at once when that computer has no way in", () => {
    const face = lockFace(status({ needsRecoveryCode: true, hasRecoveryKit: false }));
    expect(face).toEqual({ first: "password", offersCode: false, note: strings.priv.lock.otherComputerNoCode });
  });
});

describe("lockFace on a Mac whose Keychain did not answer", () => {
  it("names the Keychain and stays on the password, with or without a recovery code", () => {
    const note = strings.priv.lock.keychainRefused;
    expect(lockFace(status({ keychainRefused: true }))).toEqual({ first: "password", offersCode: true, note });
    const noCode = lockFace(status({ keychainRefused: true, hasRecoveryKit: false }));
    expect(noCode).toEqual({ first: "password", offersCode: false, note });
  });
});

describe("codeFormProblem", () => {
  it("holds a new password to the rule and to its repetition", () => {
    expect(codeFormProblem(status(), "Nova-lozinka-1", "Nova-lozinka-1")).toBeNull();
    expect(codeFormProblem(status(), "kratka", "kratka")).toBe(strings.priv.setup.weak);
    expect(codeFormProblem(status(), "Nova-lozinka-1", "Nova-lozinka-2")).toBe(strings.priv.setup.mismatch);
  });

  it("leaves the account passcode to main, which proves it", () => {
    expect(codeFormProblem(status({ usesAccountPasscode: true }), "x", "")).toBeNull();
  });
});

describe("reopenErrorMessage", () => {
  it("has a sentence of its own for every refusal", () => {
    const reasons: PrivReopenErrorReason[] = [
      "noRecoveryCode",
      "wrongRecoveryCode",
      "recoveryRecordUnusable",
      "wrongPreviousPasscode",
      "wrongPasscode",
      "weakCredential",
      "throttled",
    ];
    const sentences = reasons.map(reopenErrorMessage);
    expect(new Set(sentences).size).toBe(reasons.length);
    expect(sentences.every((sentence) => sentence.length > 0 && sentence !== strings.priv.lock.error)).toBe(true);
  });
});

describe("the question before a new recovery code", () => {
  it("has a sentence of its own for every way it can cost the private notes", () => {
    const sentences = PRIV_CODE_LOSSES.map(authErrorMessage);
    expect(new Set([...sentences, strings.auth.error.generic]).size).toBe(PRIV_CODE_LOSSES.length + 1);
  });
});
