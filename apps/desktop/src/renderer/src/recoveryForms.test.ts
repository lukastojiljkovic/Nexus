import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthStatus, PrivStatus } from "../../shared/ipc.js";

vi.mock("react", async (original) => ({
  ...(await original<object>()),
  ...(await import("./drivenComponent.js")).hooks,
}));

import { AuthGate, authErrorMessage, RecoveryForm, RecoveryKitCode } from "./AuthGate.js";
import { drive } from "./drivenComponent.js";
import { NewRecoveryCodeDialog, useNewRecoveryCode } from "./newRecoveryCode.js";
import { PresentCodeField } from "./privCodeLoss.js";
import { PrivCodeForm, PrivPage, PrivPasswordForm, PrivSetup } from "./PrivPage.js";
import { SecuritySection } from "./SettingsPage.js";
import { strings } from "./strings.js";

/** What the forms that take or make a recovery code send to main, and what they do with its answer. */
const nexus = {
  unlockWithRecovery: vi.fn(),
  regenerateRecoveryCode: vi.fn(),
  changePasscode: vi.fn(),
  getAuthStatus: vi.fn(),
  privSetup: vi.fn(),
  privStatus: vi.fn(),
  privUnlock: vi.fn(),
  privReopen: vi.fn(),
};
const CODE = "ABCD-EFGH";
const PASSWORD = "Privatno-2026";
const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve));
/** An answer that main still owes. */
function owed<T>(): { promise: Promise<T>; answer: (value: T) => void } {
  let answer: (value: T) => void = () => undefined;
  const promise = new Promise<T>((resolve) => {
    answer = resolve;
  });
  return { promise, answer };
}

beforeEach(() => {
  for (const call of Object.values(nexus)) call.mockReset();
  nexus.getAuthStatus.mockResolvedValue({ requiresPasscode: true });
  vi.stubGlobal("window", Object.assign(new EventTarget(), { nexus }));
});

describe("the recovery kit on the lock screen", () => {
  const { recovery, keychain } = strings.auth;
  async function sent(reason: "forgotten" | "keychain"): Promise<unknown[]> {
    nexus.unlockWithRecovery.mockResolvedValue({ ok: true });
    const onUnlocked = vi.fn();
    const form = drive(RecoveryForm, { reason, onBack: () => undefined, onUnlocked });
    form.type(recovery.codeLabel, CODE);
    form.type(recovery.newPasscodeLabel, PASSWORD);
    form.type(recovery.confirmLabel, PASSWORD);
    if (reason === "keychain") {
      expect(form.press(recovery.submit)).toBe("disabled");
      const box = form.find("Checkbox", { children: keychain.fileConfirm });
      (box?.onChange as (event: unknown) => void)({ target: { checked: true } });
    }
    expect(form.press(recovery.submit)).toBe("pressed");
    await settled();
    expect(onUnlocked).toHaveBeenCalledOnce();
    return nexus.unlockWithRecovery.mock.lastCall ?? [];
  }

  it("goes without the Keychain only from the screen that asks about that", async () => {
    expect(await sent("keychain")).toEqual([CODE, PASSWORD, true]);
    expect(await sent("forgotten")).toEqual([CODE, PASSWORD, false]);
  });

  it("leads back to the screen it came from", () => {
    const status = {
      state: "locked",
      lockedForMs: 0,
      requiresPasscode: true,
      requiresRecovery: false,
      accounts: [{ id: "a", label: "Lični", requiresPasscode: true, requiresRecovery: false }],
      selectedAccountId: "a",
    };
    const gate = (keychainRefused: boolean) =>
      drive(AuthGate, {
        status: { ...status, keychainRefused, keychainSilent: keychainRefused } as unknown as AuthStatus,
        onUnlocked: () => undefined,
      });
    const refused = gate(true);
    (refused.find("KeychainScreen")?.onUseKit as () => void)();
    (refused.find("RecoveryForm")?.onBack as () => void)();
    expect(refused.find("KeychainScreen")).not.toBeNull();
    const forgotten = gate(false);
    (forgotten.find("UnlockForm")?.onForgot as () => void)();
    (forgotten.find("RecoveryForm")?.onBack as () => void)();
    expect(forgotten.find("UnlockForm")).not.toBeNull();
  });
});

