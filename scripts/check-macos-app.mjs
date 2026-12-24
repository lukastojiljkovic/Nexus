// Checks the finished macOS package before anything is published.
//
//   node scripts/check-macos-app.mjs --dmg <dmg, or the folder with the one dmg> --report <folder>
//
// It takes the app out of the dmg the way a person does and asks this of it:
//   signature  `codesign --verify --deep --strict` accepts the app
//   start      the app opens and draws its first screen
//   copy       "Copy" puts the recovery code on the clipboard or says that it failed, and text copied in Private leaves it again
//   quit       it ends when its window is closed, and on Cmd+Q
//   restart    its own restart leaves one new copy, with the account closed
//   menu       its menu bar offers no reload and no developer tools, and their shortcuts do nothing
//   scanner    a picture with two lines of print gives these two lines
//   keychain   a refused Keychain question is named as that, with a new start and without deleting the account
//
// The first two are both needed. A hosted runner lets a page run whose bytes do not match the signature, so an app that a Mac calls
// damaged starts there; only the signature says that it is broken. And a valid signature says nothing about whether the
// program works.
//
// It starts the real program with the real data folder of the user it runs as, so it refuses to run where that folder
// or its Keychain entry already exists. No dependencies: Node's `fetch` and `WebSocket` are enough for Chromium's debugging port.

import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const PORT = 9333;
/** The longest wait for one answer of the program, so that a program that hangs is a finding and not a stuck job. */
const LIMIT = 15_000;
const DATA = join(homedir(), "Library/Application Support/Nexus");
/** The Keychain entry Chromium keeps the program's own key in. */
const ENTRY = "Nexus Safe Storage";
const PASSCODE = "Check-2026-first";
/** The published pack with the scanner's language models. */
const MODELS = "tessdata-fast";
const PRINTED = ["Text read on a Mac", "Second line 2026"];

// --- What the check decides, without a Mac -------------------------------------------------------

/** The verdict over all parts. A part that never answered is a failure: a check that did not run proves nothing. */
export function outcome(results, parts) {
  const lines = parts.map((part) => {
    const result = results.find((r) => r.part === part);
    if (result === undefined) return `FAILED  ${part}: did not run`;
    return result.problems.length === 0 ? `ok      ${part}` : `FAILED  ${part}: ${result.problems.join("; ")}`;
  });
  return { code: lines.length > 0 && lines.every((line) => line.startsWith("ok")) ? 0 : 1, lines };
}

/** The one dmg among a folder's names. Several would leave all but one unchecked. */
export function theOnlyDmg(names) {
  const found = names.filter((name) => name.endsWith(".dmg"));
  if (found.length !== 1) throw new Error(`expected one dmg, found ${found.length}: ${found.join(", ")}`);
  return found[0];
}

/** The program's own process ids in `ps -axo pid=,command=`, without its helpers and without other copies. */
export function mainProcesses(list, app) {
  const program = `${app}/Contents/MacOS/${basename(app, ".app")}`;
  return list.split("\n").flatMap((line) => {
    const [, pid, command] = /^\s*(\d+)\s+(.*)$/.exec(line) ?? [];
    return command === program || command?.startsWith(`${program} `) ? [Number(pid)] : [];
  });
}

/** Whether a restart is over: one copy runs, and it is not one that ran before. */
export function restarted(before, now) {
  return now.length === 1 && !before.includes(now[0]);
}

/** The menu items a person must not have in front of an open account. */
export function unwantedItems(names) {
  return names.filter((name) => /reload|developer tools/i.test(name));
}

// --- The Mac ---------------------------------------------------------------------------------------

/** Runs a command to its end. A non-zero code is a result here, never an exception. */
function run(command, args, options = {}) {
  const r = spawnSync(command, args, { encoding: "utf8", timeout: 120_000, maxBuffer: 64 << 20, ...options });
  return { code: r.status ?? r.signal ?? String(r.error), output: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim() };
}

function must(command, args, options) {
  const r = run(command, args, options);
  if (r.code !== 0) throw new Error(`${command} ${args.join(" ")}: ${r.code}\n${r.output}`);
  return r.output;
}

