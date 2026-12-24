import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The ways back into the private section when its own password does not open it any more: the recovery code, and the
 * account passcode it was locked with before that passcode changed.
 *
 * The account, its key chain, the database and the section are written by the real functions. Only the system vault is a
 * stand-in, which refuses what another computer wrote and, as a Mac's Keychain may, everything for a whole start.
 */
const vault = vi.hoisted(() => ({ computer: "first", answers: true }));
vi.mock("electron", () => ({
  safeStorage: {
    isEncryptionAvailable: () => vault.answers,
    getSelectedStorageBackend: () => "gnome_libsecret",
    encryptString: (value: string) => Buffer.from(`${vault.computer}:${value}`, "utf8"),
    decryptString: (value: Buffer) => {
      const text = value.toString("utf8");
      if (!vault.answers) throw new Error("the vault does not answer");
      if (!text.startsWith(`${vault.computer}:`)) throw new Error("written on another computer");
      return text.slice(vault.computer.length + 1);
    },
  },
}));

/** Every key of a section that was made or unwrapped in a test: a closed section must leave none of them behind. */
const held = vi.hoisted(() => [] as Uint8Array[]);
vi.mock("@nexus/core/auth", async (original) => {
  const real = await original<typeof import("@nexus/core/auth")>();
  const noted = (dek: Uint8Array): Uint8Array => {
    held.push(dek);
    return dek;
  };
  return {
    ...real,
    generatePrivDek: () => noted(real.generatePrivDek()),
    unwrapPrivDek: async (...args: Parameters<typeof real.unwrapPrivDek>) => noted(await real.unwrapPrivDek(...args)),
    unwrapPrivDekWithKit: async (...args: Parameters<typeof real.unwrapPrivDekWithKit>) =>
      noted(await real.unwrapPrivDekWithKit(...args)),
  };
});

import { generateRecoveryCode, type KdfParams } from "@nexus/core/auth";
import { PrivateNoteStore, PrivateSettingsStore, openDatabase, type NexusDatabase, type PrivateSettings } from "@nexus/db";
import {
  AuthError,
  createAccount,
  isRecoveryCodeOf,
  moveGuardToKeychain,
  readDeviceSecret,
  readEarlierDeviceSecrets,
  regenerateRecoveryCode,
  setAccountPasscode,
  unlockWithPasscode,
  unlockWithRecovery,
  verifyPasscode,
} from "./auth.js";
import { commitToDisk } from "./commitToDisk.js";
import {
  privAfterAccountRecovery,
  privFollowPasscodeChange,
  privHandleMinimize,
  privList,
  privLock,
  privRead,
  privRenewCode,
  privReopen,
  privSetup,
  privStatus,
  privUnlock,
  privWrite,
  resetPrivStateForTests,
  type PrivDeps,
} from "./priv.js";
import type { PrivCodeLossAnswer } from "../shared/ipc.js";

const PASSCODE = "Nalog-2026-kod";
const NEXT_PASSCODE = "Nalog-2026-novi";
const PRIVATE_PASSWORD = "Privatno-2026-lozinka";
const NEXT_PASSWORD = "Privatno-2026-nova";
const A = "p-a";
const B = "p-b";
/** Small enough for a test run. The section stores its own parameters, so the account's full-size ones are not touched by it. */
const FAST: KdfParams = { algorithm: "argon2id", memoryKiB: 8, iterations: 1, parallelism: 1 };

const REAL_PLATFORM = process.platform;

let root: string;
let dir: string;
let code: string;
let dataKey: string;
let hasPasscode: boolean;
let db: NexusDatabase | null = null;

function raw(): NexusDatabase["raw"] {
  if (db === null) throw new Error("closed");
  return db.raw;
}

function open(): void {
  db?.close();
  db = openDatabase({ path: join(dir, "nexus.db"), encryptionKey: dataKey });
}

/** Wired as `privDeps()` in `main/index.ts` is. */
function deps(overrides: Partial<PrivDeps> = {}): PrivDeps {
  return {
    privateNotes: (id) => new PrivateNoteStore(raw(), id),
    privateSettings: (id) => new PrivateSettingsStore(raw(), id),
    listProfileIds: () => (raw().prepare("SELECT id FROM profiles ORDER BY id").all() as { id: string }[]).map((row) => row.id),
    deviceSecret: () => readDeviceSecret(dir),
    earlierDeviceSecrets: () => readEarlierDeviceSecrets(dir),
    kdfParams: () => FAST,
    accountHasPasscode: () => hasPasscode,
    verifyAccountPasscode: async (credential) => {
      try {
        await verifyPasscode(dir, credential, dataKey);
        return { ok: true };
      } catch (error) {
        if (error instanceof AuthError && error.reason === "wrongPasscode") return { ok: false, reason: "wrongPasscode" };
        throw error;
      }
    },
    isAccountRecoveryCode: (candidate) => isRecoveryCodeOf(dir, candidate, dataKey),
    regenerateRecoveryKit: (companion) => regenerateRecoveryCode(dir, dataKey, companion),
    runInTransaction: (write) => commitToDisk(raw(), write),
    privBlobs: { write: async () => {}, read: async () => new Uint8Array(), remove: async () => {}, list: async () => [] },
    privateUndoPending: () => false,
    flushEditors: async () => {},
    stillThisSession: () => true,
    now: () => new Date(),
    ...overrides,
  };
}

function profile(id: string): void {
  raw()
    .prepare("INSERT INTO profiles (id, kind, name, created_at) VALUES (?, 'personal', ?, ?)")
    .run(id, id, new Date().toISOString());
}

function row(id = A): PrivateSettings {
  const settings = new PrivateSettingsStore(raw(), id).get();
  if (settings === null) throw new Error("no section");
  return settings;
}

/** Everything in the row that decides who can open the section. */
function keysOf(settings: PrivateSettings): Partial<PrivateSettings> {
  const { kdf, passSalt, passWrap, kitSalt, kitWrap, usesAccountPasscode } = settings;
  return { kdf, passSalt, passWrap, kitSalt, kitWrap, usesAccountPasscode };
}

/** An account with one private note, locked: what 3.0.0 leaves on the disk. */
async function section(options: { usesAccountPasscode?: boolean; kit?: boolean } = {}): Promise<void> {
  const usesAccountPasscode = options.usesAccountPasscode ?? false;
  const account = await createAccount(dir, PASSCODE);
  dataKey = account.dataKeyHex;
  code = account.recoveryCode;
  hasPasscode = true;
  open();
  profile(A);
  const result = await privSetup(deps(), A, {
    credential: usesAccountPasscode ? PASSCODE : PRIVATE_PASSWORD,
    usesAccountPasscode,
    regenerateKit: options.kit ?? true,
    codeLoss: null,
  });
  if (!result.ok) throw new Error("setup failed");
  code = result.recoveryCode ?? code;
  await privWrite(deps(), A, null, { title: "Tajna", yjsState: "AAA=", plaintext: "tekst", attachments: [] });
  privLock();
}

