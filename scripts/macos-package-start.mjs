// Starts the published macOS package on a hosted runner and records what happens.
//
//   node scripts/macos-package-start.mjs <work folder> <part>
//
// The parts are independent, each on a runner of its own:
//   keychain  a copy with another signature meets the Keychain entry of an earlier copy
//   opening   the steps a person takes to open the package, without Apple's developer tools
//   package   the finished-package check (`check-macos-app.mjs`) on the published dmg and on the same files signed again
//   sample    a small app of this check's own: what the packer's signing options do, and how quitting behaves
//   use       one walk through the program: first start, keyboard, pages, files, windows, leaving and coming back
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
  const listeners = [];
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    for (const [method, listener] of listeners) if (message.method === method) listener(message.params);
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
    on: (method, listener) => listeners.push([method, listener]),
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

  // Which programs the image lets change other programs, and the same for Terminal on a Mac where nobody was asked yet.
  const permissions = () => run("bash", ["-c",
    `for db in "/Library/Application Support/com.apple.TCC/TCC.db" "$HOME/Library/Application Support/com.apple.TCC/TCC.db"; do sudo sqlite3 "$db" "select service, client, auth_value from access where service in ('kTCCServiceSystemPolicyAppBundles', 'kTCCServiceSystemPolicyAllFiles') or client = 'com.apple.Terminal'"; done`]).output;
  step("permission to change other programs", {
    before: permissions(),
    reset: run("sudo", ["tccutil", "reset", "All", "com.apple.Terminal"]),
    after: permissions(),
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
  // A control beside them: a change to a notarized program, which macOS refuses to a Terminal without the permission.
  const others = readdirSync("/Applications").filter((name) => /^(Google Chrome|Firefox|Microsoft Edge)\.app$/.test(name));
  const control = join(work, "control.txt");
  writeFileSync(script, [
    ...COMMANDS.map((c) => `echo '> ${c}' >> ${log}; ${c} >> ${log} 2>&1; echo "exit $?" >> ${log}`),
    ...others.map((name) => `echo '> ${name}' >> ${control}; touch "/Applications/${name}/Contents/control.txt" >> ${control} 2>&1; echo "exit $?" >> ${control}`),
  ].join("\n"));
  chmodSync(script, 0o755);
  step("Terminal, started", run("open", ["-a", "Terminal", script], { timeout: 60_000 }));
  for (let i = 0; i < 60 && !(existsSync(log) && (readFileSync(log, "utf8").match(/^exit /gm) ?? []).length === COMMANDS.length); i += 1) await sleep(1000);
  await sleep(6000);
  step("Terminal, the commands", {
    log: existsSync(log) ? readFileSync(log, "utf8") : null,
    control: existsSync(control) ? readFileSync(control, "utf8") : null,
    permissions: permissions(),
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
  step("signed and quarantined, Open Anyway", press("System Settings", "“Nexus” was blocked to protect your Mac."));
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

// --- use -------------------------------------------------------------------------------------------

/** What this check saw go wrong inside the page: exceptions and errors written to its console. */
function pageErrors(client) {
  const seen = [];
  client.on("Runtime.exceptionThrown", (p) => seen.push(p.exceptionDetails.exception?.description ?? p.exceptionDetails.text));
  client.on("Runtime.consoleAPICalled", (p) => {
    if (p.type === "error") seen.push(p.args.map((a) => a.value ?? a.description).join(" ").slice(0, 400));
  });
  client.on("Log.entryAdded", (p) => { if (p.entry.level === "error") seen.push(p.entry.text.slice(0, 400)); });
  return seen;
}

async function usePart() {
  const PASSCODE = "Check-2026-first";
  const PRIVATE = "Check-2026-private";
  let client = null;
  let errors = [];

  /** One step. Whatever goes wrong in it is its result, so the steps after it still run. */
  async function check(name, body) {
    const slug = name.replace(/[^a-z]+/gi, "-").slice(0, 40);
    let value;
    try {
      value = await body();
    } catch (error) {
      value = { failed: String(error?.stack ?? error).slice(0, 800) };
    }
    const dialogs = windows(["Nexus", "CoreServicesUIAgent", "SecurityAgent", "UserNotificationCenter", "universalAccessAuthWarn"])
      .filter?.((w) => (w.parts ?? []).length > 0 && w.process !== "Nexus") ?? [];
    step(name, { value, ...(dialogs.length > 0 ? { dialogs } : {}), picture: picture(slug) });
    return value;
  }
  const js = (body) => call(client, body);
  const front = () => run("osascript", ["-e", 'tell application "System Events" to set frontmost of process "Nexus" to true']).code;
  const keys = (text, modifiers = "command down") =>
    run("osascript", ["-e", `tell application "System Events" to keystroke "${text}" using {${modifiers}}`]).output;
  const clipboard = () => run("pbpaste", []).output;
  const mains = () => running().filter((line) => /Contents\/MacOS\/Nexus( |$)/.test(line)).map((line) => line.slice(0, 160));
  const screenWindows = () =>
    jxa('function run() { try { return JSON.stringify(Application("System Events").processes.byName("Nexus").windows().map((w) => [w.name(), w.size()])); } catch (e) { return String(e); } }');

  async function start(path = APP) {
    run("open", ["-n", path, "--args", `--remote-debugging-port=${PORT}`], { timeout: 20_000 });
    return attach();
  }
  async function attach(seconds = 25) {
    const target = await page(seconds);
    client = target === null ? null : await connect(target);
    if (client === null) return "no page";
    errors = pageErrors(client);
    for (const domain of ["Runtime", "Log", "Page"]) await client.send(`${domain}.enable`);
    await sleep(3000);
    return "attached";
  }
  /** Fills a labelled field with real text input, as typing does. */
  const fill = async (label, text) => {
    const found = await js(`
      const label = [...document.querySelectorAll("label")].find((l) => l.textContent.trim().startsWith(${JSON.stringify(label)}));
      const field = label === undefined ? null : (label.control ?? label.querySelector("input"));
      if (field === null || field === undefined) return "no field";
      field.focus(); return "focused"`);
    if (found === "focused") await client.send("Input.insertText", { text });
    return found;
  };
  const click = (text, tag = "button") => js(`
    const el = [...document.querySelectorAll(${JSON.stringify(tag)})].find((b) => b.textContent.trim() === ${JSON.stringify(text)} && !b.disabled);
    if (el === undefined) return "not found: " + [...document.querySelectorAll("button")].map((b) => b.textContent.trim()).slice(0, 25).join(" | ");
    el.click(); return "clicked"`);
  const openModule = async (id) => {
    const r = await js(`const row = document.querySelector('[data-module-id="${id}"]'); if (row === null) return "no row"; row.click(); return "opened"`);
    await sleep(2500);
    return r;
  };
  const unlockByHand = async () => {
    const filled = await fill("Passcode", PASSCODE);
    const clicked = await click("Unlock");
    await sleep(5000);
    return { filled, clicked, status: (await js("return await window.nexus.getAuthStatus()")).state };
  };

  rmSync(DATA, { recursive: true, force: true });
  step("copy", copyWithItsOwnSignature("use"));

  // --- the first start
  await check("first start", async () => ({ attached: await start(), text: (await bodyText(client)).slice(0, 80) }));
  await check("network mode chosen", async () => {
    const chosen = await js(`
      const radio = document.querySelector('.auth__form input[type="radio"][value="downloads"]');
      radio.click(); await new Promise((r) => setTimeout(r, 300));
      document.querySelector('.auth__form button[type="submit"]').click(); return "submitted"`);
    await sleep(9000);
    return { chosen, mains: mains(), attached: await attach(), text: (await bodyText(client)).slice(0, 300) };
  });
  await check("account created", async () => {
    const fields = [await fill("Account name", "Check"), await fill("Passcode", PASSCODE), await fill("Confirm passcode", PASSCODE)];
    await sleep(500);
    const clicked = await click("Create account");
    await sleep(6000);
    const copied = await click("Copy");
    await sleep(500);
    const shown = await js(`return document.querySelector(".auth__code")?.textContent ?? null`);
    return { fields, clicked, copied, clipboardHoldsTheCode: shown !== null && clipboard() === shown };
  });
  await check("recovery kit confirmed", async () => {
    await js(`document.querySelector(".auth__recovery-kit input[type=checkbox]").click(); return 1`);
    await sleep(500);
    const clicked = await click("Continue");
    await sleep(5000);
    return { clicked, text: (await bodyText(client)).slice(0, 500) };
  });
  await check("app ready", async () => {
    // Whatever the first run still asks is answered by a reload: the account exists and is open.
    await client.send("Page.reload");
    await sleep(6000);
    return { sidebar: await js(`return document.querySelector(".app__sidebar") !== null`), files: await dataFiles(), guard: guardStorage() };
  });
  const PROFILE = "const [p] = await window.nexus.listProfiles(); ";

  // --- the menu bar and the keyboard
  await check("menu bar", async () => {
    front();
    const text = jxa(`function run() {
      const bar = Application("System Events").processes.byName("Nexus").menuBars[0];
      return JSON.stringify(bar.menuBarItems().map((m) => {
        let items = [];
        try { items = m.menus[0].menuItems().map((i) => { let k = ""; try { k = i.attributes.byName("AXMenuItemCmdChar").value() ?? ""; } catch (e) {} return (i.name() ?? "-") + (k ? " [" + k + "]" : "") + (i.enabled() ? "" : " (off)"); }); } catch (e) {}
        return { menu: m.name(), items };
      }));
    }`);
    try { return JSON.parse(text); } catch { return text; }
  });
  await check("a note typed on the keyboard", async () => {
    const opened = await openModule("notes");
    const created = await click("New note");
    await sleep(3000);
    const focused = await js(`const e = document.querySelector(".ProseMirror"); if (e === null) return "no editor"; e.focus(); return "focused"`);
    front();
    await sleep(500);
    type("Written on a Mac");
    await sleep(1500);
    return { opened, created, focused, text: await js(`return document.querySelector(".ProseMirror")?.innerText ?? null`) };
  });
  const editorText = () => js(`return document.querySelector(".ProseMirror")?.innerText ?? null`);
  await check("Cmd+A, Cmd+C", async () => {
    run("bash", ["-c", "printf nothing | pbcopy"]);
    front(); keys("a"); await sleep(400); keys("c"); await sleep(800);
    return { clipboard: clipboard() };
  });
  await check("Cmd+X, Cmd+Z, Cmd+V", async () => {
    front(); keys("a"); await sleep(400); keys("x"); await sleep(800);
    const afterCut = await editorText();
    keys("z"); await sleep(800);
    const afterUndo = await editorText();
    run("bash", ["-c", "printf 'Beleška sa slovima čćžšđ ČĆŽŠĐ' | LC_CTYPE=UTF-8 pbcopy"]);
    keys("a"); await sleep(400); keys("v"); await sleep(1500);
    return { afterCut, afterUndo, afterPaste: await editorText() };
  });
  await check("Cmd+K, Cmd+comma, Cmd+1", async () => {
    const where = () => js(`return { page: document.querySelector(".app__main")?.dataset.page ?? null, dialog: document.querySelector("[role=dialog]")?.innerText?.slice(0, 80) ?? null }`);
    const out = {};
    for (const k of ["k", ",", "1", "2"]) { front(); keys(k); await sleep(2000); out[k] = await where(); key(53); await sleep(700); }
    return out;
  });
  await check("Cmd+R", async () => {
    await js("window.__before = true; return 1");
    front(); keys("r"); await sleep(4000);
    return { reloaded: (await js("return window.__before !== true")), page: await bodyText(client).then((t) => t.slice(0, 80)) };
  });
  await check("Cmd+Option+I", async () => {
    front(); keys("i", "command down, option down"); await sleep(4000);
    const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`, { signal: AbortSignal.timeout(2000) })).json();
    const seen = targets.map((t) => `${t.type}: ${t.url.slice(0, 60)}`);
    keys("i", "command down, option down"); await sleep(1500);
    return seen;
  });

  // --- every page
  await check("every page and tool", async () => {
    await js(`const v = await window.nexus.getModuleVisibility();
      await window.nexus.setModuleVisibility({ ...v, hidden: [], shown: [...new Set([...v.shown, ...v.hidden])] }); return 1`);
    await client.send("Page.reload");
    await sleep(6000);
    errors.length = 0;
    // Longer than one answer may take, so the page keeps the result and this reads it afterwards.
    await js(`window.__walk = null; (async () => {
      const pause = (ms) => new Promise((r) => setTimeout(r, ms));
      const until = async (test, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (test()) return true; await pause(25); } return test(); };
      const pane = document.querySelector(".app__main");
      const shown = (id) => pane.dataset.page === id && pane.getAttribute("aria-busy") !== "true" && pane.querySelector(".app__page-pending") === null;
      const failed = () => document.querySelector(".app__main .app__page-failed") !== null;
      const ids = [...document.querySelectorAll("[data-module-id]")].map((row) => row.getAttribute("data-module-id"));
      const visits = [], tools = [];
      for (const id of ids) {
        document.querySelector('[data-module-id="' + id + '"]')?.click();
        const ok = await until(() => shown(id), 15000);
        await pause(300);
        visits.push([id, ok, failed()]);
      }
      for (const drawer of ["tools", "pro"]) {
        document.querySelector('[data-module-id="' + drawer + '"]')?.click();
        if (!(await until(() => shown(drawer), 15000))) continue;
        const count = document.querySelectorAll(".tool__item").length;
        for (let i = 0; i < count; i += 1) {
          const item = document.querySelectorAll(".tool__item")[i];
          if (item === undefined) break;
          const name = item.textContent.trim();
          item.click();
          const ok = await until(() => { const s = document.querySelector(".tool__surface"); const t = document.querySelector(".tool__surface-title"); return s !== null && s.getAttribute("aria-busy") !== "true" && t !== null && t.textContent.trim() === name; }, 15000);
          tools.push([drawer, name, ok, failed()]);
        }
      }
      window.__walk = { pages: visits.length, badPages: visits.filter((v) => !v[1] || v[2]), tools: tools.length, badTools: tools.filter((t) => !t[2] || t[3]) };
    })(); return 1`);
    let result = null;
    for (let i = 0; i < 90 && result === null; i += 1) { await sleep(3000); result = await js("return window.__walk"); }
    return { result, errors: [...new Set(errors)].slice(0, 30) };
  });

  // --- files and natives
  await check("an attachment with a decomposed name", async () => js(`${PROFILE}
    const note = await window.nexus.createNote(p.id);
    const id = note.id ?? note.noteId;
    const name = "Račun čćžšđ".normalize("NFD") + ".txt";
    const a = await window.nexus.attachNoteFile(p.id, id, name, new TextEncoder().encode("Tekst priloga čćžšđ"));
    window.__note = id; window.__attachment = a.id;
    const list = await window.nexus.listNoteAttachments(p.id, id);
    const read = await window.nexus.readAttachmentText(p.id, "notes", id, a.id);
    return { stored: list.map((x) => [x.fileName, x.fileName === name, x.fileName === name.normalize("NFC")]), read }`));
  await check("the attachment in another program", async () => {
    const opened = await js(`${PROFILE} return await window.nexus.openNoteAttachment(p.id, window.__note, window.__attachment)`);
    await sleep(6000);
    const seen = windows(["TextEdit"]);
    run("killall", ["TextEdit"]);
    return { opened, seen };
  });
  await check("a PDF in its own window", async () => {
    await js(`${PROFILE}
      const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
        "<< /Length 44 >>\\nstream\\nBT /F1 24 Tf 40 100 Td (Page one) Tj ET     \\nendstream", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
      let pdf = "%PDF-1.4\\n"; const at = [];
      objects.forEach((o, i) => { at.push(pdf.length); pdf += (i + 1) + " 0 obj\\n" + o + "\\nendobj\\n"; });
      const x = pdf.length;
      pdf += "xref\\n0 6\\n0000000000 65535 f \\n" + at.map((n) => String(n).padStart(10, "0") + " 00000 n \\n").join("") + "trailer << /Size 6 /Root 1 0 R >>\\nstartxref\\n" + x + "\\n%%EOF";
      const a = await window.nexus.attachNoteFile(p.id, window.__note, "Primer.pdf", new TextEncoder().encode(pdf));
      void window.nexus.previewAttachment(p.id, "notes", window.__note, a.id); return 1`);
    await sleep(6000);
    const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`, { signal: AbortSignal.timeout(2000) })).json();
    return { targets: targets.map((t) => `${t.type}: ${t.url.slice(0, 60)}`), windows: screenWindows() };
  });
  await check("a picture", async () => js(`${PROFILE}
    const bytes = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEUlEQVQImWPYouH2H4QZYAwASrgIhe0ap8UAAAAASUVORK5CYII="), (c) => c.charCodeAt(0));
    const view = await window.nexus.modules.gallery.importImage({ profileId: p.id, fileName: "slika.png", title: "Slika", notes: "", tags: [], bytes });
    return view.personal.map((i) => [i.title, i.width, i.height])`));
  await check("search without diacritics", async () => js(`${PROFILE}
    const r = await window.nexus.searchQuery(p.id, "beleska", 10); return JSON.stringify(r).slice(0, 600)`));
  await check("the private section", async () => {
    const setUp = await js(`${PROFILE} const r = await window.nexus.privSetup(p.id, ${JSON.stringify(PRIVATE)}, false, false); return { ok: r.ok, reason: r.reason }`);
    const written = await js(`${PROFILE} await window.nexus.privWrite(p.id, null, { title: "Tajna čćž", yjsState: "AAA=", plaintext: "tajni tekst", attachments: [] });
      const open = await window.nexus.privList(p.id); await window.nexus.privLock();
      let locked; try { locked = await window.nexus.privList(p.id); } catch (e) { locked = "refused"; }
      const again = await window.nexus.privUnlock(p.id, ${JSON.stringify(PRIVATE)});
      return { open: open.map((n) => n.title), locked, unlockedAgain: again.ok, after: (await window.nexus.privList(p.id)).map((n) => n.title) }`);
    return { setUp, written };
  });
  await check("the model runtime", async () => {
    await js(`${PROFILE} window.__probe = null; window.nexus.modules.assistant.probe({ profileId: p.id }).then((r) => { window.__probe = r; }, (e) => { window.__probe = { failed: String(e) }; }); return 1`);
    let r = null;
    for (let i = 0; i < 20 && r === null; i += 1) { await sleep(3000); r = await js("return window.__probe"); }
    return r === null ? "no answer in a minute" : { failed: r.failed, hardware: r.hardware, unavailable: r.unavailable, recommendations: r.recommendations?.length };
  });
  await check("the catalogue of packs", async () => {
    await js(`window.__catalogue = null; window.nexus.packsCatalogue(true).then((r) => { window.__catalogue = r; }, (e) => { window.__catalogue = { failed: String(e) }; }); return 1`);
    let r = null;
    for (let i = 0; i < 20 && r === null; i += 1) { await sleep(3000); r = await js("return window.__catalogue === null ? null : JSON.stringify(window.__catalogue).slice(0, 3000)"); }
    return r;
  });
  await check("the update check", async () => {
    await js(`window.__update = null; window.nexus.checkForUpdates().then((r) => { window.__update = r; }, (e) => { window.__update = { failed: String(e) }; }); return 1`);
    let r = null;
    for (let i = 0; i < 20 && r === null; i += 1) { await sleep(3000); r = await js("return window.__update"); }
    return r;
  });
  await check("the microphone", async () => {
    await js(`${PROFILE} await window.nexus.modules.recorder.beginCapture({ profileId: p.id }); window.__mic = null;
      navigator.mediaDevices.getUserMedia({ audio: true }).then((s) => { window.__mic = "granted, " + s.getAudioTracks().length; s.getTracks().forEach((t) => t.stop()); }, (e) => { window.__mic = e.name + ": " + e.message; }); return 1`);
    await sleep(6000);
    return { result: await js("return window.__mic"), windows: windows().filter((w) => !["Finder", "Dock", "Nexus"].includes(w.process)) };
  });
  await check("a timer that ends", async () => {
    await js(`${PROFILE} await window.nexus.modules.timers.createCountdown({ profileId: p.id, name: "Kratko", durationSeconds: 3 }); return 1`);
    await sleep(7000);
    return windows().filter((w) => !["Finder", "Dock", "Nexus"].includes(w.process));
  });

  // --- the system's file dialogs
  /** Answers the open dialog with a path, the way Cmd+Shift+G does. */
  async function dialogPath(path) {
    await sleep(3000);
    const before = picture("file-dialog");
    front(); keys("g", "command down, shift down"); await sleep(1500);
    type(path); await sleep(800); key(36); await sleep(1500); key(36); await sleep(3000);
    return before;
  }
  await check("an export through the save dialog", async () => {
    const folder = join(homedir(), "Izvoz čćžšđ sa razmakom");
    mkdirSync(folder, { recursive: true });
    await js(`${PROFILE} window.__export = null; window.nexus.exportData(p.id, null).then((r) => { window.__export = r; }, (e) => { window.__export = { failed: String(e) }; }); return 1`);
    await sleep(3000);
    const dialog = picture("save-dialog");
    // The dialog's own suggestion and folder are kept: the default place is part of what is checked.
    key(36);
    await sleep(6000);
    const answer = await js("return window.__export");
    return { dialog, answer };
  });
  await check("a backup into a folder with a space and čćžšđ", async () => {
    const folder = join(homedir(), "Rezerva-check");
    mkdirSync(folder, { recursive: true });
    await js(`${PROFILE} window.__folder = null; window.nexus.pickBackupFolder(p.id).then((r) => { window.__folder = r; }, (e) => { window.__folder = { failed: String(e) }; }); return 1`);
    const dialog = await dialogPath(folder);
    const picked = await js("return window.__folder");
    const run1 = await js(`${PROFILE} try { await window.nexus.setBackupPassphrase(p.id, "Check-2026-backup"); return await window.nexus.runBackupNow(p.id); } catch (e) { return { failed: String(e) }; }`);
    return { dialog, picked, run: run1, written: readdirSync(folder) };
  });

  // --- the window
  await check("the window", async () => {
    const out = { before: await js("return await window.nexus.windowState()") };
    await js(`await window.nexus.windowView("fullscreen-toggle"); return 1`); await sleep(3000);
    out.fullScreen = await js("return await window.nexus.windowState()"); out.picture = picture("full-screen");
    await js(`await window.nexus.windowView("fullscreen-toggle"); return 1`); await sleep(3000);
    await js("await window.nexus.windowMinimize(); return 1"); await sleep(2000);
    out.minimized = screenWindows();
    run("open", [APP]); await sleep(2500);
    out.afterDock = await js("return await window.nexus.windowState()");
    return out;
  });

  // --- leaving and coming back
  await check("Cmd+Q while an account is open", async () => {
    const state = (await js("return await window.nexus.getAuthStatus()")).state;
    front(); keys("q");
    const after = [];
    for (const wait of [1000, 4000, 5000]) { await sleep(wait); after.push({ mains: mains().length, windows: screenWindows() }); }
    return { state, after };
  });
  await check("opened again after that", async () => {
    const before = mains().length;
    run("open", [APP]);
    await sleep(4000);
    const attached = await attach(10);
    const out = { before, mains: mains().length, attached, windows: screenWindows() };
    if (attached === "attached") out.status = await js("return await window.nexus.getAuthStatus()");
    if (attached === "attached") out.text = (await bodyText(client)).slice(0, 200);
    return out;
  });
  await check("a second Cmd+Q", async () => { front(); keys("q"); await sleep(6000); return { mains: mains() }; });
  await stop();

  await check("a new start, the passcode typed", async () => {
    const attached = await start();
    const unlocked = await unlockByHand();
    return { attached, unlocked, notes: await js(`${PROFILE} return (await window.nexus.listNotes(p.id, {})).map((n) => n.title)`) };
  });
  await check("the window closed with its own button", async () => {
    await js(`${PROFILE} await window.nexus.modules.timers.createCountdown({ profileId: p.id, name: "Posle zatvaranja", durationSeconds: 12 }); return 1`);
    void js("await window.nexus.windowClose(); return 1");
    await sleep(5000);
    const closed = { mains: mains().length, windows: screenWindows() };
    await sleep(14_000);
    return { closed, whenTheTimerEnds: { mains: mains().length, windows: windows(["Nexus", "NotificationCenter"]) } };
  });
  await check("the window opened again from the Dock", async () => {
    run("open", [APP]);
    await sleep(4000);
    const attached = await attach(10);
    return { attached, mains: mains().length, status: attached === "attached" ? await js("return await window.nexus.getAuthStatus()") : null };
  });
  await check("restart for another network mode", async () => {
    const set = await js(`return await window.nexus.setNetworkMode("offline")`);
    void js("await window.nexus.relaunchApp(); return 1");
    const after = [];
    for (const wait of [2000, 5000, 6000]) { await sleep(wait); after.push({ mains: mains(), windows: screenWindows() }); }
    return { set, after };
  });
  await stop();

  // --- other places
  await check("from a folder with a space and čćžšđ", async () => {
    const folder = join(homedir(), "Moji programi čćžšđ");
    mkdirSync(folder, { recursive: true });
    const copied = run("ditto", [APP, join(folder, "Nexus.app")]).code;
    const attached = await start(join(folder, "Nexus.app"));
    return { copied, attached, unlocked: await unlockByHand(), mains: mains() };
  });
  await stop();
  await check("from a read-only disk image", async () => {
    const image = join(work, "signed.dmg");
    const made = run("hdiutil", ["create", "-srcfolder", APP, "-volname", "Nexus copy", "-format", "UDZO", image], { timeout: 600_000 }).code;
    const at = join(work, "signed-volume");
    const mounted = run("hdiutil", ["attach", image, "-nobrowse", "-readonly", "-mountpoint", at]).code;
    const attached = await start(join(at, "Nexus.app"));
    const out = { made, mounted, attached, unlocked: await unlockByHand(), mains: mains() };
    await stop();
    run("hdiutil", ["detach", at, "-force"]);
    return out;
  });
  step("program's own files at the end", await dataFiles());
}

// --- package ---------------------------------------------------------------------------------------

const PACKER = "26.18.0";
const ELECTRON = "44.12.1";

/** The packer and what it brings along, in a folder of its own. Nothing in it runs at install time. */
function packer() {
  const at = join(work, "packer");
  mkdirSync(at, { recursive: true });
  writeFileSync(join(at, "package.json"), JSON.stringify({ name: "packer", private: true }));
  const installed = run("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund", `electron-builder@${PACKER}`], { cwd: at, timeout: 600_000 });
  return { at, installed: installed.code === 0 ? 0 : installed.output.slice(-1500) };
}