/** The system's clipboard, past the program. */
const clipboard = {
  read: () => must("pbpaste", []),
  write: (text) => must("pbcopy", [], { input: text }),
};

/** Presses "Deny" in every Keychain question that comes. Answers how many came; the program waits until they are answered. */
async function denyKeychain() {
  const script = `function run() {
    const agent = Application("System Events").processes.whose({ name: "SecurityAgent" })();
    for (const w of agent.flatMap((p) => p.windows())) for (const e of w.entireContents()) {
      if (e.role() === "AXButton" && e.name() === "Deny") { e.click(); return "pressed"; }
    }
    return "no question";
  }`;
  let count = 0;
  for (let quiet = 0; quiet < (count === 0 ? 20 : 3); quiet += 1) {
    await sleep(2000);
    // The window can go while it is read; the next look settles it.
    if (run("osascript", ["-l", "JavaScript", "-e", script]).output !== "pressed") continue;
    count += 1;
    quiet = -1;
  }
  return count;
}

/** The names of all items in the program's menu bar. */
function menuItems(program) {
  const script = `function run([pid]) {
    const [p] = Application("System Events").processes.whose({ unixId: Number(pid) })();
    return JSON.stringify(p.menuBars[0].menuBarItems().flatMap((m) => m.menus().flatMap((menu) => menu.menuItems().map((i) => i.name()))));
  }`;
  return JSON.parse(must("osascript", ["-l", "JavaScript", "-e", script, String(program.pids()[0])])).filter((name) => name !== null);
}