/** The account's folder on another computer, opened there with the recovery kit. */
async function openedElsewhere(newPasscode = PASSCODE): Promise<void> {
  db?.close();
  db = null;
  const second = join(root, "second");
  cpSync(dir, second, { recursive: true });
  dir = second;
  vault.computer = "second";
  const recovered = await unlockWithRecovery(dir, code, newPasscode);
  expect(recovered.dataKeyHex).toBe(dataKey);
  expect(recovered.deviceChanged).toBe(true);
  open();
  await privAfterAccountRecovery(deps(), { recoveryCode: code, newPasscode, deviceChanged: recovered.deviceChanged });
}

/** The state of everything that decides who can open the account and its sections. */
const everything = (): unknown => ({
  chain: readFileSync(join(dir, "keychain.json"), "utf8"),
  rows: raw().prepare("SELECT * FROM private_settings ORDER BY profile_id").all(),
});

/** A transaction whose `COMMIT` itself is refused, after everything in it was written: a section without its profile. */
const refusedAtCommit: PrivDeps["runInTransaction"] = (write) =>
  commitToDisk(raw(), () => {
    raw().pragma("defer_foreign_keys = ON");
    const written = write();
    raw().prepare("UPDATE profiles SET id = 'gone' WHERE id = ?").run(A);
    return written;
  });

/** Whether every key that a test held so far is wiped. */
const keysAreWiped = (): boolean => held.length > 0 && held.every((dek) => dek.every((byte) => byte === 0));

async function titles(id = A): Promise<string[]> {
  return (await privList(deps(), id)).map((note) => note.title ?? "unreadable");
}

const byCode = (recoveryCode: string, newCredential = NEXT_PASSWORD) =>
  ({ with: "recoveryCode", recoveryCode, newCredential }) as const;
const byPrevious = (previousPasscode: string, newCredential: string) =>
  ({ with: "previousPasscode", previousPasscode, newCredential }) as const;

beforeEach(() => {
  held.length = 0;
  root = mkdtempSync(join(tmpdir(), "nexus-priv-recovery-"));
  dir = join(root, "first");
  mkdirSync(dir);
  Object.assign(vault, { computer: "first", answers: true });
});

afterEach(() => {
  Object.defineProperty(process, "platform", { value: REAL_PLATFORM });
  resetPrivStateForTests();
  db?.close();
  db = null;
  rmSync(root, { recursive: true, force: true });
});

describe("the recovery code opens the private section", { timeout: 60_000 }, () => {
  it("on another computer, where the section's own password cannot", async () => {
    await section();
    const kit = { salt: row().kitSalt, wrap: row().kitWrap };
    await openedElsewhere();

    expect(await privUnlock(deps(), A, PRIVATE_PASSWORD)).toEqual({ ok: false, reason: "wrongCredential" });
    expect(privStatus(deps(), A)).toMatchObject({ unlocked: false, needsRecoveryCode: true, hasRecoveryKit: true });

    const opened = await privReopen(deps(), A, byCode(code));
    expect(opened).toMatchObject({ ok: true, status: { unlocked: true, needsRecoveryCode: false } });
    expect(await titles()).toEqual(["Tajna"]);

    privLock();
    expect(await privUnlock(deps(), A, NEXT_PASSWORD)).toMatchObject({ ok: true });
    expect(await titles()).toEqual(["Tajna"]);
    expect({ salt: row().kitSalt, wrap: row().kitWrap }).toEqual(kit);
  });

  it("when only its password is forgotten, and more than once", async () => {
    await section();
    expect(await privReopen(deps(), A, byCode(code))).toMatchObject({ ok: true });
    privLock();
    expect(await privUnlock(deps(), A, PRIVATE_PASSWORD)).toEqual({ ok: false, reason: "wrongCredential" });
    expect(await privReopen(deps(), A, byCode(code.toLowerCase(), PRIVATE_PASSWORD))).toMatchObject({ ok: true });
    privLock();
    expect(await privUnlock(deps(), A, PRIVATE_PASSWORD)).toMatchObject({ ok: true });
    expect(await titles()).toEqual(["Tajna"]);
  });

  it("without asking again when the section uses the account passcode, which the kit has just set", async () => {
    await section({ usesAccountPasscode: true });
    await openedElsewhere(NEXT_PASSCODE);
    expect(privStatus(deps(), A)).toMatchObject({ needsRecoveryCode: false, usesAccountPasscode: true });
    expect(await privUnlock(deps(), A, NEXT_PASSCODE)).toMatchObject({ ok: true });
    expect(await titles()).toEqual(["Tajna"]);
  });

  it("and a section on the account passcode that has no code says on another computer why it stays shut", async () => {
    await section({ usesAccountPasscode: true, kit: false });
    await openedElsewhere(NEXT_PASSCODE);
    expect(privStatus(deps(), A)).toMatchObject({ unlocked: false, needsRecoveryCode: true, hasRecoveryKit: false });
  });

  it("without asking again on the same computer, after a forgotten account passcode", async () => {
    await section({ usesAccountPasscode: true });
    const recovered = await unlockWithRecovery(dir, code, NEXT_PASSCODE);
    expect(recovered.deviceChanged).toBe(false);
    await privAfterAccountRecovery(deps(), { recoveryCode: code, newPasscode: NEXT_PASSCODE, deviceChanged: false });
    expect(await privUnlock(deps(), A, NEXT_PASSCODE)).toMatchObject({ ok: true });
  });

  it("leaves a section with its own password alone when the computer is the same", async () => {
    await section();
    const before = keysOf(row());
    await unlockWithRecovery(dir, code, NEXT_PASSCODE);
    await privAfterAccountRecovery(deps(), { recoveryCode: code, newPasscode: NEXT_PASSCODE, deviceChanged: false });
    expect(keysOf(row())).toEqual(before);
    expect(await privUnlock(deps(), A, PRIVATE_PASSWORD)).toMatchObject({ ok: true });
  });

  it("keeps the first password usable where the first computer's key is still at hand, and then forgets the mark", async () => {
    await section();
    await privAfterAccountRecovery(deps(), { recoveryCode: code, newPasscode: PASSCODE, deviceChanged: true });
    expect(privStatus(deps(), A).needsRecoveryCode).toBe(true);
    expect(await privUnlock(deps(), A, PRIVATE_PASSWORD)).toMatchObject({ ok: true, status: { needsRecoveryCode: false } });
    privLock();
    expect(privStatus(deps(), A).needsRecoveryCode).toBe(false);
    expect(await privUnlock(deps(), A, PRIVATE_PASSWORD)).toMatchObject({ ok: true });
  });

  it("before there is any note in it", async () => {
    await section();
    raw().prepare("DELETE FROM private_notes").run();
    expect(await privReopen(deps(), A, byCode(code))).toMatchObject({ ok: true });
  });

  it("although one of its notes is damaged", async () => {
    await section();
    await privUnlock(deps(), A, PRIVATE_PASSWORD);
    await privWrite(deps(), A, null, { title: "Druga", yjsState: "AAA=", plaintext: "tekst", attachments: [] });
    privLock();
    const first = new PrivateNoteStore(raw(), A).list()[0]?.id ?? "";
    raw().prepare("UPDATE private_notes SET sealed = zeroblob(64) WHERE id = ?").run(first);
    expect(await privReopen(deps(), A, byCode(code))).toMatchObject({ ok: true });
  });

  it("with the key parameters it was set up with, also when new sections get others", async () => {
    await section();
    const later = deps({ kdfParams: () => ({ ...FAST, iterations: 2 }) });
    expect(await privReopen(later, A, byCode(code))).toMatchObject({ ok: true });
    privLock();
    expect(await privUnlock(later, A, NEXT_PASSWORD)).toMatchObject({ ok: true });
  });

  it("and the section gets a password of its own when the account has no passcode any more", async () => {
    await section({ usesAccountPasscode: true });
    await setAccountPasscode(dir, PASSCODE, null, dataKey);
    hasPasscode = false;
    expect(privStatus(deps(), A).usesAccountPasscode).toBe(false);
    expect(await privReopen(deps(), A, byCode(code))).toMatchObject({ ok: true });
    privLock();
    expect(row().usesAccountPasscode).toBe(false);
    expect(await privUnlock(deps(), A, NEXT_PASSWORD)).toMatchObject({ ok: true });
  });
});

