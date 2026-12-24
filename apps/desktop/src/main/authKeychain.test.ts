import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A Mac's Keychain as Electron shows it. After "Deny", or a question closed without an answer, encryption is not available
// for the whole start. On another computer the Keychain works and holds another key, so a record from elsewhere does not open,
// or, because its encryption has no check of its own, now and then opens to rubbish.
const keychain = vi.hoisted(() => ({ answers: true, computer: "first", loses: false, opens: Infinity, rubbish: false }));
vi.mock("electron", () => ({
  safeStorage: {
    isEncryptionAvailable: () => keychain.answers,
    getSelectedStorageBackend: () => "gnome_libsecret",
    encryptString: (value: string) => Buffer.from(`${keychain.computer}:${keychain.loses ? "{}" : value}`, "utf8"),
    decryptString: (value: Buffer) => {
      const text = value.toString("utf8");
      keychain.opens -= 1;
      if (keychain.opens < 0 || !keychain.answers) throw new Error("refused");
      if (!text.startsWith(`${keychain.computer}:`)) {
        if (keychain.rubbish) return "\u0003rubbish";
        throw new Error("refused");
      }
      return text.slice(keychain.computer.length + 1);
    },
  },
}));

import { generateRecoveryCode } from "@nexus/core/auth";
import {
  createAccount,
  isKeychainSilent,
  moveGuardToKeychain,
  readDeviceSecret,
  readEarlierDeviceSecrets,
  readStatus,
  setAccountPasscode,
  unlockWithPasscode,
  unlockWithRecovery,
} from "./auth.js";

const PASSCODE = "Nalog-2026-prvi";
const NEXT = "Nalog-2026-drugi";
const REAL_PLATFORM = process.platform;
let dir: string;

function on(platform: NodeJS.Platform): void {
  Object.defineProperty(process, "platform", { value: platform });
}
const file = (name: string): string | null =>
  existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8") : null;
const guardOf = (): { storage: string; value?: string } =>
  (JSON.parse(file("keychain.json") ?? "{}") as { guard: { storage: string; value?: string } }).guard;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nexus-keychain-"));
  Object.assign(keychain, { answers: true, computer: "first", loses: false, opens: Infinity, rubbish: false });
  on("darwin");
});
afterEach(() => {
  on(REAL_PLATFORM);
  rmSync(dir, { recursive: true, force: true });
});