describe("a new recovery code in Settings", () => {
  const s = strings.settings.security;
  const { presentCodeLabel } = strings.auth.recovery;
  const onNewRecoveryCode = vi.fn();
  const section = () => {
    onNewRecoveryCode.mockReset();
    return drive(
      SecuritySection,
      { autoLockMinutes: 15, onAutoLockChange: () => undefined, hits: new Set<string>(), onNewRecoveryCode },
      PresentCodeField,
    );
  };
  const refused = (reason: string) => ({ ok: false, reason });
  const made = { ok: true, recoveryCode: "NEW" };

  it("is made at once where no private notes stand in the way", async () => {
    nexus.regenerateRecoveryCode.mockResolvedValue(made);
    const form = section();
    expect(form.press(s.regenerateAnyway)).toBe("not there");
    form.press(s.regenerate);
    await settled();
    expect(nexus.regenerateRecoveryCode.mock.calls).toEqual([[null]]);
    expect(onNewRecoveryCode.mock.calls).toEqual([["NEW"]]);
  });

  it("asks for the present one where they do, says when that is wrong, and forgets it once it is taken", async () => {
    nexus.regenerateRecoveryCode
      .mockResolvedValueOnce(refused("privateLocked"))
      .mockResolvedValueOnce(refused("wrongRecoveryCode"))
      .mockResolvedValueOnce(made);
    const form = section();
    form.press(s.regenerate);
    await settled();
    expect(form.find("Notice", { message: authErrorMessage("privateLocked") })).not.toBeNull();
    expect(form.press(s.regenerate)).toBe("disabled"); // nothing is typed yet
    for (const presentCode of ["wrong", CODE]) {
      form.type(presentCodeLabel, presentCode);
      expect(form.press(s.regenerate)).toBe("pressed");
      await settled();
      expect(nexus.regenerateRecoveryCode).toHaveBeenLastCalledWith({ presentCode });
      if (presentCode === "wrong") {
        expect(form.find("PresentCodeField")?.question).toMatchObject({ loss: "privateLocked", wrongCode: true });
      }
    }
    expect(onNewRecoveryCode.mock.calls).toEqual([["NEW"]]);
    expect(form.find("PresentCodeField")).toBeNull();
    expect(form.press(s.regenerateAnyway)).toBe("not there");
  });

  it("does not ask again for a present one that is right and does not open the notes", async () => {
    nexus.regenerateRecoveryCode.mockResolvedValue(refused("privateOtherCode"));
    const form = section();
    form.press(s.regenerate);
    await settled();
    expect(form.find("Notice", { message: authErrorMessage("privateOtherCode") })).not.toBeNull();
    expect(form.find("PresentCodeField")).toBeNull();
    form.press(s.regenerate);
    expect(nexus.regenerateRecoveryCode).toHaveBeenLastCalledWith(null);
  });

  it("is made without the present one only by the button that says so", async () => {
    nexus.regenerateRecoveryCode.mockResolvedValueOnce(refused("privateNeedsCode")).mockResolvedValueOnce(made);
    const form = section();
    form.press(s.regenerate);
    await settled();
    expect(form.press(s.regenerateAnyway)).toBe("pressed");
    await settled();
    expect(nexus.regenerateRecoveryCode.mock.calls).toEqual([[null], ["accept"]]);
  });

  it("and a changed passcode wait for each other", async () => {
    nexus.getAuthStatus.mockResolvedValue({ requiresPasscode: true });
    const code = owed<unknown>();
    const passcode = owed<unknown>();
    const nextCode = owed<unknown>();
    nexus.regenerateRecoveryCode.mockReturnValueOnce(code.promise).mockReturnValueOnce(nextCode.promise);
    nexus.changePasscode.mockReturnValue(passcode.promise);
    const form = section();
    form.type(s.currentLabel, "stari-2026");
    form.type(s.newLabel, PASSWORD);
    form.type(s.confirmLabel, PASSWORD);

    expect(form.press(s.regenerate)).toBe("pressed");
    expect(form.press(s.save)).toBe("disabled");
    code.answer(refused("generic"));
    await settled();

    expect(form.press(s.save)).toBe("pressed");
    expect(form.press(s.regenerate)).toBe("disabled");
    passcode.answer({ ok: true });
    await settled();

    form.type(s.currentLabel, PASSWORD);
    expect(form.press(s.regenerate)).toBe("pressed");
    expect(form.press(s.removePasscode)).toBe("disabled");
    nextCode.answer(refused("generic"));
    await settled();
    expect(form.press(s.removePasscode)).toBe("pressed");
  });
});