describe("after the recovery kit was used because a Mac's Keychain refused", { timeout: 60_000 }, () => {
  /** The account is open with a new device secret, and the section is still locked with the one the Keychain holds. */
  async function openedWithoutKeychain(options: { usesAccountPasscode?: boolean }, newPasscode: string): Promise<void> {
    await section({ ...options, kit: false });
    Object.defineProperty(process, "platform", { value: "darwin" }); // after the database module, which picks its file by the platform
    vault.answers = false;
    const { deviceChanged } = await unlockWithRecovery(dir, code, newPasscode, { withoutKeychain: true });
    await privAfterAccountRecovery(deps(), { recoveryCode: code, newPasscode, deviceChanged });
  }

  it("the section's own password does not open it, and the status says why instead of naming another computer", async () => {
    await openedWithoutKeychain({}, PASSCODE);
    expect(await privUnlock(deps(), A, PRIVATE_PASSWORD)).toEqual({ ok: false, reason: "wrongCredential" });
    expect(privStatus(deps(), A)).toMatchObject({ unlocked: false, needsRecoveryCode: false, keychainRefused: true });
  });

  it("the password opens it again once the Keychain answers, and from then on without the earlier secret", async () => {
    await openedWithoutKeychain({}, PASSCODE);
    vault.answers = true;
    expect(privStatus(deps(), A)).toMatchObject({ needsRecoveryCode: false, keychainRefused: false });
    expect(await privUnlock(deps(), A, PRIVATE_PASSWORD)).toMatchObject({ ok: true });
    expect(await titles()).toEqual(["Tajna"]);

    privLock();
    const withoutEarlier = deps({ earlierDeviceSecrets: () => [] });
    expect(privStatus(withoutEarlier, A).needsRecoveryCode).toBe(false);
    expect(await privUnlock(withoutEarlier, A, PRIVATE_PASSWORD)).toMatchObject({ ok: true });
    expect(await titles()).toEqual(["Tajna"]);
  });

  it("the password opens it also when the Keychain refused twice before that", async () => {
    await openedWithoutKeychain({}, PASSCODE);
    vault.answers = true;
    expect(moveGuardToKeychain(dir)).toBe(true);
    vault.answers = false;
    await unlockWithRecovery(dir, code, PASSCODE, { withoutKeychain: true });
    vault.answers = true;
    expect(await privUnlock(deps(), A, PRIVATE_PASSWORD)).toMatchObject({ ok: true });
    expect(await titles()).toEqual(["Tajna"]);
  });

  it("a section set up since then keeps its password when the kit is used once more", async () => {
    await openedWithoutKeychain({}, PASSCODE);
    profile(B);
    await privSetup(deps(), B, { credential: NEXT_PASSWORD, usesAccountPasscode: false, regenerateKit: false });
    privLock();
    const again = await unlockWithRecovery(dir, code, NEXT_PASSCODE, { withoutKeychain: true });
    await privAfterAccountRecovery(deps(), { recoveryCode: code, newPasscode: NEXT_PASSCODE, deviceChanged: again.deviceChanged });
    expect(again.deviceChanged).toBe(false);
    expect(await privUnlock(deps(), B, NEXT_PASSWORD)).toMatchObject({ ok: true });
  });

  it("a wrong password stays wrong, costs one attempt and writes nothing", async () => {
    await openedWithoutKeychain({}, PASSCODE);
    vault.answers = true;
    const before = row();
    expect(await privUnlock(deps(), A, NEXT_PASSWORD)).toEqual({ ok: false, reason: "wrongCredential" });
    expect(row()).toEqual(before);
    expect(await privUnlock(deps(), A, PRIVATE_PASSWORD)).toMatchObject({ ok: true });
  });

  it("the section opens although its new record cannot be written, and the next unlock tries again", async () => {
    await openedWithoutKeychain({}, PASSCODE);
    vault.answers = true;
    const before = row();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const failing = deps({
      runInTransaction: () => {
        throw new Error("disk full");
      },
    });
    expect(await privUnlock(failing, A, PRIVATE_PASSWORD)).toMatchObject({ ok: true, status: { unlocked: true } });
    expect(await titles()).toEqual(["Tajna"]);
    expect(log).toHaveBeenCalledOnce();
    log.mockRestore();
    expect(row()).toEqual(before);
    privLock();
    expect(await privUnlock(deps(), A, PRIVATE_PASSWORD)).toMatchObject({ ok: true });
    expect(row().passWrap).not.toBe(before.passWrap);
  });

  it("a section on the account passcode opens with the previous passcode, and uses the present one from then on", async () => {
    await openedWithoutKeychain({ usesAccountPasscode: true }, NEXT_PASSCODE);
    vault.answers = true;
    expect(await privReopen(deps(), A, byPrevious(PASSCODE, NEXT_PASSCODE))).toMatchObject({ ok: true });
    privLock();
    expect(await privUnlock(deps({ earlierDeviceSecrets: () => [] }), A, NEXT_PASSCODE)).toMatchObject({ ok: true });
    expect(await titles()).toEqual(["Tajna"]);
  });

  it("a passcode removed afterwards becomes the section's own password, and that without the earlier secret", async () => {
    await openedWithoutKeychain({ usesAccountPasscode: true }, PASSCODE);
    vault.answers = true;
    const change = { from: PASSCODE, to: null };
    await setAccountPasscode(dir, PASSCODE, null, dataKey, () => privFollowPasscodeChange(deps(), change));
    hasPasscode = false;
    expect(row().usesAccountPasscode).toBe(false);
    expect(await privUnlock(deps({ earlierDeviceSecrets: () => [] }), A, PASSCODE)).toMatchObject({ ok: true });
    expect(await titles()).toEqual(["Tajna"]);
  });
});