/** A value as source text for the page, with no character that could end the script or a line of it. */
export function literal(value) {
  return JSON.stringify(value).replace(/[<>\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/** Opens the program and its account, which the first use creates. */
async function openAccount(program) {
  await program.open();
  const refused = await program.page(`
    const { accounts } = await window.nexus.getAuthStatus();
    if (accounts.length === 0) await window.nexus.setNetworkMode("offline");
    const answer = accounts.length === 0
      ? await window.nexus.createAccount("Check", ${literal(PASSCODE)})
      : await window.nexus.unlockWithPasscode(${literal(PASSCODE)});
    return answer.ok ? null : answer.reason`);
  if (refused !== null) throw new Error(`the account did not open: ${refused}`);
}

/** Closes the program's window with its own button's call. The page may go before it answers. */
function closeWindow(program) {
  return program.page("void window.nexus.windowClose()").catch(() => {});
}

/** The dmg's app, copied into a folder of its own as dragging it out of the window does. */
function takeOut(dmg, work) {
  const volume = join(work, "volume");
  must("hdiutil", ["attach", dmg, "-nobrowse", "-readonly", "-mountpoint", volume]);
  try {
    const apps = readdirSync(volume).filter((name) => name.endsWith(".app"));
    if (apps.length !== 1) throw new Error(`expected one app in the dmg, found ${apps.length}`);
    const app = join(work, apps[0]);
    must("ditto", [join(volume, apps[0]), app]);
    return app;
  } finally {
    run("hdiutil", ["detach", volume, "-force"]);
  }
}

/** The app under check: starting it, talking to its page, ending it. */
export class Program {
  constructor(app) {
    this.app = app;
    this.client = null;
  }

  pids() {
    return mainProcesses(run("ps", ["-axo", "pid=,command="]).output, this.app);
  }

  async ended(seconds) {
    for (let i = 0; i < seconds * 2; i += 1) {
      if (this.pids().length === 0) return true;
      await sleep(500);
    }
    return this.pids().length === 0;
  }

  /** Opens the app through LaunchServices, as a double click does. */
  launch() {
    must("open", ["-n", this.app, "--args", `--remote-debugging-port=${PORT}`]);
  }

  /** Opens the app and attaches to its window's page. */
  async open() {
    this.launch();
    return this.attach();
  }

  async attach(seconds = 40) {
    this.client?.close();
    this.client = null;
    for (let i = 0; i < seconds * 2 && this.client === null; i += 1) {
      const target = (await targets()).find((t) => t.type === "page" && t.url.endsWith("index.html"));
      if (target === undefined) await sleep(500);
      else this.client = await connect(target);
    }
    if (this.client === null) throw new Error("no window of the program answered");
    await this.bridge();
  }

  /**
   * Waits until the program's own page is in the window, with its bridge `window.nexus`. The debugging port lists the window under
   * the address it is going to while the empty first page is still in it, and that one answers questions too.
   */
  async bridge(seconds = 30) {
    if (await this.until("window.nexus !== undefined && window.leaving === undefined", seconds)) return;
    throw new Error(`the program's page has no window.nexus after ${seconds} seconds, it is ${await this.page("return location.href")}`);
  }

  /** Runs a function body in the window's page and answers what it returns. */
  page(body) {
    return this.client.evaluate(`(async () => { ${body} })()`);
  }

  /** Brings the program to the front; a page without the focus may not write to the clipboard. */
  front() {
    must("osascript", ["-e", `tell application "System Events" to set frontmost of (first process whose unix id is ${this.pids()[0]}) to true`]);
  }

  /** Presses keys as the keyboard does, with the program in front. */
  press(key, modifiers) {
    this.front();
    must("osascript", ["-e", `tell application "System Events" to keystroke "${key}" using {${modifiers}}`]);
  }

  /** Presses the mouse on the middle of an element, given as a page expression, as a person does. */
  async pressOn(element) {
    this.front();
    const [x, y] = await this.page(`
      const it = ${element};
      it.scrollIntoView({ block: "center" });
      await new Promise((ok) => setTimeout(ok, 500));
      const { left, top, width, height } = it.getBoundingClientRect();
      return [left + width / 2, top + height / 2]`);
    for (const type of ["mousePressed", "mouseReleased"]) await this.client.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
  }

  /** Types a text into a field, given as a page expression. */
  async type(field, text) {
    await this.page(`${field}.focus()`);
    await this.client.send("Input.insertText", { text });
  }

  /** Loads the page again, for what it reads only when it starts: an account opened from here, for one. */
  async reload() {
    await this.page("window.leaving = true"); // the old page goes on answering until the new one is there
    await this.client.send("Page.reload");
    await this.bridge();
    await sleep(3000);
  }

  /** Opens a module from the sidebar and waits for something in it. */
  async show(module, selector) {
    const row = `document.querySelector('[data-module-id="${module}"]')`;
    if (!(await this.until(`${row} !== null`))) throw new Error(`the sidebar has no "${module}"`);
    await this.page(`${row}.click()`);
    if (!(await this.until(`document.querySelector(${literal(selector)}) !== null`))) throw new Error(`"${module}" does not show ${selector}`);
  }

  /** Waits until a page expression is true. Answers whether it became true. */
  async until(expression, seconds = 20) {
    // By the clock: a page that hangs costs every question its whole limit.
    const end = Date.now() + seconds * 1000;
    do {
      if ((await this.page(`return Boolean(${expression})`).catch(() => false)) === true) return true;
      await sleep(500);
    } while (Date.now() < end);
    return false;
  }

  /** Ends every process of this app at once, for the next part. Only this app's: the pattern is its own folder. */
  async kill() {
    this.client?.close();
    this.client = null;
    // More than once: what waits for the program's end to start it again may have done so just before it was ended itself.
    for (let i = 0; i < 10; i += 1) {
      run("pkill", ["-9", "-f", `${this.app}/Contents/`]);
      await sleep(1000);
      if (this.pids().length === 0) return;
    }
    throw new Error("the program could not be ended");
  }
}

async function targets() {
  try {
    return await (await fetch(`http://127.0.0.1:${PORT}/json/list`, { signal: AbortSignal.timeout(2000) })).json();
  } catch {
    return []; // nothing listens yet, or the program is up and does not answer
  }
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
  // Without this a question to a program that has ended would leave nothing for Node to wait for, and the check would stop in its middle.
  const gone = { error: { message: "the program is gone" } };
  let closed = false;
  socket.addEventListener("close", () => {
    closed = true;
    for (const answer of waiting.values()) answer(gone);
    waiting.clear();
  });
  const send = async (method, params) => {
    const { result, error } = await Promise.race([
      new Promise((ok) => {
        if (closed) return ok(gone);
        id += 1;
        waiting.set(id, ok);
        socket.send(JSON.stringify({ id, method, params }));
      }),
      sleep(LIMIT, { error: { message: `no answer in ${LIMIT} ms` } }, { ref: false }),
    ]);
    if (error) throw new Error(error.message);
    return result;
  };
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    const answer = waiting.get(message.id);
    if (typeof answer === "function") answer(message);
    waiting.delete(message.id);
  });
  return {
    close: () => socket.close(),
    send,
    async evaluate(expression) {
      const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? "the page threw");
      return result.result.value;
    },
  };
}