describe("private notes that were locked while they were being opened", () => {
  const s = strings.priv.lock;
  const status = { setUp: true, unlocked: false, usesAccountPasscode: true, hasRecoveryKit: true } as PrivStatus;
  const props = () => ({ profileId: "p", status, lockedForMs: 0, onLockedFor: vi.fn(), onStatusChange: vi.fn() });
  const texts = (form: ReturnType<typeof drive>, ...labels: string[]) =>
    labels.map((label) => form.find("TextField", { label })?.value);

  it("ask for the password again: nobody who comes by finds it typed in", async () => {
    nexus.privUnlock.mockResolvedValueOnce({ ok: false, reason: "wrongCredential" });
    nexus.privReopen.mockResolvedValueOnce({ ok: true, status });
    const given = { ...props(), note: null, onUseCode: null };
    const form = drive(PrivPasswordForm, given);
    form.type(s.fieldLabelAccount, PASSWORD);
    form.press(s.submit);
    await settled();
    form.type(s.previousLabel, "stari-2026");
    form.press(s.submit);
    await settled();
    expect(given.onStatusChange).toHaveBeenCalledWith(status);
    expect(texts(form, s.fieldLabelAccount, s.previousLabel)).toEqual(["", ""]);
    expect(form.find("PrivFormAnswer")).toMatchObject({ error: s.lockedMeanwhile });
  });

  it("ask for the recovery code again as well", async () => {
    nexus.privReopen.mockResolvedValueOnce({ ok: true, status: { ...status, usesAccountPasscode: false } });
    const own = { ...props(), status: { ...status, usesAccountPasscode: false }, onBack: vi.fn() };
    const form = drive(PrivCodeForm, own);
    const labels = [strings.auth.recovery.codeLabel, s.newPasswordLabel, strings.priv.setup.confirmLabel];
    form.type(labels[0] ?? "", CODE);
    form.type(labels[1] ?? "", PASSWORD);
    form.type(labels[2] ?? "", PASSWORD);
    form.press(s.submit);
    await settled();
    expect(own.onStatusChange).toHaveBeenCalledOnce();
    expect(texts(form, ...labels)).toEqual(["", "", ""]);
    expect(form.find("PrivFormAnswer")).toMatchObject({ error: s.lockedMeanwhile });
  });
});