describe("a refused recovery changes nothing", { timeout: 60_000 }, () => {
  it("and names a wrong code, a code of another form, a weak password and a missing code each by itself", async () => {
    await section();
    const before = row();
    expect(await privReopen(deps(), A, byCode(generateRecoveryCode()))).toEqual({ ok: false, reason: "wrongRecoveryCode" });
    expect(await privReopen(deps(), A, byCode("nije kod"))).toEqual({ ok: false, reason: "wrongRecoveryCode" });
    expect(await privReopen(deps(), A, byCode(code, "kratka"))).toEqual({ ok: false, reason: "weakCredential" });
    expect(row()).toEqual(before);
    expect(privStatus(deps(), A).unlocked).toBe(false);

    profile(B);
    expect(await privReopen(deps(), B, byCode(code))).toEqual({ ok: false, reason: "notSetUp" });
    await privSetup(deps(), B, { credential: PRIVATE_PASSWORD, usesAccountPasscode: false, regenerateKit: false });
    privLock();
    expect(await privReopen(deps(), B, byCode(code))).toEqual({ ok: false, reason: "noRecoveryCode" });
  });

  it("and tells an edited record from a wrong code", async () => {
    await section();
    const { kitWrap } = row();
    const parsed = JSON.parse(kitWrap ?? "") as { nonce: string; ciphertext: string };
    const edit = (value: string): void => {
      raw().prepare("UPDATE private_settings SET kit_wrap = ? WHERE profile_id = ?").run(value, A);
    };
    const flipped = Buffer.from(parsed.ciphertext, "base64");
    flipped[0] = (flipped[0] ?? 0) ^ 1;
    for (const value of [JSON.stringify({ ...parsed, ciphertext: flipped.toString("base64") }), "{}", "not json"]) {
      edit(value);
      const before = row();
      expect(await privReopen(deps(), A, byCode(code))).toEqual({ ok: false, reason: "recoveryRecordUnusable" });
      expect(await privReopen(deps(), A, byCode(generateRecoveryCode()))).toEqual({ ok: false, reason: "wrongRecoveryCode" });
      expect(row()).toEqual(before);
      resetPrivStateForTests();
    }
    expect(await privUnlock(deps(), A, PRIVATE_PASSWORD)).toMatchObject({ ok: true });
  });

  it("and never locks in a key that does not open the notes", async () => {
    await section();
    // A record that opens, with the code, to a key that is not the section's: the row alone cannot show it.
    const { wrapPrivDekWithKit, normalizeRecoveryCode, generateSalt } = await import("@nexus/core/auth");
    const salt = generateSalt();
    const wrap = await wrapPrivDekWithKit(new Uint8Array(32), normalizeRecoveryCode(code) ?? "", salt, FAST);
    raw()
      .prepare("UPDATE private_settings SET kit_salt = ?, kit_wrap = ? WHERE profile_id = ?")
      .run(Buffer.from(salt).toString("base64"), JSON.stringify(wrap), A);
    const before = row();
    expect(await privReopen(deps(), A, byCode(code))).toEqual({ ok: false, reason: "recoveryRecordUnusable" });
    expect(row()).toEqual(before);
    expect(await privUnlock(deps(), A, PRIVATE_PASSWORD)).toMatchObject({ ok: true });
  });

  it("and asks for the account's passcode, proved, where the section uses it", async () => {
    await section({ usesAccountPasscode: true });
    const before = row();
    expect(await privReopen(deps(), A, byCode(code, "Pogresan-2026"))).toEqual({ ok: false, reason: "wrongPasscode" });
    expect(row()).toEqual(before);
    expect(await privReopen(deps(), A, byCode(code, PASSCODE))).toMatchObject({ ok: true });
  });

  it("and pays the password's own delay, also for the right code", async () => {
    await section();
    let last;
    for (let attempt = 0; attempt < 12; attempt += 1) {
      last = await privReopen(deps(), A, byCode(generateRecoveryCode()));
      if (!last.ok && last.reason === "throttled") break;
    }
    expect(last).toMatchObject({ ok: false, reason: "throttled" });
    expect(await privReopen(deps(), A, byCode(code))).toMatchObject({ ok: false, reason: "throttled" });
    expect(await privUnlock(deps(), A, PRIVATE_PASSWORD)).toMatchObject({ ok: false, reason: "throttled" });
  });

  it("and the delay starts from the beginning once the right code has opened it", async () => {
    await section();
    const wrong = () => privReopen(deps(), A, byCode(generateRecoveryCode()));
    const refusals = async (): Promise<number> => {
      for (let count = 0; ; count += 1) {
        const answer = await wrong();
        if (!answer.ok && answer.reason === "throttled") return count;
      }
    };
    const free = await refusals();
    resetPrivStateForTests();
    for (let count = 0; count < free - 1; count += 1) await wrong();
    expect(await privReopen(deps(), A, byCode(code))).toMatchObject({ ok: true });
    privLock();
    expect(await refusals()).toBe(free);
  });

  it("and says nothing about the code or the password in an answer, an error or the log", async () => {
    await section();
    const said: string[] = [];
    const spies = (["log", "info", "warn", "error"] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation((...parts: unknown[]) => {
        said.push(parts.map(String).join(" "));
      }),
    );
    try {
      const fail = deps({
        runInTransaction: () => {
          throw new Error("disk full");
        },
      });
      await privReopen(fail, A, byCode(code)).catch((error: unknown) => said.push(String((error as Error).stack)));
      said.push(JSON.stringify(await privReopen(deps(), A, byCode(code))));
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }
    expect(said.join("\n")).toContain("disk full");
    expect(said.join("\n")).not.toContain(code);
    expect(said.join("\n")).not.toContain(NEXT_PASSWORD);
  });
});

describe("the row is the old one or the new one, never anything else", { timeout: 60_000 }, () => {
  async function expectOldState(before: PrivateSettings): Promise<void> {
    expect(row()).toEqual(before);
    expect(privStatus(deps(), A).unlocked).toBe(false);
    expect(await privUnlock(deps(), A, PRIVATE_PASSWORD)).toMatchObject({ ok: true });
    privLock();
    expect(await privReopen(deps(), A, byCode(code))).toMatchObject({ ok: true });
    expect(await titles()).toEqual(["Tajna"]);
  }

  it("when the work stops after the write and before the commit", async () => {
    await section();
    const before = row();
    const stops = deps({
      runInTransaction: (write) =>
        raw().transaction(() => {
          write();
          throw new Error("power cut");
        })(),
    });
    await expect(privReopen(stops, A, byCode(code))).rejects.toThrow("power cut");
    await expectOldState(before);
  });

  it("when what was read back is not what was written", async () => {
    await section();
    const before = row();
    const lies = deps({
      privateSettings: (id) => {
        const store = new PrivateSettingsStore(raw(), id);
        return Object.assign(Object.create(store) as PrivateSettingsStore, {
          replaceWraps: (...args: Parameters<PrivateSettingsStore["replaceWraps"]>) => ({
            ...store.replaceWraps(...args),
            passWrap: "{}",
          }),
        });
      },
    });
    await expect(privReopen(lies, A, byCode(code))).rejects.toThrow(/read back/);
    await expectOldState(before);
  });

  it("when the row changed while the keys were being derived", async () => {
    await section();
    const changes = deps({
      deviceSecret: () => {
        raw().prepare("UPDATE private_settings SET pass_wrap = pass_wrap || ' ' WHERE profile_id = ?").run(A);
        return readDeviceSecret(dir);
      },
    });
    await expect(privReopen(changes, A, byCode(code))).rejects.toThrow(/changed/);
    await expectOldState(row());
  });

  it("when the account is locked meanwhile", async () => {
    await section();
    const before = row();
    await expect(privReopen(deps({ stillThisSession: () => false }), A, byCode(code))).rejects.toThrow(/locked/);
    await expectOldState(before);
  });
});

