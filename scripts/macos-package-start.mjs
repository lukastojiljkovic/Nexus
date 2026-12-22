// Starts the published macOS package on a hosted runner and records what happens.
//
//   node scripts/macos-package-start.mjs <work folder> <part>
//
// The parts are independent, each on a runner of its own:
//   keychain  a copy with another signature meets the Keychain entry of an earlier copy
//   opening   the steps a person takes to open the package, without Apple's developer tools
//
// Everything worth reading afterwards goes to `<work folder>/report`: `report.json`, one PNG of the whole
// screen per step. No dependencies: Node's own `fetch` and `WebSocket` are enough to talk to
// Chromium's debugging port.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const PACKAGE = {
  url: "https://github.com/lukastojiljkovic/Nexus/releases/download/v3.0.0/Nexus-3.0.0-arm64.dmg",
  sha256: "ead6e7ac838f6dd46689b0530b1391c802936714d7a27eb0df15f5ef34034242",
};
const PORT = 9333;
/** The longest wait for one answer of the program, so that a program that hangs is a result and not a stuck job. */
const LIMIT = 15_000;
const APP = "/Applications/Nexus.app";
const DATA = join(homedir(), "Library/Application Support/Nexus");

const work = resolve(process.argv[2] ?? "macos-package");
const part = process.argv[3];
const reportDir = join(work, "report");
mkdirSync(reportDir, { recursive: true });

const report = { steps: [] };

/** Records one step and prints it, so the log reads in the order things happened. */
function step(name, value) {
  report.steps.push({ name, value });
  writeFileSync(join(reportDir, "report.json"), JSON.stringify(report, null, 2));
  console.log(`\n## ${name}\n${typeof value === "string" ? value : JSON.stringify(value, null, 2)}`);
  return value;
}

/** Runs a command to its end. A non-zero code is a result here, never an exception. */
function run(command, args, options = {}) {
  const r = spawnSync(command, args, { encoding: "utf8", timeout: 120_000, maxBuffer: 64 << 20, ...options });
  return {
    code: r.status ?? r.signal ?? String(r.error),
    output: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim(),
  };
}

let pictures = 0;
/** A picture of the whole screen: system dialogs are in it, which a page capture would miss. */
function picture(name) {
  pictures += 1;
  const file = `${String(pictures).padStart(2, "0")}-${name}.png`;
  const r = run("screencapture", ["-x", join(reportDir, file)]);
  return r.code === 0 ? file : r.output;
}

async function sha256(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

/** The page's debugging target, or null when no window answers in time. */
async function page(seconds) {
  for (let i = 0; i < seconds * 2; i += 1) {
    try {
      const answer = await fetch(`http://127.0.0.1:${PORT}/json/list`, { signal: AbortSignal.timeout(2000) });
      const targets = await answer.json();
      const target = targets.find((t) => t.type === "page" && t.url.endsWith("index.html"));
      if (target !== undefined) return target;
    } catch {
      // Nothing listens yet, or the program is up and does not answer.
    }
    await sleep(500);
  }
  return null;
}

/** A minimal client for the debugging protocol: one socket, one promise per call. */
async function connect(target) {
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  const opened = await Promise.race([
    new Promise((ok) => {
      socket.addEventListener("open", () => ok(true), { once: true });
      socket.addEventListener("error", () => ok(false), { once: true });
    }),
    sleep(LIMIT, false, { ref: false }),
  ]);
  if (!opened) return null;
  let id = 0;
  const waiting = new Map();
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    waiting.get(message.id)?.(message);
    waiting.delete(message.id);
  });
  const send = (method, params = {}) =>
    Promise.race([
      new Promise((ok) => {
        id += 1;
        waiting.set(id, ok);
        socket.send(JSON.stringify({ id, method, params }));
      }),
      sleep(LIMIT, { error: { message: `no answer in ${LIMIT} ms` } }, { ref: false }),
    ]);
  return {
    send,
    async evaluate(expression) {
      const { result, error } = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (error) return { error: error.message };
      return result.exceptionDetails ? { error: result.exceptionDetails.exception?.description } : result.result.value;
    },
    close: () => socket.close(),
  };
}

const running = () => run("pgrep", ["-lf", "Nexus.app/Contents"]).output.split("\n").filter(Boolean);

async function stop() {
  run("pkill", ["-9", "-f", "Nexus.app/Contents"]);
  for (let i = 0; i < 20 && running().length > 0; i += 1) await sleep(250);
}

