// Records what keyboard shortcuts, copying and closing do in the published Windows and Linux packages.
//
//   node scripts/package-keys-and-close.mjs <work folder>
//
// Everything goes to `<work folder>/report`: `report.json` and one picture of the whole screen per step. The keys are real
// key presses of the system, and each step also records which of them reached the page. No dependencies: Node's own
// `fetch` and `WebSocket` are enough to talk to Chromium's debugging port.

import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const WINDOWS = process.platform === "win32";
const RELEASE = "https://github.com/lukastojiljkovic/Nexus/releases/download/v3.0.0";
const PACKAGE = WINDOWS
  ? { name: "Nexus-Setup-3.0.0.exe", sha256: "68d7195246c1188432610fbc80f6ee70245fc68059301ae102bc0f713ba51402" }
  : { name: "nexus-3.0.0-linux-x64.tar.gz", sha256: "85944b1288623d7a2655a2e15ad76d9449aa463a8acebc148f887990ae635480" };
const PORT = 9333;
/** The longest wait for one answer of the program, so that a program that hangs is a result and not a stuck job. */
const LIMIT = 15_000;
const PASSCODE = "Check-2026-first";

const work = resolve(process.argv[2] ?? "package-check");
const reportDir = join(work, "report");
mkdirSync(reportDir, { recursive: true });
const report = { steps: [] };

function step(name, value) {
  report.steps.push({ name, value });
  writeFileSync(join(reportDir, "report.json"), JSON.stringify(report, null, 2));
  console.log(`\n## ${name}\n${typeof value === "string" ? value : JSON.stringify(value, null, 2)}`);
  return value;
}

/** Runs a command to its end. A non-zero code is a result here, never an exception. */
function run(command, args, options = {}) {
  const r = spawnSync(command, args, { encoding: "utf8", timeout: 120_000, maxBuffer: 64 << 20, ...options });
  return { code: r.status ?? r.signal ?? String(r.error), output: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim() };
}

const powershell = (script) => run("pwsh", ["-NoProfile", "-NonInteractive", "-Command", script]);

let pictures = 0;
function picture(name) {
  pictures += 1;
  const file = `${String(pictures).padStart(2, "0")}-${name.replace(/[^a-z0-9]+/gi, "-").slice(0, 50)}.png`;
  const path = join(reportDir, file);
  const r = WINDOWS
    ? powershell(`Add-Type -AssemblyName System.Windows.Forms, System.Drawing
        $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
        $i = [System.Drawing.Bitmap]::new($b.Width, $b.Height)
        [System.Drawing.Graphics]::FromImage($i).CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
        $i.Save('${path}')`)
    : run("import", ["-window", "root", path]);
  return r.code === 0 ? file : r.output;
}

/** The program's own processes, without its helpers. */
function mains() {
  if (WINDOWS) {
    const { output } = powershell("Get-CimInstance Win32_Process -Filter \"Name='Nexus.exe'\" | ForEach-Object { \"$($_.ProcessId) $($_.CommandLine)\" }");
    return output.split("\n").map((line) => line.trim()).filter((line) => line !== "" && !line.includes("--type="));
  }
  return run("pgrep", ["-af", program]).output.split("\n").filter((line) => line.includes(program) && !line.includes("--type="));
}

function end() {
  if (WINDOWS) run("taskkill", ["/F", "/T", "/IM", "Nexus.exe"]);
  else run("pkill", ["-9", "-f", program]);
}