describe("a changed account passcode reaches the private section", { timeout: 60_000 }, () => {
  const change = (from: string, to: string | null, using = deps()) =>
    setAccountPasscode(dir, from, to, dataKey, () => privFollowPasscodeChange(using, { from, to }));

  it("while the section is locked, and only where it uses that passcode", async () => {
    await section({ usesAccountPasscode: true });
    profile(B);
    // Its own password, which happens to be the same as the passcode.
    await privSetup(deps(), B, { credential: PASSCODE, usesAccountPasscode: false, regenerateKit: false });
    privLock();
    const kit = { salt: row().kitSalt, wrap: row().kitWrap };
    const other = keysOf(row(B));

    await change(PASSCODE, NEXT_PASSCODE);

    expect((await unlockWithPasscode(dir, NEXT_PASSCODE)).dataKeyHex).toBe(dataKey);
    expect(await privUnlock(deps(), A, PASSCODE)).toEqual({ ok: false, reason: "wrongCredential" });
    expect(await privUnlock(deps(), A, NEXT_PASSCODE)).toMatchObject({ ok: true });
    expect(await titles()).toEqual(["Tajna"]);
    expect({ salt: row().kitSalt, wrap: row().kitWrap }).toEqual(kit);
    expect(keysOf(row(B))).toEqual(other);
  });

  it("while the section is open, which stays open", async () => {
    await section({ usesAccountPasscode: true });
    await privUnlock(deps(), A, PASSCODE);
    await change(PASSCODE, NEXT_PASSCODE);
    expect(await titles()).toEqual(["Tajna"]);
    privLock();
    expect(await privUnlock(deps(), A, NEXT_PASSCODE)).toMatchObject({ ok: true });
  });

  it("or neither changes, when the account's own file cannot be written", async () => {
    await section({ usesAccountPasscode: true });
    const before = row();
    const file = readFileSync(join(dir, "keychain.json"), "utf8");
    const follow = await privFollowPasscodeChange(deps(), { from: PASSCODE, to: NEXT_PASSCODE });
    expect(() =>
      follow(() => {
        throw new Error("the disk is full");
      }),
    ).toThrow("the disk is full");
    expect(row()).toEqual(before);
    expect(readFileSync(join(dir, "keychain.json"), "utf8")).toBe(file);
    expect(await privUnlock(deps(), A, PASSCODE)).toMatchObject({ ok: true });
  });

  it("or neither changes, when the commit itself is refused, after the account's own file was written", async () => {
    await section({ usesAccountPasscode: true });
    const before = everything();
    await expect(change(PASSCODE, NEXT_PASSCODE, deps({ runInTransaction: refusedAtCommit }))).rejects.toThrow("FOREIGN KEY");
    expect(everything()).toEqual(before);
    expect(await unlockWithPasscode(dir, PASSCODE)).toMatchObject({ dataKeyHex: dataKey });
    expect(await privUnlock(deps(), A, PASSCODE)).toMatchObject({ ok: true });
  });

  it("or neither changes, when the section's row cannot be written", async () => {
    await section({ usesAccountPasscode: true });
    const before = row();
    const file = readFileSync(join(dir, "keychain.json"), "utf8");
    const broken = deps({
      privateSettings: (id) =>
        Object.assign(Object.create(new PrivateSettingsStore(raw(), id)) as PrivateSettingsStore, {
          get: () => new PrivateSettingsStore(raw(), id).get(),
          replaceWraps: () => {
            throw new Error("read-only");
          },
        }),
    });
    await expect(change(PASSCODE, NEXT_PASSCODE, broken)).rejects.toThrow("read-only");
    await expect(change(PASSCODE, NEXT_PASSCODE, deps({ stillThisSession: () => false }))).rejects.toThrow(/locked/);
    expect(row()).toEqual(before);
    expect(readFileSync(join(dir, "keychain.json"), "utf8")).toBe(file);
    expect((await unlockWithPasscode(dir, PASSCODE)).dataKeyHex).toBe(dataKey);
  });

  it("not at all when the present passcode is wrong", async () => {
    await section({ usesAccountPasscode: true });
    const before = row();
    const companion = vi.fn(async () => (write: () => void) => write());
    await expect(setAccountPasscode(dir, "Pogresan-2026", NEXT_PASSCODE, dataKey, companion)).rejects.toMatchObject({
      reason: "wrongPasscode",
    });
    expect(companion).not.toHaveBeenCalled();
    expect(row()).toEqual(before);
  });

  it("as the section's own password when the account passcode is removed", async () => {
    await section({ usesAccountPasscode: true });
    await change(PASSCODE, null);
    hasPasscode = false;
    expect(row().usesAccountPasscode).toBe(false);
    expect(await privUnlock(deps(), A, PASSCODE)).toMatchObject({ ok: true });
    // A passcode the account gets later is not the section's.
    privLock();
    await setAccountPasscode(dir, null, NEXT_PASSCODE, dataKey);
    hasPasscode = true;
    expect(privStatus(deps(), A).usesAccountPasscode).toBe(false);
    expect(await privUnlock(deps(), A, PASSCODE)).toMatchObject({ ok: true });
  });

  describe("and a section that 3.0.0 left on the previous passcode", () => {
    beforeEach(async () => {
      await section({ usesAccountPasscode: true });
      await setAccountPasscode(dir, PASSCODE, NEXT_PASSCODE, dataKey);
    });

    it("opens with the previous one beside the present one, and uses the present one from then on", async () => {
      expect(await privUnlock(deps(), A, NEXT_PASSCODE)).toEqual({ ok: false, reason: "wrongCredential" });
      expect(await privReopen(deps(), A, byPrevious(PASSCODE, NEXT_PASSCODE))).toMatchObject({ ok: true });
      expect(await titles()).toEqual(["Tajna"]);
      privLock();
      expect(await privUnlock(deps(), A, PASSCODE)).toEqual({ ok: false, reason: "wrongCredential" });
      expect(await privUnlock(deps(), A, NEXT_PASSCODE)).toMatchObject({ ok: true });
    });

    it("stays as it is when either passcode is wrong", async () => {
      const before = row();
      expect(await privReopen(deps(), A, byPrevious("Pogresan-2026", NEXT_PASSCODE))).toEqual({
        ok: false,
        reason: "wrongPreviousPasscode",
      });
      expect(await privReopen(deps(), A, byPrevious(PASSCODE, "Pogresan-2026"))).toEqual({ ok: false, reason: "wrongPasscode" });
      expect(row()).toEqual(before);
    });

    it("makes a wrong previous one pay the password's own delay, which the right one waits for too", async () => {
      let last;
      for (let attempt = 0; attempt < 12; attempt += 1) {
        last = await privReopen(deps(), A, byPrevious("Pogresan-2026", NEXT_PASSCODE));
        if (!last.ok && last.reason === "throttled") break;
      }
      expect(last).toMatchObject({ ok: false, reason: "throttled" });
      expect(await privReopen(deps(), A, byPrevious(PASSCODE, NEXT_PASSCODE))).toMatchObject({ ok: false, reason: "throttled" });
      expect(await privUnlock(deps(), A, PASSCODE)).toMatchObject({ ok: false, reason: "throttled" });
    });

    it("is left alone by the next change, which cannot open it", async () => {
      const before = keysOf(row());
      await change(NEXT_PASSCODE, "Nalog-2026-treci");
      expect(keysOf(row())).toEqual(before);
      expect(await privReopen(deps(), A, byPrevious(PASSCODE, "Nalog-2026-treci"))).toMatchObject({ ok: true });
    });
  });
});