async function describe(target) {
  const client = await connect(target);
  if (client === null) return { error: "the debugging socket did not open" };
  await sleep(2500);
  const seen = {
    title: await client.evaluate("document.title"),
    text: await client.evaluate("document.body.innerText.slice(0, 1200)"),
    userAgent: await client.evaluate("navigator.userAgent"),
  };
  client.close();
  return seen;
}

const quarantine = () =>
  run("xattr", ["-r", "-w", "com.apple.quarantine", `0081;${Math.floor(Date.now() / 1000).toString(16)};Safari;7A3F0C52-0000-4000-8000-000000000000`, APP]);

// --- System dialogs ------------------------------------------------------------------------------

const jxa = (script, args = [], timeout = 60_000) =>
  run("osascript", ["-l", "JavaScript", "-e", script, ...args], { timeout }).output;

/** Every window on the screen that is not the program's own page: its texts, fields and buttons, as assistive tools see them. */
function windows(only = []) {
  const answer = jxa(`
    const READ = ["AXStaticText", "AXButton", "AXTextField", "AXSecureTextField", "AXCheckBox", "AXTextArea", "AXLink"];
    function run(argv) {
      const out = [];
      for (const p of Application("System Events").processes()) {
        let name = "", list = [];
        try { name = p.name(); if (argv.length > 0 && !argv.includes(name)) continue; list = p.windows(); } catch (e) { continue; }
        for (const w of list) {
          const seen = { process: name, title: "", parts: [] };
          try { seen.title = w.name(); } catch (e) {}
          if (argv.length === 0 && ["Finder", "Dock", "Nexus"].includes(name)) { out.push(seen); continue; }
          let all = [];
          try { all = w.entireContents(); } catch (e) { seen.error = String(e); }
          for (const el of all.slice(0, 600)) {
            try {
              const role = el.role();
              if (!READ.includes(role)) continue;
              seen.parts.push([role.slice(2), el.name() ?? "", String(el.value() ?? "")].filter((v) => v !== "").join(": "));
            } catch (e) {}
          }
          out.push(seen);
        }
      }
      return JSON.stringify(out);
    }`, only);
  try {
    return JSON.parse(answer);
  } catch {
    return answer;
  }
}

/** Presses a button by its name, first as assistive tools do, then with a real click on its middle. */
function press(process, button) {
  return jxa(`
    ObjC.import("CoreGraphics");
    function find(process, button) {
      const p = Application("System Events").processes.byName(process);
      for (const w of p.windows()) {
        for (const el of w.entireContents()) {
          try { if (el.role() === "AXButton" && el.name() === button) return el; } catch (e) {}
        }
      }
      return null;
    }
    function run([process, button]) {
      let el = null;
      try { el = find(process, button); } catch (e) { return "no such process: " + e; }
      if (el === null) return "no such button";
      const [x, y] = el.position(), [w, h] = el.size();
      try { el.click(); } catch (e) {}
      delay(1.5);
      try { if (find(process, button) === null) return "pressed"; } catch (e) { return "pressed"; }
      const at = $.CGPointMake(x + w / 2, y + h / 2);
      for (const kind of [$.kCGEventMouseMoved, $.kCGEventLeftMouseDown, $.kCGEventLeftMouseUp]) {
        $.CGEventPost($.kCGHIDEventTap, $.CGEventCreateMouseEvent($(), kind, at, $.kCGMouseButtonLeft));
        delay(0.2);
      }
      delay(1.5);
      try { return find(process, button) === null ? "clicked" : "still there"; } catch (e) { return "clicked"; }
    }`, [process, button]);
}

const type = (text) => run("osascript", ["-e", "on run argv", "-e", 'tell application "System Events" to keystroke (item 1 of argv)', "-e", "end run", text]);
const key = (code) => run("osascript", ["-e", `tell application "System Events" to key code ${code}`]);

// --- The program ---------------------------------------------------------------------------------

/** Opens the app as a double click does and attaches to its page. The client is null when no page answers. */
async function openApp(seconds = 25) {
  run("open", ["-n", APP, "--args", `--remote-debugging-port=${PORT}`], { timeout: 20_000 });
  const target = await page(seconds);
  return target === null ? null : connect(target);
}

const call = (client, expression) => client.evaluate(`(async () => { ${expression} })()`);
const bodyText = (client) => client.evaluate("document.body.innerText.slice(0, 1500)");

const install = () => {
  rmSync(APP, { recursive: true, force: true });
  return run("ditto", [join(volume, "Nexus.app"), APP]).code;
};
const signAgain = () => run("codesign", ["--force", "--deep", "--sign", "-", APP]).code;

