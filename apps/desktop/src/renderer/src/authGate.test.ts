import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { AccountSummary, AuthStatus } from "../../shared/ipc.js";
import { AuthGate, RecoveryForm } from "./AuthGate.js";
import { strings } from "./strings.js";

const account = (overrides: Partial<AccountSummary> = {}): AccountSummary => ({
  id: "a",
  label: "Lični",
  createdAt: "2026-12-01T10:00:00.000Z",
  requiresPasscode: true,
  requiresRecovery: false,
  keychainRefused: false,
  ...overrides,
});

const status = (overrides: Partial<AuthStatus> = {}): AuthStatus => ({
  state: "locked",
  lockedForMs: 0,
  keystoreAvailable: true,
  keychainSilent: false,
  deviceProtection: "system-vault",
  requiresPasscode: true,
  requiresRecovery: false,
  keychainRefused: false,
  accounts: [account()],
  selectedAccountId: "a",
  ...overrides,
});

/** The first screen as the gate draws it, with the entities a text can contain turned back. */
const drawn = (markup: string): string => markup.replaceAll("&quot;", '"').replaceAll("&#x27;", "'");
const gate = (overrides: Partial<AuthStatus>): string =>
  drawn(renderToStaticMarkup(createElement(AuthGate, { status: status(overrides), onUnlocked: () => {} })));
const buttons = (markup: string): string[] =>
  [...markup.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map(([, inner]) => (inner ?? "").replace(/<.*/, ""));

const REFUSED = { keystoreAvailable: false, keychainSilent: true, keychainRefused: true } as const;

describe("the screen after the Keychain refused", () => {
  it("offers a new start first, the kit second, and neither a passcode nor a way to delete the account", () => {
    const html = gate({ ...REFUSED, accounts: [account({ keychainRefused: true })] });
    expect(html).toContain(strings.auth.keychain.title);
    expect(html).toContain("Always Allow");
    expect(buttons(html)).toEqual([strings.auth.keychain.restart, strings.auth.keychain.useKit]);
    expect(html).not.toContain("<input");
  });

  it("does not offer deleting that account in the picker, and says what is wrong with it", () => {
    const accounts = [account({ keychainRefused: true }), account({ id: "b", label: "Posao" })];
    const html = gate({ ...REFUSED, accounts });
    expect(html).toContain(strings.auth.picker.stateKeychain);
    expect(html).toContain(strings.auth.picker.stateLocked);
    expect(buttons(html).filter((label) => label === strings.auth.picker.delete)).toHaveLength(1);
    expect(buttons(html).filter((label) => label === strings.auth.picker.rename)).toHaveLength(2);
    const [refusedRow, otherRow] = html.split("Posao");
    expect(refusedRow).not.toContain(`>${strings.auth.picker.delete}<`);
    expect(otherRow).toContain(`>${strings.auth.picker.delete}<`);
  });

  it("asks for a yes to the file before the kit can be sent", () => {
    const html = drawn(
      renderToStaticMarkup(
        createElement(RecoveryForm, { reason: "keychain", onBack: () => {}, onUnlocked: () => {} }),
      ),
    );
    expect(html).toContain(strings.auth.keychain.fileNote);
    expect(html).toContain(strings.auth.keychain.fileConfirm);
    expect(html).toMatch(new RegExp(`<button[^>]*type="submit"[^>]*disabled=""[^>]*>${strings.auth.recovery.submit}<`));
    expect(buttons(html)).toEqual([strings.auth.recovery.submit, strings.auth.keychain.back]);
  });
});

describe("the other first screens", () => {
  it("are the ones they were", () => {
    expect(buttons(gate({}))).toEqual([strings.auth.unlock.submit, strings.auth.unlock.forgot]);
    const elsewhere = gate({ requiresRecovery: true, accounts: [account({ requiresRecovery: true })] });
    expect(elsewhere).toContain(strings.auth.recovery.descriptionOtherDevice);
    expect(buttons(elsewhere)).toEqual([strings.auth.recovery.submit]);
  });
});

describe("the first account", () => {
  const first = (overrides: Partial<AuthStatus>): string =>
    gate({ state: "uninitialized", accounts: [], selectedAccountId: null, ...overrides });

  it("starts with a passcode where the vault works, and without one where the computer has none", () => {
    expect(first({})).toContain(strings.auth.create.passcodePlaceholder);
    const noVault = first({ keystoreAvailable: false, deviceProtection: "owner-only-file" });
    expect(noVault).toContain(strings.auth.create.ownerFileNote);
    expect(noVault).not.toContain(strings.auth.create.passcodePlaceholder);
  });

  it("starts with a passcode on a Mac whose Keychain refused, and says how to get it back", () => {
    const html = first({ keystoreAvailable: false, keychainSilent: true, deviceProtection: "owner-only-file" });
    expect(html).toContain(strings.auth.create.passcodePlaceholder);
    expect(html).toContain(strings.auth.create.keychainSilentNote);
    expect(html).not.toContain(strings.auth.create.ownerFileNote);
  });
});