describe("a Keychain that did not answer", { timeout: 60_000 }, () => {
  it("is told apart from an account that comes from another computer", async () => {
    await createAccount(dir, PASSCODE);
    expect(readStatus(dir)).toMatchObject({ requiresRecovery: false, keychainRefused: false });
    expect(isKeychainSilent()).toBe(false);
    keychain.answers = false;
    expect(isKeychainSilent()).toBe(true);
    expect(readStatus(dir)).toMatchObject({
      state: "locked",
      requiresRecovery: false,
      keychainRefused: true,
      deviceProtection: "system-vault",
    });
    Object.assign(keychain, { answers: true, computer: "second" });
    expect(readStatus(dir)).toMatchObject({ requiresRecovery: true, keychainRefused: false });
  });

  it("refuses the passcode and the recovery code by name and changes nothing; the next start opens as before", async () => {
    const { dataKeyHex, recoveryCode } = await createAccount(dir, PASSCODE);
    const before = file("keychain.json");
    keychain.answers = false;
    await expect(unlockWithPasscode(dir, PASSCODE)).rejects.toMatchObject({ reason: "keychainRefused" });
    await expect(unlockWithRecovery(dir, recoveryCode, NEXT)).rejects.toMatchObject({ reason: "keychainRefused" });
    expect(file("keychain.json")).toBe(before);
    expect(file("guard.json")).toBeNull();
    keychain.answers = true;
    expect((await unlockWithPasscode(dir, PASSCODE)).dataKeyHex).toBe(dataKeyHex);
  });

  it("lets the recovery code in only when it is asked for by name, and keeps the first computer secret for later", async () => {
    const { dataKeyHex, recoveryCode } = await createAccount(dir, PASSCODE);
    const first = readDeviceSecret(dir);
    keychain.answers = false;
    const recovered = await unlockWithRecovery(dir, recoveryCode, NEXT, { withoutKeychain: true });
    expect(recovered).toMatchObject({ dataKeyHex, deviceProtection: "owner-only-file", deviceChanged: true });
    expect(readStatus(dir)).toMatchObject({ keychainRefused: false, requiresRecovery: false, deviceProtection: "owner-only-file" });
    expect((await unlockWithPasscode(dir, NEXT)).dataKeyHex).toBe(dataKeyHex);
    expect(readEarlierDeviceSecrets(dir)).toBe("keychainRefused");
    on("linux"); // the same folder without a Secret Service: this is another computer, not a Keychain that refused
    expect(readEarlierDeviceSecrets(dir)).toEqual([]);
    on("darwin");

    keychain.answers = true;
    await setAccountPasscode(dir, NEXT, PASSCODE, dataKeyHex);
    expect(readDeviceSecret(dir)).not.toEqual(first);
    expect(readEarlierDeviceSecrets(dir)).toEqual([first]);
  });

  it("writes nothing when the recovery code that is to go on without it is wrong", async () => {
    await createAccount(dir, PASSCODE);
    const before = file("keychain.json");
    keychain.answers = false;
    await expect(
      unlockWithRecovery(dir, generateRecoveryCode(), NEXT, { withoutKeychain: true }),
    ).rejects.toMatchObject({ reason: "wrongRecoveryCode" });
    expect(file("keychain.json")).toBe(before);
    expect(file("guard.json")).toBeNull();
  });

  it("keeps every earlier computer secret when that happens twice, the newest first", async () => {
    const { recoveryCode } = await createAccount(dir, PASSCODE);
    const secrets = [readDeviceSecret(dir)];
    for (const passcode of [NEXT, PASSCODE]) {
      keychain.answers = false;
      await unlockWithRecovery(dir, recoveryCode, passcode, { withoutKeychain: true });
      keychain.answers = true;
      secrets.unshift(readDeviceSecret(dir));
      expect(moveGuardToKeychain(dir)).toBe(true);
    }
    expect([readDeviceSecret(dir), ...(readEarlierDeviceSecrets(dir) as Uint8Array[])]).toEqual(secrets);
    expect(new Set(secrets.map(String)).size).toBe(3);
  });

  it("does not change the computer secret again while the first one from then is still in the file", async () => {
    const { recoveryCode } = await createAccount(dir, PASSCODE);
    keychain.answers = false;
    await unlockWithRecovery(dir, recoveryCode, NEXT, { withoutKeychain: true });
    const secret = readDeviceSecret(dir);
    expect(await unlockWithRecovery(dir, recoveryCode, PASSCODE, { withoutKeychain: true })).toMatchObject({ deviceChanged: false });
    expect(readDeviceSecret(dir)).toEqual(secret);
  });
});