/** A copy whose signature differs from every other copy's, as the next version's would. */
function copyWithItsOwnSignature(name) {
  const installed = install();
  writeFileSync(join(APP, "Contents/Resources/copy.txt"), name);
  const signed = signAgain();
  const hash = /^CDHash=(.*)$/m.exec(run("codesign", ["-dvvv", APP]).output)?.[1];
  return { installed, signed, hash };
}

/** The program's own files, without Chromium's caches: size and hash, to see what a step changed. */
async function dataFiles() {
  const out = {};
  const walk = async (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!/cache|storage|blob_storage|crashpad|shared_proto|webrtc/i.test(entry.name)) await walk(path);
      } else if (entry.isFile() && /\.(json|db|key|guard|bin)$|guard|keychain/i.test(entry.name)) {
        out[relative(DATA, path)] = `${statSync(path).size} ${(await sha256(path)).slice(0, 16)}`;
      }
    }
  };
  if (existsSync(DATA)) await walk(DATA);
  return out;
}

/** Where each account keeps the secret that belongs to this computer: the field's name, never its value. */
function guardStorage() {
  const found = run("find", [DATA, "-name", "keychain.json"]).output.split("\n").filter(Boolean);
  return found.map((path) => {
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    return { file: relative(DATA, path), version: parsed.version, storage: parsed.guard?.storage };
  });
}

// --- The machine and the package ---------------------------------------------------------------

step("machine", {
  system: run("sw_vers", []).output,
  arch: run("uname", ["-m"]).output,
  integrityProtection: run("csrutil", ["status"]).output,
  gatekeeper: run("spctl", ["--status"]).output,
});
// The system's own "quit unexpectedly" window would cover the dialogs this check reads.
run("defaults", ["write", "com.apple.CrashReporter", "DialogType", "none"]);

const dmg = join(work, "Nexus.dmg");
step("download", run("curl", ["-fsSL", "--retry", "3", "-o", dmg, PACKAGE.url], { timeout: 600_000 }).code);
const got = step("sha256", await sha256(dmg));
if (got !== PACKAGE.sha256) throw new Error(`the package's hash is ${got}, expected ${PACKAGE.sha256}`);
const volume = join(work, "volume");
step("mount", run("hdiutil", ["attach", dmg, "-nobrowse", "-readonly", "-mountpoint", volume]).code);

// --- keychain --------------------------------------------------------------------------------------

