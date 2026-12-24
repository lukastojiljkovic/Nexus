import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Where `main/index.ts` calls the parts of the recovery that have tests of their own. That file opens a database and
 * creates windows when it is loaded, so it is read here as text (see `shared/ipcCoverage.test.ts`): each of these calls
 * can be left out or turned round without any other test noticing, and private notes would then stay shut.
 */
const source = readFileSync(fileURLToPath(new URL("./index.ts", import.meta.url)), "utf8")
  .replaceAll("\r\n", "\n")
  .replace(/^\s*\/\/.*\n/gm, "");

/** One function, or one handler, on a single line. */
function part(start: string): string {
  const at = source.indexOf(start);
  if (at === -1 || source.indexOf(start, at + 1) !== -1) throw new Error(`"${start}" does not stand there exactly once`);
  const indent = /^ */.exec(source.slice(source.lastIndexOf("\n", at) + 1))?.[0] ?? "";
  const end = source.indexOf(`\n${indent}}`, at);
  return source.slice(at, end).replace(/\s+/g, " ");
}

describe("the recovery in the running program", () => {
  it("puts a Mac's secret back into the Keychain at every unlock, before anything can stop it", () => {
    expect(part("function startUnlockedServices(")).toMatch(/^function startUnlockedServices\(\): void \{ moveGuardToKeychain\(activeAccountDir\(\)\);/);
  });

  it("settles the private sections after the recovery kit, once the database is open", () => {
    const body = part("async function handleAuthRecover(");
    expect(body).toContain("unlockWithRecovery( activeAccountDir(), recoveryCode, newPasscode, { withoutKeychain }, )");
    expect(body).toMatch(
      /openEncrypted\(dataKeyHex\);.*\} await privAfterAccountRecovery\(privDeps\(\), \{ recoveryCode, newPasscode, deviceChanged \}\);/,
    );
  });

  it("lets the private sections follow a changed passcode", () => {
    expect(part("async function handleAuthChangePasscode(")).toContain(
      "() => privFollowPasscodeChange(privDeps(), { from: currentPasscode, to: nextPasscode })",
    );
  });

  it("passes the answer about private notes on as it was given, and asks where there is none", () => {
    expect(part("ipcMain.handle(IpcChannel.authRegenerateRecovery,")).toContain(
      "return handleAuthRegenerateRecovery(asPrivCodeLossAnswer(asRecord(payload).codeLoss));",
    );
    expect(part("async function handleAuthRegenerateRecovery(")).toContain("return await privRenewCode(privDeps(), codeLoss);");
    expect(part("ipcMain.handle(IpcChannel.privSetup,")).toMatch(
      /const codeLoss = asPrivCodeLossAnswer\(body\.codeLoss\);.* regenerateKit, codeLoss, \}\);/,
    );
    expect(part("function asPrivCodeLossAnswer(")).toContain('if (value === null || value === "accept") return value;');
  });

  it("writes a new code for the account together with the private sections", () => {
    expect(part("function privDeps(")).toContain(
      "regenerateRecoveryCode( activeAccountDir(), requireUnlockedDataKeyHex(), companion, )",
    );
  });

  it("has the private sections' new keys on the disk when it has the account's", () => {
    expect(part("function privDeps(")).toContain("runInTransaction: (write) => commitToDisk(requireDb().raw, write),");
  });

  it("notices that the account was locked while a private section was at work", () => {
    const body = part("function privDeps(");
    expect(body).toMatch(/^function privDeps\(\): PrivDeps \{ const session = requireDb\(\);/);
    expect(body).toContain("stillThisSession: () => db === session,");
  });
});