describe("a new recovery code that is not written down yet", () => {
  const { recoveryKit } = strings.auth;
  const noNotes = { setUp: false, unlocked: false };
  const status = { setUp: true, unlocked: true } as PrivStatus;
  /** The app as far as a new code goes: the account that is open, or null while it is locked, and the page. */
  const app = { account: "a" as string | null, page: "priv" };
  function App(): ReactNode {
    const code = useNewRecoveryCode(app.account ?? "a");
    const onNewRecoveryCode = code.hold;
    if (app.account === null) return null;
    const settings = { autoLockMinutes: 15 as const, onAutoLockChange: () => undefined, hits: new Set<string>(), onNewRecoveryCode };
    return [
      app.page === "priv" && createElement(PrivPage, { key: "priv", profileId: "p", onNewRecoveryCode }),
      app.page === "settings" && createElement(SecuritySection, { key: "settings", ...settings }),
      createElement(NewRecoveryCodeDialog, { key: "code", code }),
    ];
  }
  async function open(page: "priv" | "settings") {
    Object.assign(app, { account: "a", page });
    nexus.privStatus.mockResolvedValue(noNotes);
    const shown = drive(App, {}, PrivPage, PrivSetup, SecuritySection, NewRecoveryCodeDialog, RecoveryKitCode);
    shown.find("App");
    await settled();
    return { ...shown, code: () => shown.find("RecoveryKitCode")?.code ?? null };
  }
  /** The set-up with a new code, sent. Main has it done as soon as it answers, and says so to everyone who asks. */
  async function setUp() {
    const made = owed<unknown>();
    nexus.privSetup.mockReturnValue(made.promise);
    const shown = await open("priv");
    shown.type(strings.priv.setup.passphraseLabel, PASSWORD);
    shown.type(strings.priv.setup.confirmLabel, PASSWORD);
    expect(shown.press(strings.priv.setup.submit)).toBe("pressed");
    return {
      ...shown,
      done: () => nexus.privStatus.mockResolvedValue(status),
      async answer() {
        nexus.privStatus.mockResolvedValue(status);
        made.answer({ ok: true, status, recoveryCode: "NEW" });
        await settled();
      },
    };
  }
  async function focus(shown: { code(): unknown }): Promise<void> {
    window.dispatchEvent(new Event("focus"));
    await settled();
    shown.code(); // the page is drawn with what it read
  }

  it("stays when the window gets the focus again", async () => {
    const shown = await setUp();
    await shown.answer();
    expect(shown.code()).toBe("NEW");
    await focus(shown);
    expect(shown.find("PrivSetup")).toBeNull();
    expect(shown.code()).toBe("NEW");
  });

  it("is shown although the window got the focus again before main had answered", async () => {
    const shown = await setUp();
    shown.done();
    await focus(shown);
    expect(shown.find("PrivSetup")).toBeNull();
    await shown.answer();
    expect(shown.code()).toBe("NEW");
  });

  it("is shown on another page when the one that asked for it was left meanwhile", async () => {
    const shown = await setUp();
    app.page = "notes";
    expect(shown.find("PrivPage")).toBeNull();
    await shown.answer();
    expect(shown.code()).toBe("NEW");

    const made = owed<unknown>();
    nexus.regenerateRecoveryCode.mockReturnValue(made.promise);
    const settings = await open("settings");
    settings.press(strings.settings.security.regenerate);
    app.page = "notes";
    expect(settings.find("SecuritySection")).toBeNull();
    made.answer({ ok: true, recoveryCode: "NEXT" });
    await settled();
    expect(settings.code()).toBe("NEXT");
  });

  it("waits behind a lock for the account that asked for it, and is not shown to another one", async () => {
    const shown = await setUp();
    app.account = "b";
    expect(shown.code()).toBeNull();
    await shown.answer();
    expect(shown.code()).toBeNull();
    app.account = null;
    expect(shown.code()).toBeNull();
    app.account = "a";
    expect(shown.code()).toBe("NEW");
  });

  it("goes only by its own button, once it is said to be written down, and does not come back", async () => {
    const shown = await setUp();
    await shown.answer();
    expect(shown.find("Dialog")).toMatchObject({ title: recoveryKit.title, description: recoveryKit.description, busy: true });
    expect(shown.press(recoveryKit.continue)).toBe("disabled");
    (shown.find("Checkbox", { children: recoveryKit.confirmCheckbox })?.onChange as (event: unknown) => void)({ target: { checked: true } });
    expect(shown.press(recoveryKit.continue)).toBe("pressed");
    expect(shown.code()).toBeNull();
    await focus(shown);
    expect(shown.code()).toBeNull();
  });

  it("is kept by the app itself, for the account that is open, from both pages that ask for one", () => {
    // Read as text: the whole app cannot be drawn here.
    const source = readFileSync(fileURLToPath(new URL("./App.tsx", import.meta.url)), "utf8").replace(/\s+/g, " ");
    expect(source).toContain("const newRecoveryCode = useNewRecoveryCode(authStatus?.selectedAccountId ?? null);");
    for (const page of ["PrivPage", "SettingsPage"]) {
      expect(source).toMatch(new RegExp(`<${page} [^<]*onNewRecoveryCode=\\{newRecoveryCode\\.hold\\}`));
    }
    expect(source).toContain("<NewRecoveryCodeDialog code={newRecoveryCode} /> </div> ); }");
  });
});