async function keychainPart() {
  const ENTRY = "Nexus Safe Storage";
  const PASSWORD = "check-keychain";
  const PASSCODE = "Check-2026-first";
  const NEXT_PASSCODE = "Check-2026-second";
  const LIST = "Written by the first copy";

  // A keychain of this check's own, because its password must be known to answer the question with it.
  const keychain = join(work, "check.keychain-db");
  step("own keychain", [
    run("security", ["create-keychain", "-p", PASSWORD, keychain]),
    run("security", ["set-keychain-settings", keychain]),
    run("security", ["list-keychains", "-d", "user", "-s", keychain]),
    run("security", ["default-keychain", "-d", "user", "-s", keychain]),
    run("security", ["unlock-keychain", "-p", PASSWORD, keychain]),
  ].map((r) => r.code));

  /** The entry's dates and names. The secret in it is never asked for. */
  const entry = () => {
    const found = run("security", ["find-generic-password", "-s", ENTRY, keychain]);
    if (found.code !== 0) return null;
    return found.output.split("\n").filter((line) => /"(cdat|mdat|acct)"/.test(line)).map((line) => line.trim());
  };
  const question = () => windows().filter((w) => !["Finder", "Dock", "Nexus"].includes(w.process));

  /** Answers every question that comes, up to a limit, and says how many came. */
  async function answer(how, limit = 6) {
    const answers = [];
    for (let i = 0; i < limit; i += 1) {
      await sleep(3000);
      const open = question();
      if (open.length === 0) break;
      if (i === 0) picture("question");
      answers.push({ asked: open, answered: await how(open[0].process) });
    }
    return answers;
  }
  const deny = (process) => press(process, "Deny");
  const allow = (button, password) => (process) => {
    type(password);
    return press(process, button);
  };

  const status = (client) => call(client, "return await window.nexus.getAuthStatus()");
  const unlock = (client, passcode) =>
    call(client, `const r = await window.nexus.unlockWithPasscode(${JSON.stringify(passcode)}); return r.ok ? "ok" : r`);
  const lists = (client) =>
    call(client, "const [p] = await window.nexus.listProfiles(); return (await window.nexus.listTaskLists(p.id)).map((l) => l.name)");

  async function session(name, how, inside) {
    const client = await openApp();
    if (client === null) return step(name, { page: null, windows: windows(), picture: picture("no-page") });
    const answers = how === null ? question() : await answer(how);
    const result = {
      answers,
      status: await status(client),
      text: await bodyText(client),
      picture: picture(name.replace(/[^a-z]+/gi, "-").slice(0, 40)),
      ...(inside ? await inside(client) : {}),
      entry: entry(),
      guard: guardStorage(),
      files: await dataFiles(),
    };
    client.close();
    await sleep(1000);
    await stop();
    return step(name, result);
  }

  rmSync(DATA, { recursive: true, force: true });
  step("first copy", copyWithItsOwnSignature("first"));
  let code = "";
  await session("first copy, an account and one list", null, async (client) => {
    const mode = await call(client, 'return await window.nexus.setNetworkMode("offline")');
    const made = await call(client, `return await window.nexus.createAccount("Check", ${JSON.stringify(PASSCODE)})`);
    code = made.recoveryCode ?? "";
    const list = await call(client,
      `const [p] = await window.nexus.listProfiles(); await window.nexus.createTaskList(p.id, ${JSON.stringify(LIST)}, null); return "ok"`);
    return { mode, account: made.ok, recoveryCodeLength: code.length, list, lists: await lists(client) };
  });
  await session("first copy, started again", null, async (client) => ({
    unlock: await unlock(client, PASSCODE), lists: await lists(client),
  }));

  step("second copy", copyWithItsOwnSignature("second"));
  await session("second copy, denied", deny, async (client) => ({
    unlock: await unlock(client, PASSCODE), after: await answer(deny),
  }));
  await session("second copy, a wrong password", async (process) => {
    const first = allow("Allow", "not-the-password")(process);
    await sleep(2000);
    return { first, then: question(), escape: key(53).code };
  }, async (client) => ({ unlock: await unlock(client, PASSCODE), after: await answer(deny) }));
  await session("second copy, allowed once", allow("Allow", PASSWORD), async (client) => ({
    unlock: await unlock(client, PASSCODE), lists: await lists(client),
  }));
  await session("second copy, always allowed", allow("Always Allow", PASSWORD), async (client) => ({
    unlock: await unlock(client, PASSCODE), lists: await lists(client),
  }));
  await session("second copy, after always allowed", null, async (client) => ({
    unlock: await unlock(client, PASSCODE), lists: await lists(client),
  }));

  step("third copy", copyWithItsOwnSignature("third"));
  await session("third copy, denied and recovered with the code", deny, async (client) => ({
    recovered: await call(client,
      `const r = await window.nexus.unlockWithRecovery(${JSON.stringify(code)}, ${JSON.stringify(NEXT_PASSCODE)}); return r.ok ? "ok" : r`),
    after: await answer(deny),
    lists: await lists(client),
  }));
  await session("third copy, always allowed after the recovery", allow("Always Allow", PASSWORD), async (client) => ({
    unlock: await unlock(client, NEXT_PASSCODE), lists: await lists(client),
  }));

  // A computer where the entry is gone: a reset keychain, or a profile copied without it.
  step("entry deleted", run("security", ["delete-generic-password", "-s", ENTRY, keychain]).code);
  await session("no entry", null, async (client) => ({ unlock: await unlock(client, NEXT_PASSCODE), lists: await lists(client) }));

  // The program was opened once and never set up, then replaced by another version.
  rmSync(DATA, { recursive: true, force: true });
  step("fourth copy", copyWithItsOwnSignature("fourth"));
  await session("fourth copy, no account yet, denied", deny, async (client) => {
    await call(client, 'return await window.nexus.setNetworkMode("offline")');
    await client.send("Page.reload");
    await sleep(4000);
    const form = { text: await bodyText(client), picture: picture("create-form-after-denial") };
    const made = await call(client, `return await window.nexus.createAccount("Check", ${JSON.stringify(PASSCODE)})`);
    return { form, account: made.ok ?? made };
  });
}

// --- opening ---------------------------------------------------------------------------------------

