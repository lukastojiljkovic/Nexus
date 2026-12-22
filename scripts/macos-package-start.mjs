// Starts the published macOS package on a hosted runner and records what happens.
//
//   node scripts/macos-package-start.mjs <work folder>
//
// Everything worth reading afterwards goes to `<work folder>/report`: `report.json`, one PNG of the whole
// screen per step, and the crash reports macOS wrote. No dependencies: Node's own `fetch` and `WebSocket` are enough to talk to
// Chromium's debugging port.

import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const PACKAGE = {
  url: "https://github.com/lukastojiljkovic/Nexus/releases/download/v3.0.0/Nexus-3.0.0-arm64.dmg",
  sha256: "ead6e7ac838f6dd46689b0530b1391c802936714d7a27eb0df15f5ef34034242",
};
const PORT = 9333;
const APP = "/Applications/Nexus.app";
const DATA = join(homedir(), "Library/Application Support/Nexus");
const CRASHES = [join(homedir(), "Library/Logs/DiagnosticReports"), "/Library/Logs/DiagnosticReports"];

const work = resolve(process.argv[2] ?? "macos-package");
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

const crashFiles = () =>
  CRASHES.flatMap((dir) => (existsSync(dir) ? readdirSync(dir).map((name) => join(dir, name)) : [])).filter((file) =>
    /Nexus.*\.(ips|crash)$/.test(file),
  );

/** Waits for a crash report that was not there before and returns the parts that say why the process ended. */
async function newCrash(before, seconds) {
  for (let i = 0; i < seconds; i += 1) {
    const file = crashFiles().find((candidate) => !before.includes(candidate));
    if (file !== undefined) {
      await sleep(1500);
      copyFileSync(file, join(reportDir, `crash-${file.split("/").pop()}`));
      const text = readFileSync(file, "utf8");
      const body = JSON.parse(text.slice(text.indexOf("\n") + 1));
      const thread = body.threads?.[body.faultingThread];
      return {
        file: file.split("/").pop(),
        exception: body.exception,
        termination: body.termination,
        signing: Object.fromEntries(Object.entries(body).filter(([key]) => key.startsWith("codeSigning"))),
        frames: thread?.frames?.slice(0, 6).map((f) => `${body.usedImages?.[f.imageIndex]?.name}: ${f.symbol ?? f.imageOffset}`),
      };
    }
    await sleep(1000);
  }
  return null;
}

/** The page's debugging target, or null when no window answers in time. */
async function page(seconds) {
  for (let i = 0; i < seconds * 2; i += 1) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      const target = targets.find((t) => t.type === "page" && t.url.endsWith("index.html"));
      if (target !== undefined) return target;
    } catch {
      // Nothing listens yet.
    }
    await sleep(500);
  }
  return null;
}

/** A minimal client for the debugging protocol: one socket, one promise per call. */
async function connect(target) {
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((ok, fail) => {
    socket.addEventListener("open", ok, { once: true });
    socket.addEventListener("error", () => fail(new Error("the debugging socket did not open")), { once: true });
  });
  let id = 0;
  const waiting = new Map();
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    waiting.get(message.id)?.(message);
    waiting.delete(message.id);
  });
  const send = (method, params = {}) =>
    new Promise((ok) => {
      id += 1;
      waiting.set(id, ok);
      socket.send(JSON.stringify({ id, method, params }));
    });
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