async function packagePart() {
  /** The same files in a dmg of their own, signed by `sign`. */
  async function image(name, sign) {
    const folder = join(work, name);
    mkdirSync(folder, { recursive: true });
    const app = join(folder, "Nexus.app");
    const copied = run("ditto", [join(volume, "Nexus.app"), app]).code;
    const signed = await sign(app);
    const file = join(work, `${name}.dmg`);
    const made = run("hdiutil", ["create", "-srcfolder", folder, "-volname", name, "-format", "UDZO", file], { timeout: 600_000 }).code;
    step(`${name}: the dmg`, { copied, signed, made });
    return file;
  }
  function check(name, file) {
    rmSync(DATA, { recursive: true, force: true });
    // Each copy has a signature of its own, so the keychain entry of the one before would stop it at a question.
    run("security", ["delete-generic-password", "-s", "Nexus Safe Storage"]);
    const r = run("node", ["scripts/check-macos-app.mjs", "--dmg", file, "--report", join(reportDir, name)], { timeout: 900_000 });
    step(`${name}: the check`, { code: r.code, output: r.output.slice(-3000) });
  }

  // An image is attached only once, and this script has it attached since its start.
  run("hdiutil", ["detach", volume, "-force"]);
  check("published", dmg);
  step("mount again", run("hdiutil", ["attach", dmg, "-nobrowse", "-readonly", "-mountpoint", volume]).code);
  check("signed by codesign", await image("signed by codesign", (app) => run("codesign", ["--force", "--deep", "--sign", "-", app]).code));

  // What `identity: "-"` does: the packer's own signing library over the same files, with the packer's options.
  const { at, installed } = packer();
  step("the packer", installed);
  check("signed by the packer", await image("signed by the packer", (app) => {
    const script = join(at, "sign.mjs");
    writeFileSync(script, `
      import { createRequire } from "node:module";
      const { signAsync } = createRequire(import.meta.url)("@electron/osx-sign");
      const entitlements = "node_modules/app-builder-lib/templates/entitlements.mac.plist";
      await signAsync({ app: process.argv[2], identity: "-", identityValidation: false, platform: "darwin", type: "distribution", version: "${ELECTRON}",
        optionsForFile: () => ({ hardenedRuntime: false, entitlements }) });`);
    const r = run("node", [script, app], { cwd: at, timeout: 600_000 });
    return r.code === 0 ? 0 : r.output.slice(-1500);
  }));

  // The earlier macOS packages were built with the same settings.
  for (const version of ["2.0.0", "2.0.3", "2.1.1", "2.5.0"]) {
    const file = join(work, `${version}.dmg`);
    const got = run("curl", ["-fsSL", "--retry", "3", "-o", file, `https://github.com/lukastojiljkovic/Nexus/releases/download/v${version}/Nexus-${version}-arm64.dmg`], { timeout: 600_000 }).code;
    const at = join(work, `volume-${version}`);
    const mounted = run("hdiutil", ["attach", file, "-nobrowse", "-readonly", "-mountpoint", at]).code;
    const verified = run("codesign", ["--verify", "--deep", "--strict", join(at, "Nexus.app")]);
    step(`${version}: the signature`, { got, mounted, code: verified.code, output: verified.output.slice(0, 300) });
    run("hdiutil", ["detach", at, "-force"]);
    rmSync(file, { force: true });
  }
}