async function openingPart() {
  const quarantined = () => {
    const installed = install();
    return { installed, attribute: quarantine().code, seen: run("xattr", ["-p", "com.apple.quarantine", APP]).output };
  };
  async function tryToOpen(name) {
    const opened = run("open", [APP, "--args", `--remote-debugging-port=${PORT}`], { timeout: 15_000 });
    const target = await page(12);
    return step(name, {
      open: opened,
      window: target === null ? null : await describe(target),
      windows: target === null ? windows() : [],
      picture: picture(name.replace(/[^a-z]+/gi, "-").slice(0, 40)),
    });
  }
  async function privacySettings(name) {
    run("open", ["x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Security"], { timeout: 20_000 });
    await sleep(7000);
    const seen = windows(["System Settings"]).flatMap((w) => w.parts ?? []);
    return step(name, {
      aboutTheApp: seen.filter((line) => /Nexus|Open Anyway|blocked/i.test(line)),
      parts: seen.length,
      picture: picture(name.replace(/[^a-z]+/gi, "-").slice(0, 40)),
    });
  }

  // As on a Mac that has never had Xcode or the command line tools.
  step("developer tools", {
    before: run("xcode-select", ["-p"]),
    moved: run("bash", ["-c",
      'sudo mkdir -p /opt/aside && for p in /Applications/Xcode*.app /Library/Developer/CommandLineTools; do [ -e "$p" ] && sudo mv "$p" /opt/aside/; done; sudo rm -f /var/db/xcode_select_link; ls /opt/aside']),
    after: run("xcode-select", ["-p"]),
    allocate: run("bash", ["-c", "/usr/bin/xcrun --find codesign_allocate"]),
  });

  step("as downloaded", quarantined());
  await tryToOpen("as downloaded, opened");
  step("as downloaded, dialog closed", [press("CoreServicesUIAgent", "Cancel"), press("CoreServicesUIAgent", "Done")]);
  await privacySettings("as downloaded, Privacy & Security");
  run("killall", ["System Settings"]);
  await stop();

  // In Terminal itself, so macOS judges the commands as it judges a person's.
  const COMMANDS = [
    "codesign --force --deep --sign - /Applications/Nexus.app",
    "xattr -dr com.apple.quarantine /Applications/Nexus.app",
    "open /Applications/Nexus.app",
  ];
  const log = join(work, "terminal.txt");
  const script = join(work, "commands.command");
  writeFileSync(script, COMMANDS.map((c) => `echo '> ${c}' >> ${log}; ${c} >> ${log} 2>&1; echo "exit $?" >> ${log}`).join("\n"));
  chmodSync(script, 0o755);
  step("Terminal, started", run("open", ["-a", "Terminal", script], { timeout: 60_000 }));
  for (let i = 0; i < 60 && !(existsSync(log) && (readFileSync(log, "utf8").match(/^exit /gm) ?? []).length === COMMANDS.length); i += 1) await sleep(1000);
  await sleep(6000);
  step("Terminal, the commands", {
    log: existsSync(log) ? readFileSync(log, "utf8") : null,
    processes: running().map((line) => line.slice(0, 120)),
    windows: windows(),
    picture: picture("terminal-commands"),
  });
  step("Terminal, the signature after them", {
    verify: run("codesign", ["--verify", "--deep", "--strict", APP]).code,
    attribute: run("xattr", ["-p", "com.apple.quarantine", APP]),
  });
  await stop();
  await tryToOpen("after the commands, opened again");
  await stop();
  run("killall", ["Terminal"]);

  // The same files with a valid signature and still quarantined: what the "Open Anyway" button is for.
  rmSync(DATA, { recursive: true, force: true });
  step("signed and quarantined", { installed: install(), signed: signAgain(), attribute: quarantine().code });
  await tryToOpen("signed and quarantined, opened");
  step("signed and quarantined, dialog closed", press("CoreServicesUIAgent", "Done"));
  await privacySettings("signed and quarantined, Privacy & Security");
  step("signed and quarantined, Open Anyway", press("System Settings", "Open Anyway"));
  await sleep(4000);
  step("signed and quarantined, the next question", { windows: windows(), picture: picture("open-anyway-question") });
  const PASSWORD = "check-account";
  step("known account password", run("sudo", ["sysadminctl", "-resetPasswordFor", "runner", "-newPassword", PASSWORD]).code);
  step("signed and quarantined, Open Anyway again", press("CoreServicesUIAgent", "Open Anyway"));
  await sleep(4000);
  step("signed and quarantined, the password question", { windows: windows(), picture: picture("open-anyway-password") });
  type(PASSWORD);
  key(36);
  await sleep(10_000);
  step("signed and quarantined, in the end", {
    processes: running().map((line) => line.slice(0, 200)),
    windows: windows(),
    picture: picture("open-anyway-end"),
  });
}

const parts = { keychain: keychainPart, opening: openingPart };
if (parts[part] === undefined) throw new Error(`unknown part: ${part}`);
await parts[part]();
await stop();
step("unmount", run("hdiutil", ["detach", volume, "-force"]).code);