describe("setting up a private section with a new recovery code", () => {
  const s = strings.priv.setup;
  const status = { setUp: true, unlocked: true } as PrivStatus;
  function filled() {
    const onStatusChange = vi.fn();
    const onNewRecoveryCode = vi.fn();
    const form = drive(PrivSetup, { profileId: "p", onStatusChange, onNewRecoveryCode }, PresentCodeField);
    form.type(s.passphraseLabel, PASSWORD);
    form.type(s.confirmLabel, PASSWORD);
    return { form, onStatusChange, onNewRecoveryCode };
  }

  it("asks before the notes of another profile lose the present one", async () => {
    nexus.privSetup
      .mockResolvedValueOnce({ ok: false, reason: "privateLocked" })
      .mockResolvedValueOnce({ ok: true, status, recoveryCode: "NEW" });
    const { form, onNewRecoveryCode } = filled();
    form.press(s.submit);
    await settled();
    expect(form.find("Notice", { message: authErrorMessage("privateLocked") })).not.toBeNull();
    expect(form.press(s.submit)).toBe("disabled");
    form.type(strings.auth.recovery.presentCodeLabel, CODE);
    form.press(s.submit);
    await settled();
    expect(nexus.privSetup.mock.calls).toEqual([
      ["p", PASSWORD, false, true, null],
      ["p", PASSWORD, false, true, { presentCode: CODE }],
    ]);
    expect(onNewRecoveryCode.mock.calls).toEqual([["NEW"]]);
  });

  it("goes on without the present one only by the button that says so", async () => {
    nexus.privSetup
      .mockResolvedValueOnce({ ok: false, reason: "privateLocked" })
      .mockResolvedValueOnce({ ok: true, status, recoveryCode: "NEW" });
    const { form } = filled();
    expect(form.press(strings.settings.security.regenerateAnyway)).toBe("not there");
    form.press(s.submit);
    await settled();
    expect(form.press(strings.settings.security.regenerateAnyway)).toBe("pressed");
    expect(nexus.privSetup).toHaveBeenLastCalledWith("p", PASSWORD, false, true, "accept");
  });

  it("drops the question when no new code is wanted", async () => {
    nexus.privSetup
      .mockResolvedValueOnce({ ok: false, reason: "privateLocked" })
      .mockResolvedValueOnce({ ok: true, status, recoveryCode: null });
    const { form, onStatusChange } = filled();
    form.press(s.submit);
    await settled();
    (form.find("input", { "aria-labelledby": "priv-kit-optout" })?.onChange as () => void)();
    expect(form.find("PresentCodeField")).toBeNull();
    (form.find("Checkbox", { children: s.kitOptOutConfirm })?.onChange as (event: unknown) => void)({ target: { checked: true } });
    form.press(s.submit);
    await settled();
    expect(nexus.privSetup).toHaveBeenLastCalledWith("p", PASSWORD, false, false, null);
    expect(onStatusChange).toHaveBeenCalledWith(status);
  });
});