/** Brings the program's window to the front and presses the keys as a keyboard does. */
function press(keys) {
  if (!WINDOWS) {
    const found = run("xdotool", ["search", "--onlyvisible", "--class", "nexus"]).output.split("\n").filter(Boolean);
    const front = run("xdotool", ["windowactivate", "--sync", found.at(-1) ?? "0"]);
    const pressed = run("xdotool", ["key", "--clearmodifiers", keys.join("+")]);
    return { windows: found.length, front: front.code, pressed: pressed.code };
  }
  const CODES = { ctrl: 0x11, shift: 0x10, r: 0x52, i: 0x49, F5: 0x74, F12: 0x7b, a: 0x41 };
  const codes = keys.map((key) => CODES[key]);
  return powershell(`Add-Type -Namespace Native -Name Input -MemberDefinition '
      [DllImport("user32.dll")] public static extern bool SetForegroundWindow(System.IntPtr h);
      [DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow();
      [DllImport("user32.dll")] public static extern void keybd_event(byte k, byte s, uint f, System.UIntPtr e);'
    $w = (Get-Process Nexus | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1).MainWindowHandle
    [Native.Input]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero); [Native.Input]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
    $null = [Native.Input]::SetForegroundWindow($w); Start-Sleep -Milliseconds 500
    "in front: $([Native.Input]::GetForegroundWindow() -eq $w)"
    foreach ($k in ${codes.join(",")}) { [Native.Input]::keybd_event($k, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 60 }
    foreach ($k in ${codes.toReversed().join(",")}) { [Native.Input]::keybd_event($k, 0, 2, [UIntPtr]::Zero); Start-Sleep -Milliseconds 60 }`).output;
}

async function targets() {
  try {
    const answer = await fetch(`http://127.0.0.1:${PORT}/json/list`, { signal: AbortSignal.timeout(2000) });
    return (await answer.json()).map(({ type, url, title, webSocketDebuggerUrl }) => ({ type, url, title, webSocketDebuggerUrl }));
  } catch {
    return [];
  }
}
const shown = async () => (await targets()).map((t) => `${t.type}: ${t.url.slice(0, 90)}`);

/** Attaches to the program's page; null when none answers in time. */
async function attach(seconds = 40) {
  let target;
  for (let i = 0; i < seconds * 2 && target === undefined; i += 1) {
    target = (await targets()).find((t) => t.type === "page" && t.url.endsWith("index.html"));
    if (target === undefined) await sleep(500);
  }
  if (target === undefined) return null;
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await Promise.race([new Promise((ok) => socket.addEventListener("open", ok, { once: true })), sleep(LIMIT, null, { ref: false })]);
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
    /** Runs the body of an async function in the page. */
    async js(body) {
      const { result, error } = await send("Runtime.evaluate", { expression: `(async () => { ${body} })()`, awaitPromise: true, returnByValue: true });
      if (error) return { error: error.message };
      return result.exceptionDetails ? { error: result.exceptionDetails.exception?.description } : result.result.value;
    },
  };
}

async function start() {
  spawn(program, [`--remote-debugging-port=${PORT}`], { detached: true, stdio: "ignore" }).unref();
  const client = await attach();
  await sleep(4000);
  return client;
}

// --- The package ------------------------------------------------------------------------------------

step("machine", WINDOWS ? powershell("(Get-CimInstance Win32_OperatingSystem | ForEach-Object { \"$($_.Caption) $($_.Version)\" })").output : run("lsb_release", ["-ds"]).output);
const file = join(work, PACKAGE.name);
step("download", run("curl", ["-fsSL", "--retry", "3", "-o", file, `${RELEASE}/${PACKAGE.name}`], { timeout: 600_000 }).code);
const hash = createHash("sha256");
for await (const chunk of createReadStream(file)) hash.update(chunk);
const got = step("sha256", hash.digest("hex"));
if (got !== PACKAGE.sha256) throw new Error(`the package's hash is ${got}, expected ${PACKAGE.sha256}`);

const place = join(work, "program");
mkdirSync(place, { recursive: true });
step("unpacked", WINDOWS
  ? run(file, ["/S", `/D=${place}`], { timeout: 600_000, windowsVerbatimArguments: true }).code
  : run("tar", ["-xzf", file, "-C", place], { timeout: 600_000 }).code);
const program = readdirSync(place, { recursive: true }).map((name) => join(place, name)).find((path) => basename(path) === (WINDOWS ? "Nexus.exe" : "nexus"));
if (program === undefined) throw new Error("the program is not in the package");
step("program", program);
if (!WINDOWS) {
  // The tarball is unpacked by a user; Chromium's sandbox helper needs its owner and mode, as the packages of a distribution set them.
  const helper = join(program, "..", "chrome-sandbox");
  step("sandbox helper", [run("sudo", ["chown", "root:root", helper]).code, run("sudo", ["chmod", "4755", helper]).code]);
  spawn("openbox", [], { detached: true, stdio: "ignore" }).unref();
  await sleep(1500);
}