describe("one damaged record", { timeout: 60_000 }, () => {
  async function secondSection(usesAccountPasscode: boolean): Promise<void> {
    profile(B);
    const credential = usesAccountPasscode ? PASSCODE : PRIVATE_PASSWORD;
    await privSetup(deps(), B, { credential, usesAccountPasscode, regenerateKit: false });
    privLock();
    raw().prepare("UPDATE private_settings SET pass_wrap = 'damaged' WHERE profile_id = ?").run(A);
  }

  it("does not stop the account passcode from changing, nor another section from following it", async () => {
    await section({ usesAccountPasscode: true });
    await secondSection(true);
    const damaged = keysOf(row());
    await setAccountPasscode(dir, PASSCODE, NEXT_PASSCODE, dataKey, () =>
      privFollowPasscodeChange(deps(), { from: PASSCODE, to: NEXT_PASSCODE }),
    );
    expect(keysOf(row())).toEqual(damaged);
    expect(await privUnlock(deps(), B, NEXT_PASSCODE)).toMatchObject({ ok: true });
  });

  it("does not stop another section from saying what opens it on another computer", async () => {
    await section();
    await secondSection(false);
    await openedElsewhere();
    expect(privStatus(deps(), B)).toMatchObject({ needsRecoveryCode: true });
    expect(await privReopen(deps(), A, byCode(code))).toMatchObject({ ok: true });
  });
});

describe("a section that is being opened while the account locks", { timeout: 60_000 }, () => {
  it("stays closed, so the account passcode alone never opens it, and its key is wiped", async () => {
    await section();
    await expect(privUnlock(deps({ stillThisSession: () => false }), A, PRIVATE_PASSWORD)).rejects.toThrow("locked");
    expect(privStatus(deps(), A)).toMatchObject({ setUp: true, unlocked: false });
    await expect(privList(deps(), A)).rejects.toThrow("locked");
    expect(keysAreWiped()).toBe(true);
  });

  it("leaves no key behind when the notes can no longer be asked whether it is theirs", async () => {
    await section();
    const closed = deps({
      privateNotes: () => {
        throw new Error("the account is locked");
      },
    });
    await expect(privReopen(closed, A, byCode(code))).rejects.toThrow("locked");
    expect(keysAreWiped()).toBe(true);
  });

  it("leaves no key behind when it was only being set up", async () => {
    await section();
    profile(B);
    const closed = deps({
      deviceSecret: () => {
        throw new Error("the account is locked");
      },
    });
    const input = { credential: PRIVATE_PASSWORD, usesAccountPasscode: false, regenerateKit: false, codeLoss: null };
    await expect(privSetup(closed, B, input)).rejects.toThrow("locked");
    expect(held).toHaveLength(2);
    expect(keysAreWiped()).toBe(true);
  });
});

describe("a section that is locked while it is being opened", { timeout: 60_000 }, () => {
  /** The lock comes while the key is being derived: that is where the device secret is asked for. */
  const lockedMeanwhile = (lock: () => void): PrivDeps =>
    deps({
      deviceSecret: () => {
        lock();
        return readDeviceSecret(dir);
      },
    });
  const minimized = () => privHandleMinimize(deps());

  it.each([
    ["the lock button or its key", privLock],
    ["a minimised window", minimized],
  ])("stays locked, with nothing of its key left: %s", async (_how, lock) => {
    await section();
    expect(await privUnlock(lockedMeanwhile(lock), A, PRIVATE_PASSWORD)).toMatchObject({ ok: true, status: { unlocked: false } });
    await expect(privList(deps(), A)).rejects.toThrow("locked");
    expect(keysAreWiped()).toBe(true);
    expect(await privUnlock(deps(), A, PRIVATE_PASSWORD)).toMatchObject({ ok: true, status: { unlocked: true } });
    expect(await titles()).toEqual(["Tajna"]);
  });

  it("opens all the same when the window is minimised and the section is not to lock then", async () => {
    await section();
    new PrivateSettingsStore(raw(), A).updateLockPrefs(5, false, new Date().toISOString());
    expect(await privUnlock(lockedMeanwhile(minimized), A, PRIVATE_PASSWORD)).toMatchObject({ status: { unlocked: true } });
  });

  it("stays locked after the code as well, and opens with the password that was given with it", async () => {
    await section();
    expect(await privReopen(lockedMeanwhile(privLock), A, byCode(code))).toMatchObject({ ok: true, status: { unlocked: false } });
    expect(keysAreWiped()).toBe(true);
    expect(await privUnlock(deps(), A, NEXT_PASSWORD)).toMatchObject({ ok: true });
    expect(await titles()).toEqual(["Tajna"]);
  });

  it.each([
    ["the lock button or its key", privLock],
    ["a minimised window", minimized],
  ])("stays locked when it was only being set up, and the new code is still handed over: %s", async (_how, lock) => {
    await section();
    await privUnlock(deps(), A, PRIVATE_PASSWORD);
    profile(B);
    const input = { credential: PRIVATE_PASSWORD, usesAccountPasscode: false, regenerateKit: true, codeLoss: "accept" } as const;
    const made = await privSetup(lockedMeanwhile(lock), B, input);
    expect(made).toMatchObject({ ok: true, status: { setUp: true, unlocked: false } });
    const handedOver = (made.ok ? made.recoveryCode : null) ?? "";
    expect(await privUnlock(deps(), B, PRIVATE_PASSWORD)).toMatchObject({ ok: true });
    expect(await privReopen(deps(), B, byCode(handedOver))).toMatchObject({ ok: true });
  });

  it("is not wrapped again under a wiped key, where it opened with a secret from before", async () => {
    await section({ kit: false });
    const first = readDeviceSecret(dir);
    let asked = 0;
    // The first question for the present secret is the unlock's, the second the new wrap's: the lock comes there.
    const moved = deps({
      deviceSecret: () => {
        asked += 1;
        if (asked === 2) privLock();
        return new Uint8Array(first.length).fill(7);
      },
      earlierDeviceSecrets: () => [first],
    });
    expect(await privUnlock(moved, A, PRIVATE_PASSWORD)).toMatchObject({ ok: true, status: { unlocked: false } });
    expect(asked).toBe(2);
    expect(await privUnlock(deps({ ...moved, earlierDeviceSecrets: () => [] }), A, PRIVATE_PASSWORD)).toMatchObject({ ok: true });
    expect(await titles()).toEqual(["Tajna"]);
  });
});