describe("a secret that went into a file goes back into the Keychain", { timeout: 60_000 }, () => {
  async function inAFile(): Promise<{ dataKeyHex: string; recoveryCode: string; first: Uint8Array }> {
    const { dataKeyHex, recoveryCode } = await createAccount(dir, PASSCODE);
    const first = readDeviceSecret(dir);
    keychain.answers = false;
    await unlockWithRecovery(dir, recoveryCode, NEXT, { withoutKeychain: true });
    return { dataKeyHex, recoveryCode, first };
  }

  it("once the Keychain answers, and the file is gone", async () => {
    const { dataKeyHex, recoveryCode, first } = await inAFile();
    expect(moveGuardToKeychain(dir)).toBe(false);
    expect(file("guard.json")).not.toBeNull();

    keychain.answers = true;
    const secret = readDeviceSecret(dir);
    expect(moveGuardToKeychain(dir)).toBe(true);
    expect(file("guard.json")).toBeNull();
    expect(guardOf().storage).toBe("system-vault");
    expect(readDeviceSecret(dir)).toEqual(secret);
    expect(readEarlierDeviceSecrets(dir)).toEqual([first]);
    expect((await unlockWithPasscode(dir, NEXT)).dataKeyHex).toBe(dataKeyHex);
    expect((await unlockWithRecovery(dir, recoveryCode, PASSCODE)).dataKeyHex).toBe(dataKeyHex);
    expect(readEarlierDeviceSecrets(dir)).toEqual([first]);
  });

  it("and a secret from before that no longer opens is passed over, also when it opens to rubbish", async () => {
    const { recoveryCode } = await inAFile();
    keychain.answers = true;
    moveGuardToKeychain(dir);
    keychain.computer = "second";
    await unlockWithRecovery(dir, recoveryCode, NEXT);
    expect(readEarlierDeviceSecrets(dir)).toEqual([]);
    keychain.rubbish = true;
    expect(readEarlierDeviceSecrets(dir)).toEqual([]);
  });

  it("but stays in the file when the Keychain does not give back what it was given", async () => {
    const { dataKeyHex } = await inAFile();
    const before = { chain: file("keychain.json"), guard: file("guard.json") };
    Object.assign(keychain, { answers: true, loses: true });
    expect(moveGuardToKeychain(dir)).toBe(false);
    expect({ chain: file("keychain.json"), guard: file("guard.json") }).toEqual(before);
    expect((await unlockWithPasscode(dir, NEXT)).dataKeyHex).toBe(dataKeyHex);
  });

  it("and also when the Keychain stops answering after the move was written", async () => {
    const { dataKeyHex } = await inAFile();
    const before = { chain: file("keychain.json"), guard: file("guard.json") };
    Object.assign(keychain, { answers: true, opens: 1 });
    expect(moveGuardToKeychain(dir)).toBe(false);
    keychain.opens = Infinity;
    expect({ chain: file("keychain.json"), guard: file("guard.json") }).toEqual(before);
    expect((await unlockWithPasscode(dir, NEXT)).dataKeyHex).toBe(dataKeyHex);
  });

  it("and a file that a stopped move left behind is removed only when the Keychain holds the same secret", async () => {
    await inAFile();
    const left = file("guard.json") ?? "";
    keychain.answers = true;
    moveGuardToKeychain(dir);
    writeFileSync(join(dir, "guard.json"), left);
    expect(moveGuardToKeychain(dir)).toBe(true);
    expect(file("guard.json")).toBeNull();
    writeFileSync(join(dir, "guard.json"), JSON.stringify({ deviceSecret: "AAAA", failedAttempts: 0, lockedUntil: null }));
    expect(moveGuardToKeychain(dir)).toBe(false);
    expect(file("guard.json")).not.toBeNull();
  });
});

describe.each(["win32", "linux"] as const)("%s keeps its behaviour", (platform) => {
  it("without a system vault: a forgotten passcode does not change the computer secret", { timeout: 60_000 }, async () => {
    on(platform);
    keychain.answers = false;
    const { recoveryCode } = await createAccount(dir, PASSCODE);
    const secret = readDeviceSecret(dir);
    expect(await unlockWithRecovery(dir, recoveryCode, NEXT)).toMatchObject({ deviceChanged: false });
    expect(readDeviceSecret(dir)).toEqual(secret);
  });

  it("without a system vault: the recovery form, the code opens, and the file stays", { timeout: 60_000 }, async () => {
    on(platform);
    const { dataKeyHex, recoveryCode } = await createAccount(dir, PASSCODE);
    keychain.answers = false;
    expect(isKeychainSilent()).toBe(false);
    expect(readStatus(dir)).toMatchObject({ requiresRecovery: true, keychainRefused: false, deviceProtection: "owner-only-file" });
    await expect(unlockWithPasscode(dir, PASSCODE)).rejects.toMatchObject({ reason: "otherDevice" });
    await unlockWithRecovery(dir, recoveryCode, NEXT);
    const chain = file("keychain.json");
    expect(JSON.parse(chain ?? "{}")).toMatchObject({ guard: { storage: "owner-only-file" } });
    expect(Object.keys(guardOf())).toEqual(["storage"]);
    keychain.answers = true;
    expect(moveGuardToKeychain(dir)).toBe(false);
    expect(file("guard.json")).not.toBeNull();
    expect(file("keychain.json")).toBe(chain);
    expect((await unlockWithPasscode(dir, NEXT)).dataKeyHex).toBe(dataKeyHex);
  });
});