// --- The parts -------------------------------------------------------------------------------------

/** Each part answers its problems; an empty list is a pass. */
export const PARTS = {
  signature({ app }) {
    const verified = run("codesign", ["--verify", "--deep", "--strict", "--verbose=2", app]);
    return verified.code === 0 ? [] : [`codesign answers ${verified.code}: ${verified.output}`];
  },

  async start({ program }) {
    await program.open();
    const drawn = await program.until(`document.querySelector('.auth__form input[type="radio"][value="offline"]') !== null`, 40);
    return drawn ? [] : [`the first screen did not appear, the window says: ${await program.page("return document.body.innerText.slice(0, 200)")}`];
  },

  async copy({ program, clipboard }) {
    const problems = [];
    // The first account, made by hand: its recovery code is shown once, and only on the screen that follows.
    await program.open();
    await program.page(`await window.nexus.setNetworkMode("offline")`);
    await program.reload();
    const fields = `document.querySelectorAll(".auth__form .nx-textfield__input")`;
    if (!(await program.until(`${fields}.length === 3`))) return ["the form for the first account did not appear, so this part says nothing"];
    for (const [i, text] of ["Check", PASSCODE, PASSCODE].entries()) await program.type(`${fields}[${i}]`, text);
    await program.pressOn(`document.querySelector('.auth__form button[type="submit"]')`);
    if (!(await program.until(`document.querySelector(".auth__code") !== null`))) return ["no recovery code appeared, so this part says nothing"];

    const button = `document.querySelector(".auth__recovery-kit button")`;
    await program.page(`navigator.clipboard.writeText = () => Promise.reject(new DOMException("refused by the check", "NotAllowedError"))`);
    await program.pressOn(button);
    if (!(await program.until(`document.querySelector('.auth__recovery-kit [role="alert"]') !== null`, 5))) problems.push("a recovery code that could not be copied: nothing says so");
    await program.page("delete navigator.clipboard.writeText");
    clipboard.write("from before");
    await program.pressOn(button);
    await sleep(1000);
    if (clipboard.read() !== (await program.page(`return document.querySelector(".auth__code").textContent`))) problems.push(`"Copy" did not put the recovery code on the clipboard`);

    await program.page(`
      const [profile] = await window.nexus.listProfiles();
      const made = await window.nexus.privSetup(profile.id, "Check-2026-private", false, false, null);
      if (!made.ok) throw new Error(made.reason)`);
    await program.reload();
    const field = `document.querySelector(".priv .nx-textfield__input")`;
    await program.show("priv", ".priv .nx-textfield__input");
    const text = "copied in Private";
    await program.type(field, text);
    const copyIt = async () => {
      clipboard.write("from before");
      program.front();
      await program.page(`${field}.focus(); ${field}.select()`);
      program.press("c", "command down");
      await sleep(1000);
      if (clipboard.read() !== text) throw new Error([...problems, "Cmd+C in Private copied nothing, so the rest of this part says nothing"].join("; "));
    };
    await copyIt();
    await sleep(35_000);
    if (clipboard.read() === text) problems.push("text copied in Private is still on the clipboard after 35 seconds");

    // With the whole page selected the copy starts in the sidebar, and takes what stands in Private along.
    clipboard.write("from before");
    await program.page("document.activeElement.blur()");
    program.press("a", "command down");
    program.press("c", "command down");
    await sleep(1000);
    if (!clipboard.read().includes(text)) throw new Error([...problems, "Cmd+A and Cmd+C took nothing of Private along, so the rest of this part says nothing"].join("; "));
    await sleep(35_000);
    if (clipboard.read().includes(text)) problems.push("text of Private that was copied with the whole page is still on the clipboard after 35 seconds");

    // Another program's text, after a copy in Private and a cut that takes nothing: the page's own words cannot be cut out.
    await copyIt();
    clipboard.write("from elsewhere");
    await program.page(`document.activeElement.blur(); getSelection().selectAllChildren(document.querySelector(".priv__no-chart"))`);
    program.press("x", "command down");
    await sleep(35_000);
    if (clipboard.read() !== "from elsewhere") problems.push("what was copied elsewhere after it is gone too");

    await copyIt();
    // The page holds its window back, so that the program is still there when the clipboard is read. On Linux a program takes its text along when it ends.
    await program.page(`addEventListener("beforeunload", (event) => event.preventDefault())`);
    await closeWindow(program);
    await sleep(5000);
    if (program.pids().length === 0) problems.push("the program ended although its page held the window, so nothing is known about the clipboard at its end");
    else if (clipboard.read() === text) problems.push("text copied in Private is still on the clipboard when the program ends");
    return problems;
  },

  async quit({ program }) {
    const problems = [];
    for (const [how, leave] of [["its window was closed", () => closeWindow(program)], ["Cmd+Q", () => program.press("q", "command down")]]) {
      await openAccount(program);
      await leave();
      if (!(await program.ended(20))) problems.push(`the program still runs 20 seconds after ${how}`);
      await program.kill();
    }
    return problems;
  },

  async restart({ program }) {
    await openAccount(program);
    const before = program.pids();
    await program.page("void window.nexus.relaunchApp()").catch(() => {});
    const end = Date.now() + 40_000;
    while (!restarted(before, program.pids()) && Date.now() < end) await sleep(500);
    await sleep(3000);
    const now = program.pids();
    if (!restarted(before, now)) return [`40 seconds after a restart ${now.length} copies run (${now.join(", ")}), before it ${before.join(", ")}`];
    await program.attach();
    const state = await program.page("return (await window.nexus.getAuthStatus()).state");
    return state === "locked" ? [] : [`after a restart the account is ${state}`];
  },

  async menu({ program }) {
    await openAccount(program);
    const names = menuItems(program);
    if (names.length === 0) return ["the menu bar could not be read"];
    const problems = unwantedItems(names).map((name) => `the menu bar has "${name}"`);
    await program.page(`window.keysSeen = []; window.addEventListener("keydown", (e) => window.keysSeen.push(e.key.toLowerCase()), true)`);
    program.press("r", "command down");
    await sleep(3000);
    const seen = await program.page("return window.keysSeen ?? null");
    if (seen === null) problems.push("Cmd+R loads the page again");
    else if (!seen.includes("r")) problems.push("Cmd+R did not reach the page, so this part says nothing");
    program.press("i", "command down, option down");
    await sleep(3000);
    if ((await targets()).some((t) => t.url.startsWith("devtools:"))) problems.push("Cmd+Option+I opens the developer tools");
    return problems;
  },

  async scanner({ program }) {
    await openAccount(program);
    await program.page(`await window.nexus.setNetworkMode("downloads")`);
    await program.kill(); // the mode counts from the next start
    await openAccount(program);
    await program.page(`
      window.models = null;
      window.nexus.packsCatalogue(true).then(() => window.nexus.packsDownload("${MODELS}"))
        .then((r) => { window.models = r.outcome; }, (e) => { window.models = String(e); })`);
    await program.until("window.models !== null", 180);
    const models = await program.page("return window.models");
    if (models !== "installed") return [`the language models did not arrive (${models}), so this part says nothing`];

    await program.reload();
    await program.show("scanner", '.scanner input[type="file"]');
    await program.page(`
      const canvas = Object.assign(document.createElement("canvas"), { width: 900, height: 260 });
      const g = canvas.getContext("2d");
      g.fillStyle = "white";
      g.fillRect(0, 0, 900, 260);
      g.fillStyle = "black";
      g.font = "64px Helvetica, Arial, sans-serif";
      ${literal(PRINTED)}.forEach((line, i) => g.fillText(line, 40, 100 + 100 * i));
      const files = new DataTransfer();
      files.items.add(new File([await new Promise((ok) => canvas.toBlob(ok))], "print.png", { type: "image/png" }));
      const input = document.querySelector('.scanner input[type="file"]');
      input.files = files.files;
      input.dispatchEvent(new Event("change", { bubbles: true }))`);
    const read = `document.querySelector(".scanner__card:has(.scanner__languages) button")`;
    if (!(await program.until(`${read}?.disabled === false`))) return ["the scanner does not offer to read the picture"];
    await program.page(`${read}.click()`);
    const ended = await program.until(`document.querySelector(".scanner__lines, .scanner__error") !== null`, 120);
    if (!ended) return ["the scanner was still reading after two minutes"];
    const shown = await program.page(`return [...document.querySelectorAll(".scanner__line, .scanner__error")].map((e) => e.textContent.trim())`);
    return JSON.stringify(shown) === JSON.stringify(PRINTED) ? [] : [`the scanner shows ${JSON.stringify(shown)} for a picture that says ${JSON.stringify(PRINTED)}`];
  },

  async keychain({ program }) {
    await openAccount(program);
    await program.kill();
    // An entry of another program, so that macOS asks, as it does after every update of an app without a certificate.
    must("security", ["delete-generic-password", "-s", ENTRY]);
    must("security", ["add-generic-password", "-s", ENTRY, "-a", "Nexus Key", "-w", randomBytes(16).toString("base64")]);
    program.launch();
    if ((await denyKeychain()) === 0) return ["macOS did not ask about the Keychain entry, so this part says nothing"];
    await program.attach();
    const problems = [];
    const { state, keychainRefused } = await program.page("return await window.nexus.getAuthStatus()");
    if (state !== "locked" || keychainRefused !== true) problems.push(`after "Deny" the account is ${state}, the Keychain refused: ${keychainRefused}`);
    if (!(await program.until(`document.body.innerText.includes("Always Allow")`))) problems.push("the screen does not say how to answer macOS");
    const text = await program.page("return document.body.innerText");
    if (/another computer|delete/i.test(text)) problems.push(`the screen speaks of another computer or of deleting: ${text.slice(0, 300)}`);
    return problems;
  },
};