describe("a new recovery code", { timeout: 60_000 }, () => {
  /** What is asked instead of making a new code. An answer that stands in the way changes nothing. */
  async function asked(answer: PrivCodeLossAnswer = null, given = deps()): Promise<string> {
    const before = everything();
    const result = await privRenewCode(given, answer);
    if (result.ok) return "nothing";
    expect(everything()).toEqual(before);
    return result.reason;
  }
  async function renewed(answer: PrivCodeLossAnswer = null, given = deps()): Promise<string> {
    const result = await privRenewCode(given, answer);
    if (!result.ok) throw new Error(`refused: ${result.reason}`);
    return result.recoveryCode;
  }
  /** A second section in the same account, both locked. The first keeps its record of the present code. */
  async function secondSection(): Promise<void> {
    profile(B);
    const input = { credential: NEXT_PASSWORD, usesAccountPasscode: false, regenerateKit: true, codeLoss: { presentCode: code } };
    const made = await privSetup(deps(), B, input);
    if (!made.ok || made.recoveryCode === null) throw new Error("setup failed");
    code = made.recoveryCode;
    privLock();
  }
  const opensWith = async (id: string, recoveryCode: string): Promise<string> => {
    const result = await privReopen(deps(), id, byCode(recoveryCode));
    privLock();
    return result.ok ? "open" : result.reason;
  };

  it("is asked about where a locked section would lose it, and nowhere else", async () => {
    await section();
    expect(await asked()).toBe("privateLocked");
    await privUnlock(deps(), A, PRIVATE_PASSWORD);
    expect(await asked()).toBe("nothing");
    privLock();
    raw().prepare("UPDATE private_settings SET kit_salt = NULL, kit_wrap = NULL").run();
    expect(await asked()).toBe("nothing");
  });

  it("is asked about in other words where only the present code opens the notes, until that code has opened them", async () => {
    await section();
    await openedElsewhere();
    expect(await asked()).toBe("privateNeedsCode");
    await privReopen(deps(), A, byCode(code));
    privLock();
    expect(await asked()).toBe("privateLocked");
  });

  it("is asked about in other words where two profiles have it, because only one section can be open", async () => {
    await section();
    await secondSection();
    expect(await asked()).toBe("privateInSeveralProfiles");
    await privUnlock(deps(), A, PRIVATE_PASSWORD);
    expect(await asked()).toBe("privateInSeveralProfiles");
    privLock();
    await openedElsewhere();
    expect(await asked()).toBe("privateNeedsCode"); // no password opens any of them there
  });

  it("opens every section when the present one is given, and the present one then opens none", async () => {
    await section();
    await secondSection();
    const next = await renewed({ presentCode: code });
    expect(keysAreWiped()).toBe(true);
    for (const id of [A, B]) {
      expect(await opensWith(id, code)).toBe("wrongRecoveryCode");
      expect(await opensWith(id, next)).toBe("open");
    }
    await privReopen(deps(), A, byCode(next));
    expect(await titles()).toEqual(["Tajna"]);
  });

  it.each([
    ["and is marked so", async () => openedElsewhere()],
    [
      "and 3.0.0 has left no mark of it",
      async () => {
        const { passWrap } = row();
        await openedElsewhere();
        raw().prepare("UPDATE private_settings SET pass_wrap = ?").run(passWrap);
      },
    ],
  ])("opens a section that only the present one opens, when that is given, %s", async (_how, moved) => {
    await section();
    await moved();
    const next = await renewed({ presentCode: code });
    expect(await opensWith(A, code)).toBe("wrongRecoveryCode");
    expect(await opensWith(A, next)).toBe("open");
  });

  it("is not made with a wrong present one, one of another form, or one replaced long ago", async () => {
    await section();
    const replaced = code;
    await privUnlock(deps(), A, PRIVATE_PASSWORD);
    code = await renewed();
    privLock();
    for (const presentCode of [generateRecoveryCode(), "nije kod", replaced]) {
      expect(await asked({ presentCode })).toBe("wrongRecoveryCode");
    }
    expect(await opensWith(A, code)).toBe("open");
  });

  it("says that the present one does not open a section left on an earlier one, until the section is open", async () => {
    await section();
    code = await regenerateRecoveryCode(dir, dataKey); // what 3.0.0 did when a second profile was set up
    expect(await asked({ presentCode: code })).toBe("privateOtherCode");
    await privUnlock(deps(), A, PRIVATE_PASSWORD);
    const next = await renewed({ presentCode: code });
    privLock();
    expect(await opensWith(A, next)).toBe("open");
  });

  it("leaves a locked section to its password when that is accepted, and still opens the one that is open", async () => {
    await section();
    await secondSection();
    await privUnlock(deps(), B, NEXT_PASSWORD);
    const next = await renewed("accept");
    privLock();
    expect(await opensWith(A, next)).toBe("noRecoveryCode");
    expect(await opensWith(A, code)).toBe("noRecoveryCode");
    expect(await privUnlock(deps(), A, PRIVATE_PASSWORD)).toMatchObject({ ok: true });
    expect(await titles()).toEqual(["Tajna"]);
    expect(await opensWith(B, next)).toBe("open");
  });

  it("opens the section that was open when it was asked for, even when the section locks meanwhile", async () => {
    await section();
    await privUnlock(deps(), A, PRIVATE_PASSWORD);
    const regenerateRecoveryKit: PrivDeps["regenerateRecoveryKit"] = (companion) =>
      regenerateRecoveryCode(dir, dataKey, (minted) => {
        privLock();
        return companion(minted);
      });
    const next = await renewed(null, deps({ regenerateRecoveryKit }));
    expect(await opensWith(A, code)).toBe("wrongRecoveryCode");
    expect(await privReopen(deps(), A, byCode(next))).toMatchObject({ ok: true });
    expect(await titles()).toEqual(["Tajna"]);
  });

  it("opens a section with the key parameters it was set up with, also when new sections get others", async () => {
    await section();
    const next = await renewed({ presentCode: code }, deps({ kdfParams: () => ({ ...FAST, iterations: 2 }) }));
    expect(await opensWith(A, next)).toBe("open");
  });

  it("does not undo a passcode that was changed while it was being made, of the account or of the section", async () => {
    await section({ usesAccountPasscode: true });
    const change = { from: PASSCODE, to: NEXT_PASSCODE };
    const regenerateRecoveryKit: PrivDeps["regenerateRecoveryKit"] = (companion) =>
      regenerateRecoveryCode(dir, dataKey, async (minted) => {
        await setAccountPasscode(dir, PASSCODE, NEXT_PASSCODE, dataKey, () => privFollowPasscodeChange(deps(), change));
        return companion(minted);
      });
    const next = await renewed({ presentCode: code }, deps({ regenerateRecoveryKit }));
    expect(await unlockWithPasscode(dir, NEXT_PASSCODE)).toMatchObject({ dataKeyHex: dataKey });
    expect(await isRecoveryCodeOf(dir, next, dataKey)).toBe(true);
    expect(await privUnlock(deps(), A, NEXT_PASSCODE)).toMatchObject({ ok: true });
  });

  it("is written for the account and every section or for none, so the present one is still good", async () => {
    await section();
    await secondSection();
    const before = everything();
    const broken = deps({
      privateSettings: (id) => {
        const store = new PrivateSettingsStore(raw(), id);
        if (id === B) {
          store.replaceWraps = () => {
            throw new Error("the disk is full");
          };
        }
        return store;
      },
    });
    await expect(privRenewCode(broken, { presentCode: code })).rejects.toThrow("the disk is full");
    expect(everything()).toEqual(before);
    expect(keysAreWiped()).toBe(true);
  });

  it("is not left behind in the account when the commit itself is refused, after the account's own file was written", async () => {
    await section();
    const before = everything();
    await expect(privRenewCode(deps({ runInTransaction: refusedAtCommit }), { presentCode: code })).rejects.toThrow("FOREIGN KEY");
    expect(everything()).toEqual(before);
    expect(await isRecoveryCodeOf(dir, code, dataKey)).toBe(true);
    expect(await opensWith(A, code)).toBe("open");
  });

  it("is not written once the account has locked, because another one's sections can be open by then", async () => {
    await section();
    const before = everything();
    const locked = deps({ stillThisSession: () => false });
    await expect(privRenewCode(locked, { presentCode: code })).rejects.toThrow("locked");
    expect(everything()).toEqual(before);
    expect(keysAreWiped()).toBe(true);
  });

  describe("made while the section of another profile is set up", () => {
    const setUpB = (codeLoss: PrivCodeLossAnswer, regenerateKit = true) =>
      privSetup(deps(), B, { credential: NEXT_PASSWORD, usesAccountPasscode: false, regenerateKit, codeLoss });
    async function sectionAndProfile(): Promise<void> {
      await section();
      profile(B);
    }

    it("is asked about first, and nothing is set up before the answer", async () => {
      await sectionAndProfile();
      const before = everything();
      expect(await setUpB(null)).toEqual({ ok: false, reason: "privateLocked" });
      expect(await setUpB({ presentCode: generateRecoveryCode() })).toEqual({ ok: false, reason: "wrongRecoveryCode" });
      expect(everything()).toEqual(before);
      expect(keysAreWiped()).toBe(true);
      expect(await setUpB(null, false)).toMatchObject({ ok: true, recoveryCode: null });
    });

    it.each([
      ["when the present one is given", async () => ({ presentCode: code })],
      [
        "when the first section is open",
        async () => {
          await privUnlock(deps(), A, PRIVATE_PASSWORD);
          return null;
        },
      ],
    ])("opens both sections %s", async (_when, answer) => {
      await sectionAndProfile();
      const made = await setUpB(await answer());
      if (!made.ok || made.recoveryCode === null) throw new Error("setup failed");
      privLock();
      for (const id of [A, B]) {
        expect(await opensWith(id, code)).toBe("wrongRecoveryCode");
        expect(await opensWith(id, made.recoveryCode)).toBe("open");
      }
    });

    it("is not written when the new section cannot be", async () => {
      await sectionAndProfile();
      const before = everything();
      const file = join(dir, "keychain.json");
      const present = readFileSync(file, "utf8");
      let meanwhile = "";
      const broken = deps({
        privateSettings: (id) => {
          const store = new PrivateSettingsStore(raw(), id);
          store.create = () => {
            meanwhile = readFileSync(file, "utf8");
            throw new Error("the disk is full");
          };
          return store;
        },
      });
      const input = { credential: NEXT_PASSWORD, usesAccountPasscode: false, regenerateKit: true, codeLoss: { presentCode: code } };
      await expect(privSetup(broken, B, input)).rejects.toThrow("the disk is full");
      expect(everything()).toEqual(before);
      // The file is the last thing written: a crash takes the rows back, and not the file.
      expect(meanwhile).toBe(present);
      expect(keysAreWiped()).toBe(true);
    });

    it("leaves the first section to its password when that is accepted", async () => {
      await sectionAndProfile();
      const made = await setUpB("accept");
      if (!made.ok || made.recoveryCode === null) throw new Error("setup failed");
      privLock();
      expect(await opensWith(A, code)).toBe("noRecoveryCode");
      expect(await opensWith(B, made.recoveryCode)).toBe("open");
      expect(await privUnlock(deps(), A, PRIVATE_PASSWORD)).toMatchObject({ ok: true });
    });
  });
});