/** Starts the program file itself. The exit status is the kernel's own answer, with nothing in between. */
async function startDirectly(name) {
  const before = crashFiles();
  const child = spawn(`${APP}/Contents/MacOS/Nexus`, [`--remote-debugging-port=${PORT}`], { stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (output += chunk));
  const ended = new Promise((ok) => child.once("exit", (code, signal) => ok({ code, signal })));
  const first = await Promise.race([ended, page(30)]);
  const alive = child.exitCode === null && child.signalCode === null;
  const result = { alive, window: null, exit: alive ? null : first, output: output.slice(0, 4000) };
  if (alive && first !== null) result.window = await describe(first);
  result.picture = picture(name);
  if (!alive) result.crash = await newCrash(before, 25);
  await stop();
  return result;
}

/** Starts the app the way a double click does, through LaunchServices. */
async function startLikeAUser(name) {
  const before = crashFiles();
  const opened = run("open", ["-n", APP, "--args", `--remote-debugging-port=${PORT}`]);
  const target = await page(25);
  const result = { open: opened, processes: running(), window: target === null ? null : await describe(target), picture: picture(name) };
  if (target === null) result.crash = await newCrash(before, 15);
  await stop();
  return result;
}

async function describe(target) {
  const client = await connect(target);
  await sleep(2500);
  const seen = {
    title: await client.evaluate("document.title"),
    text: await client.evaluate("document.body.innerText.slice(0, 1200)"),
    userAgent: await client.evaluate("navigator.userAgent"),
  };
  client.close();
  return seen;
}

const signature = () => ({
  verify: run("codesign", ["--verify", "--deep", "--strict", "--verbose=4", APP]),
  verifyFramework: run("codesign", ["--verify", "--verbose=4", `${APP}/Contents/Frameworks/Electron Framework.framework`]),
  display: run("codesign", ["-dvvv", APP]),
  assess: run("spctl", ["--assess", "--type", "execute", "-vvv", APP]),
});

const quarantine = () =>
  run("xattr", ["-r", "-w", "com.apple.quarantine", `0081;${Math.floor(Date.now() / 1000).toString(16)};Safari;7A3F0C52-0000-4000-8000-000000000000`, APP]);

// --- The machine and the package ---------------------------------------------------------------

step("machine", {
  system: run("sw_vers", []).output,
  arch: run("uname", ["-m"]).output,
  integrityProtection: run("csrutil", ["status"]).output,
  gatekeeper: run("spctl", ["--status"]).output,
  session: run("stat", ["-f", "%Su", "/dev/console"]).output,
});

const dmg = join(work, "Nexus.dmg");
step("download", run("curl", ["-fsSL", "--retry", "3", "-o", dmg, PACKAGE.url], { timeout: 600_000 }));
const got = step("sha256", await sha256(dmg));
if (got !== PACKAGE.sha256) throw new Error(`the package's hash is ${got}, expected ${PACKAGE.sha256}`);

const volume = join(work, "volume");
step("mount", run("hdiutil", ["attach", dmg, "-nobrowse", "-readonly", "-mountpoint", volume]));
step("volume", readdirSync(volume));

function install() {
  rmSync(APP, { recursive: true, force: true });
  rmSync(DATA, { recursive: true, force: true });
  return run("ditto", [join(volume, "Nexus.app"), APP]);
}

// --- As published ------------------------------------------------------------------------------

step("install", install());
step("published: signature", signature());
step("published: started directly", await startDirectly("published-direct"));
step("published: opened", await startLikeAUser("published-open"));
step("published: quarantined", quarantine());
step("published: opened with the quarantine attribute", await startLikeAUser("published-quarantine"));
step(
  "published: system log",
  run("log", ["show", "--last", "5m", "--style", "compact", "--predicate",
    '(process == "kernel" OR process == "amfid" OR process == "syspolicyd") AND eventMessage CONTAINS "Nexus"']).output
    .split("\n").slice(-40).join("\n"),
);
run("killall", ["CoreServicesUIAgent"]);

// --- The same files, signed again on this machine --------------------------------------------------

step("signed again: install", install());
step("signed again: codesign", run("codesign", ["--force", "--deep", "--sign", "-", APP]));
step("signed again: signature", signature());
step("signed again: started directly", await startDirectly("signed-direct"));
step("signed again: opened", await startLikeAUser("signed-open"));
step("signed again: quarantined", quarantine());
step("signed again: opened with the quarantine attribute", await startLikeAUser("signed-quarantine"));

step("unmount", run("hdiutil", ["detach", volume, "-force"]));