/** The whole check, with the arguments of the command line. The process ends with its verdict. */
export async function main(args) {
  const { values } = parseArgs({ args, options: { dmg: { type: "string" }, report: { type: "string" } } });
  if (values.dmg === undefined || values.report === undefined) throw new Error("usage: check-macos-app.mjs --dmg <file or folder> --report <folder>");
  if (process.platform !== "darwin") throw new Error("this check runs on macOS");
  if (existsSync(DATA)) throw new Error(`${DATA} exists: this check starts the real program and must not touch anyone's data`);
  if (run("security", ["find-generic-password", "-s", ENTRY]).code === 0) throw new Error(`the Keychain has "${ENTRY}": this check replaces it and must not touch anyone's key`);

  const given = resolve(values.dmg);
  const dmg = statSync(given).isDirectory() ? join(given, theOnlyDmg(readdirSync(given))) : given;
  const report = resolve(values.report);
  mkdirSync(report, { recursive: true });
  // The real path, because a running program is listed under it and `/var` is a link to `/private/var`.
  const work = realpathSync(mkdtempSync(join(tmpdir(), "macos-app-")));
  const app = takeOut(dmg, work);
  const program = new Program(app);
  console.log(`Checking ${basename(app)} of ${basename(dmg)} on macOS ${run("sw_vers", ["-productVersion"]).output}`);

  const results = [];
  for (const [part, check] of Object.entries(PARTS)) {
    console.log(`\n--- ${part}`);
    let problems;
    try {
      problems = await check({ app, program, clipboard });
    } catch (error) {
      problems = [String(error?.message ?? error)];
    }
    if (problems.length > 0) run("screencapture", ["-x", join(report, `${part}.png`)]);
    results.push({ part, problems });
    writeFileSync(join(report, "results.json"), JSON.stringify(results, null, 2));
    await program.kill();
  }

  const { code, lines } = outcome(results, Object.keys(PARTS));
  console.log(`\n${lines.join("\n")}`);
  process.exitCode = code;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));