describe("isRecoveryCodeOf", { timeout: 60_000 }, () => {
  it("answers for the account's present code only and writes nothing", async () => {
    const account = await createAccount(dir, PASSCODE);
    const file = readFileSync(join(dir, "keychain.json"), "utf8");
    expect(await isRecoveryCodeOf(dir, account.recoveryCode, account.dataKeyHex)).toBe(true);
    expect(await isRecoveryCodeOf(dir, generateRecoveryCode(), account.dataKeyHex)).toBe(false);
    expect(await isRecoveryCodeOf(dir, "nije kod", account.dataKeyHex)).toBe(false);
    // A key chain put in the place of the open account's.
    expect(await isRecoveryCodeOf(dir, account.recoveryCode, "00".repeat(32))).toBe(false);
    expect(readFileSync(join(dir, "keychain.json"), "utf8")).toBe(file);
    writeFileSync(join(dir, "keychain.json"), file.replace(/"recoveryWrap"/, '"other"'));
    await expect(isRecoveryCodeOf(dir, account.recoveryCode, account.dataKeyHex)).rejects.toThrow();
  });
});

describe("the notes of an opened section", { timeout: 60_000 }, () => {
  it("read as they were written", async () => {
    await section();
    await openedElsewhere();
    await privReopen(deps(), A, byCode(code));
    const [note] = await privList(deps(), A);
    if (note === undefined) throw new Error("no note");
    expect(await privRead(deps(), A, note.id)).toMatchObject({ title: "Tajna", plaintext: "tekst", yjsState: "AAA=" });
  });
});