// --- The keyboard -----------------------------------------------------------------------------------

let client = await start();
step("first start", { answered: client !== null, targets: await shown(), picture: picture("first start") });
if (client === null) throw new Error("no page");
step("account", await client.js(`
  await window.nexus.setNetworkMode("offline");
  const made = await window.nexus.createAccount("Check", ${JSON.stringify(PASSCODE)});
  if ((await window.nexus.listProfiles()).length === 0) await window.nexus.createProfile("personal", "Check");
  return { ok: made.ok, status: (await window.nexus.getAuthStatus()).state };`));
await client.send("Page.reload");
await sleep(7000);
step("the program, opened", { sidebar: await client.js(`return document.querySelector(".app__sidebar") !== null`), picture: picture("opened") });

for (const keys of [["a"], ["F5"], ["ctrl", "r"], ["ctrl", "shift", "r"], ["F12"], ["ctrl", "shift", "i"]]) {
  const name = keys.join("+");
  await client.js(`window.__same = true; window.__keys = []; addEventListener("keydown", (e) => window.__keys.push(e.key), true); return 1`);
  const before = await shown();
  const pressed = press(keys);
  await sleep(5000);
  step(`key ${name}`, {
    pressed,
    samePage: await client.js("return window.__same === true"),
    reachedThePage: await client.js("return window.__keys ?? null"),
    before,
    after: await shown(),
    picture: picture(`key ${name}`),
  });
}

// --- Copying ----------------------------------------------------------------------------------------

/** What the system's clipboard holds as text. */
const clipboard = () => (WINDOWS ? powershell("Get-Clipboard") : run("xclip", ["-o", "-selection", "clipboard"], { timeout: 10_000 })).output;
await client.send("Page.bringToFront");
await client.js(`window.__copied = null; addEventListener("click", () => {
  navigator.clipboard.writeText("copied by a press").then(() => { window.__copied = "written"; }, (e) => { window.__copied = e.name + ": " + e.message; });
}, { once: true, capture: true }); return 1`);
for (const type of ["mousePressed", "mouseReleased"]) await client.send("Input.dispatchMouseEvent", { type, x: 500, y: 60, button: "left", clickCount: 1 });
await sleep(1500);
step("a text copied by a real press", { focus: await client.js("return document.hasFocus()"), answer: await client.js("return window.__copied"), clipboard: clipboard() });

// --- Closing ----------------------------------------------------------------------------------------

async function closed(name) {
  const before = { programs: mains().length, targets: await shown(), picture: picture(`${name} before`) };
  void client.js("await window.nexus.windowClose(); return 1");
  await sleep(20_000);
  step(name, { before, after: { programs: mains().length, targets: await shown(), picture: picture(`${name} after`) } });
  end();
  await sleep(3000);
}

await closed("main window closed, nothing beside it");

client = await start();
if (client === null) throw new Error("no page");
step("unlocked again", await client.js(`return (await window.nexus.unlockWithPasscode(${JSON.stringify(PASSCODE)})).ok`));
await client.send("Page.reload");
await sleep(7000);
step("a PDF in its own window", await client.js(`
  const [p] = await window.nexus.listProfiles();
  const note = await window.nexus.createNote(p.id);
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] >>"];
  let pdf = "%PDF-1.4\\n"; const at = [];
  objects.forEach((o, i) => { at.push(pdf.length); pdf += (i + 1) + " 0 obj\\n" + o + "\\nendobj\\n"; });
  const x = pdf.length;
  pdf += "xref\\n0 4\\n0000000000 65535 f \\n" + at.map((n) => String(n).padStart(10, "0") + " 00000 n \\n").join("") + "trailer << /Size 4 /Root 1 0 R >>\\nstartxref\\n" + x + "\\n%%EOF";
  const a = await window.nexus.attachNoteFile(p.id, note.id, "Example.pdf", new TextEncoder().encode(pdf));
  const pause = new Promise((ok) => setTimeout(() => ok("no answer yet"), 8000));
  return await Promise.race([window.nexus.previewAttachment(p.id, "note", note.id, a.id).then(() => "opened"), pause]);`));
await sleep(5000);
await closed("main window closed, a PDF beside it");