// --- sample ------------------------------------------------------------------------------------------

async function samplePart() {
  const { at, installed } = packer();
  step("the packer", installed);
  const source = join(work, "sample");
  mkdirSync(source, { recursive: true });
  writeFileSync(join(source, "package.json"), JSON.stringify({ name: "window-sample", version: "1.0.0", description: "Window sample", author: "check", main: "main.js", devDependencies: { electron: ELECTRON } }));
  writeFileSync(join(source, "child.js"), `
    const os = require("node:os");
    let system = null; try { system = process.getSystemMemoryInfo(); } catch (e) { system = String(e); }
    process.parentPort.postMessage({ free: os.freemem(), total: os.totalmem(), system });`);
  // A frameless window whose close is put off once for unfinished work, beside a second plain window. The way it
  // leaves, and its menu, come from the command line.
  writeFileSync(join(source, "main.js"), `
    const { app, BrowserWindow, Menu, utilityProcess } = require("electron");
    const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
    const option = (name) => (process.argv.find((a) => a.startsWith("--" + name + "=")) ?? "").split("=")[1];
    const log = (what) => fs.appendFileSync(option("log"), JSON.stringify({ at: Date.now(), pid: process.pid, what }) + "\\n");
    let main;
    function open() {
      main = new BrowserWindow({ width: 700, height: 400, frame: false, title: "main", webPreferences: { sandbox: true } });
      let closing = false;
      main.on("close", (event) => {
        log("close");
        if (closing) return;
        closing = true; event.preventDefault();
        setTimeout(() => { if (!main.isDestroyed()) main.close(); }, 700);
      });
      main.on("closed", () => { log("closed"); if (option("leave") === "with-the-main-window") app.quit(); });
      main.on("page-title-updated", (event, title) => { if (title === "relaunch") { log("relaunch"); app.relaunch(); app.quit(); } });
      main.loadURL("data:text/html,<title>main</title><textarea id=t>text</textarea>");
    }
    app.whenReady().then(() => {
      log("ready");
      if (option("menu") === "none") Menu.setApplicationMenu(null);
      if (option("menu") === "own") Menu.setApplicationMenu(Menu.buildFromTemplate([
        { role: "appMenu" },
        { role: "editMenu" },
        { label: "View", submenu: [{ role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { type: "separator" }, { role: "togglefullscreen" }] },
        { role: "windowMenu" },
      ]));
      open();
      if (option("second") === "yes") new BrowserWindow({ width: 300, height: 200, title: "second" }).loadURL("data:text/html,<title>second</title>second");
      const child = utilityProcess.fork(path.join(__dirname, "child.js"));
      child.on("message", (m) => { log({ memory: { main: { free: os.freemem(), total: os.totalmem(), system: process.getSystemMemoryInfo() }, child: m } }); child.kill(); });
    });
    app.on("window-all-closed", () => { log("window-all-closed"); if (option("leave") !== "stay") app.quit(); });
    app.on("activate", () => { log("activate"); if (BrowserWindow.getAllWindows().length === 0) open(); });
    app.on("before-quit", () => log("before-quit"));
    app.on("will-quit", () => log("will-quit"));`);

  const fuses = { runAsNode: false, enableNodeOptionsEnvironmentVariable: false, enableNodeCliInspectArguments: false, enableCookieEncryption: true, enableEmbeddedAsarIntegrityValidation: true, onlyLoadAppFromAsar: true, grantFileProtocolExtraPrivileges: true };
  /** Packs the sample with one signing option and answers the app out of the finished dmg. */
  function pack(name, identity, extra = {}) {
    const config = join(work, `${name}.json`);
    writeFileSync(config, JSON.stringify({
      appId: "org.example.window-sample", productName: "Window Sample", electronVersion: ELECTRON, npmRebuild: false,
      directories: { output: join(work, `out-${name}`) }, files: ["main.js", "child.js", "package.json"], asar: true,
      electronFuses: { ...fuses, ...extra },
      mac: { target: ["dmg"], identity, hardenedRuntime: false, gatekeeperAssess: false },
    }));
    const built = run("node", [join(at, "node_modules/electron-builder/cli.js"), "--mac", "--arm64", "--publish", "never", "--projectDir", source, "--config", config], { cwd: at, timeout: 600_000 });
    const image = readdirSync(join(work, `out-${name}`)).find((f) => f.endsWith(".dmg"));
    const mount = join(work, `mount-${name}`), app = join(work, `app-${name}`, "Window Sample.app");
    mkdirSync(join(work, `app-${name}`), { recursive: true });
    run("hdiutil", ["attach", join(work, `out-${name}`, image ?? "none"), "-nobrowse", "-readonly", "-mountpoint", mount]);
    run("ditto", [join(mount, "Window Sample.app"), app]);
    run("hdiutil", ["detach", mount, "-force"]);
    step(`packed with ${name}`, {
      built: built.code, log: built.output.split("\n").filter((l) => /sign|fuse|identity/i.test(l)).slice(-6),
      verified: run("codesign", ["--verify", "--deep", "--strict", app]),
      signature: run("codesign", ["-dv", app]).output.split("\n").filter((l) => /^(Identifier|CodeDirectory|Signature|TeamIdentifier)/.test(l)),
    });
    return app;
  }
  pack("no identity", null);
  pack("a signature reset with the fuses", null, { resetAdHocDarwinSignature: true });
  const app = pack("the ad-hoc identity", "-");

  const mine = () => run("pgrep", ["-f", `${app}/Contents/MacOS/Window Sample`]).output.split("\n").filter(Boolean);
  const menu = () => jxa(`function run() {
    try { return JSON.stringify(Application("System Events").processes.byName("Window Sample").menuBars[0].menuBarItems().map((m) => [m.name(), (() => { try { return m.menus[0].menuItems().map((i) => i.name()); } catch (e) { return []; } })()])); } catch (e) { return String(e); }
  }`);
  const front = () => run("osascript", ["-e", 'tell application "System Events" to set frontmost of process "Window Sample" to true']).code;
  const keys = (text, modifiers = "command down") => run("osascript", ["-e", `tell application "System Events" to keystroke "${text}" using {${modifiers}}`]).output;
  async function scene(name, options, act) {
    const log = join(work, `${name.replace(/[^a-z]+/gi, "-")}.jsonl`);
    run("open", ["-n", app, "--args", `--log=${log}`, `--remote-debugging-port=${PORT}`, ...options], { timeout: 20_000 });
    await sleep(6000);
    const started = mine();
    let result;
    try { result = await act({ started }); } catch (error) { result = String(error); }
    await sleep(7000);
    step(name, { result, started, left: mine(), picture: picture(name.replace(/[^a-z]+/gi, "-").slice(0, 40)), log: existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l)).map((l) => [l.pid, l.what]) : null });
    run("pkill", ["-9", "-f", `${app}/Contents/`]);
    await sleep(1500);
  }
  const target = async (title) => {
    const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`, { signal: AbortSignal.timeout(2000) })).json();
    return connect(list.find((t) => t.type === "page" && t.title === title));
  };
  const cmdQ = async () => { front(); keys("q"); };
  const closeMain = async () => { const c = await target("main"); void c.evaluate("window.close()"); };
  const restart = async () => { const c = await target("main"); void c.evaluate("document.title = 'relaunch'"); };

  await scene("stays without windows, Cmd+Q", ["--leave=stay", "--menu=none"], cmdQ);
  await scene("stays without windows, relaunch", ["--leave=stay", "--menu=none"], restart);
  for (const second of ["no", "yes"]) {
    await scene(`leaves with the main window, second window ${second}, Cmd+Q`, ["--leave=with-the-main-window", "--menu=own", `--second=${second}`], cmdQ);
    await scene(`leaves with the main window, second window ${second}, closed`, ["--leave=with-the-main-window", "--menu=own", `--second=${second}`], closeMain);
    await scene(`leaves with the main window, second window ${second}, relaunch`, ["--leave=with-the-main-window", "--menu=own", `--second=${second}`], restart);
  }
  await scene("no menu set", ["--leave=with-the-main-window", "--menu=none"], async () => menu());
  await scene("a menu of its own", ["--leave=with-the-main-window", "--menu=own"], async () => {
    const c = await target("main");
    const seen = { menu: menu() };
    run("bash", ["-c", "printf nothing | pbcopy"]);
    front(); await c.evaluate("window.before = true; document.querySelector('#t').focus()");
    keys("a"); await sleep(400); keys("c"); await sleep(600);
    seen.copied = run("pbpaste", []).output;
    keys("r"); await sleep(1500); seen.reloaded = (await c.evaluate("window.before")) !== true;
    keys("i", "command down, option down"); await sleep(2000);
    const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`, { signal: AbortSignal.timeout(2000) })).json();
    seen.developerTools = list.filter((t) => t.url.startsWith("devtools:")).length;
    return seen;
  });
  step("memory as the system tells it", { vmStat: run("vm_stat", []).output, pressure: run("memory_pressure", ["-Q"]).output });
}

const parts = { keychain: keychainPart, opening: openingPart, package: packagePart, sample: samplePart, use: usePart };
if (parts[part] === undefined) throw new Error(`unknown part: ${part}`);
await parts[part]();
await stop();
step("unmount", run("hdiutil", ["detach", volume, "-force"]).code);
