// Answers on a real Mac what start.sh rests on: can a small app that holds no Electron fetch it, put it together with the tools macOS
// has, sign it ad hoc and start it, and what does a person see while it does.
//
//   node sample.mjs <work folder>
//
// The app is this script's own (one page, no other program's code). `<work folder>/report/report.json` holds every step's value,
// beside one picture of the whole screen per step. It ends with 1 when a value that must be right is wrong.
// Runs on a hosted runner only: it installs into /Applications and presses buttons.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const ELECTRON = "44.12.1", ASAR = "3.4.1", NAME = "Window Sample";
const work = resolve(process.argv[2] ?? "electron-at-first-start"), reportDir = join(work, "report");
for (const dir of [reportDir, join(work, "source")]) mkdirSync(dir, { recursive: true });
const APP = `/Applications/${NAME}.app`, CACHE = join(homedir(), "Library/Caches", NAME, "electron");
const RUNTIME = join(homedir(), "Library/Application Support", NAME, "runtime"), INNER = join(RUNTIME, `${NAME}.app`);
const report = { system: `${run("sw_vers", ["-productVersion"]).output} ${process.arch}`, steps: [], wrong: [] };
const save = () => writeFileSync(join(reportDir, "report.json"), JSON.stringify(report, null, 1));

function run(command, args, options = {}) {
  const from = Date.now();
  const r = spawnSync(command, args, { encoding: "utf8", timeout: 600_000, maxBuffer: 64 << 20, ...options });
  return { code: r.status ?? r.signal ?? String(r.error), ms: Date.now() - from, output: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim().slice(-4000) };
}
/** Records a step; `right` says whether its value is the one the design needs, null when it is only recorded. */
function step(name, value, right = null) {
  report.steps.push({ name, right, value });
  if (right === false) report.wrong.push(name);
  save();
  console.log(`\n## ${right === false ? "WRONG " : ""}${name}\n${JSON.stringify(value, null, 1)}`);
  return value;
}
let pictures = 0;
const picture = (name) => run("screencapture", ["-x", join(reportDir, `${String((pictures += 1)).padStart(2, "0")}-${name}.png`)]).code;
const sha = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
const script = (...lines) => run("osascript", lines.flatMap((line) => ["-e", line]), { timeout: 20_000 });
const start = (...args) => run(join(APP, "Contents/MacOS", NAME), args);
const reset = () => { for (const dir of [RUNTIME, CACHE]) rmSync(dir, { recursive: true, force: true }); };
const running = () => run("pgrep", ["-lf", `${NAME}.app/Contents`]).output.split("\n").filter(Boolean);
async function stop() { run("pkill", ["-9", "-f", `${NAME}.app/Contents`]); for (let i = 0; i < 40 && running().length > 0; i += 1) await sleep(250); }
/** What the app wrote about itself, or null when it did not come up in time. */
async function answer(file, seconds = 90) {
  for (let i = 0; i < seconds * 2; i += 1) { if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8")); await sleep(500); }
  return null;
}

// The app: what it is, and whether an H.264 encoder answers, as the page and as WebRTC see it.
const source = join(work, "source");
writeFileSync(join(source, "package.json"), JSON.stringify({ name: "window-sample", version: "1.0.0", private: true, main: "main.cjs" }));
writeFileSync(join(source, "index.html"), "<!doctype html><meta charset=utf-8><title>sample</title><h1>The sample is open</h1>");
writeFileSync(join(source, "main.cjs"), `
const { app, BrowserWindow } = require("electron"); const fs = require("node:fs");
const value = (name) => process.argv.find((a) => a.startsWith("--" + name + "="))?.slice(name.length + 3);
if (!process.argv.includes("--with-encoder")) app.commandLine.appendSwitch("disable-features", "OpenH264SoftwareEncoder");
app.whenReady().then(async () => {
  const w = new BrowserWindow({ width: 640, height: 360 }); await w.loadFile("index.html");
  const page = await w.webContents.executeJavaScript(\`(async () => {
    const config = { codec: "avc1.42001f", width: 320, height: 240, bitrate: 500000, framerate: 30 }; const out = { modes: {} };
    for (const hardwareAcceleration of ["no-preference", "prefer-software", "prefer-hardware"]) out.modes[hardwareAcceleration] = (await VideoEncoder.isConfigSupported({ ...config, hardwareAcceleration })).supported;
    let chunks = 0, failed = null; try { const e = new VideoEncoder({ output: () => { chunks += 1; }, error: (x) => { failed = String(x); } }); e.configure({ ...config, hardwareAcceleration: "prefer-software" });
      const c = new OffscreenCanvas(320, 240); c.getContext("2d").fillRect(0, 0, 9, 9); for (let i = 0; i < 5; i += 1) { const f = new VideoFrame(c, { timestamp: i * 33000 }); e.encode(f); f.close(); } await e.flush(); } catch (x) { failed = String(x); }
    out.softwareChunks = chunks; out.softwareFailed = failed;
    out.recorder = ["video/webm;codecs=h264", "video/mp4;codecs=avc1.42001f", "video/webm;codecs=vp8"].map((t) => [t, MediaRecorder.isTypeSupported(t)]);
    out.webrtc = [...new Set(RTCRtpSender.getCapabilities("video").codecs.map((c) => c.mimeType))];
    out.plays = ["audio/flac", "audio/mpeg", "audio/mp4;codecs=mp4a.40.2", "video/mp4;codecs=avc1.42001f"].map((t) => [t, document.createElement("video").canPlayType(t)]);
    return out; })()\`, true).catch(String);
  fs.writeFileSync(value("report"), JSON.stringify({ execPath: process.execPath, name: app.getName(), arguments: process.argv.slice(1), electron: process.versions.electron, page, title: w.getTitle(), visible: w.isVisible() }, null, 1));
  if (!process.argv.includes("--stay")) app.quit();
});`);

const tools = join(work, "tools");
mkdirSync(tools, { recursive: true });
writeFileSync(join(tools, "package.json"), JSON.stringify({ name: "tools", private: true }));
step("the archive tool", run("npm", ["install", "--no-audit", "--no-fund", "--ignore-scripts", "--save-exact", `@electron/asar@${ASAR}`], { cwd: tools }).code, true);
const asar = await import(createRequire(join(tools, "x.cjs")).resolve("@electron/asar"));
const pack = asar.createPackage ? asar : asar.default;

const releases = `https://github.com/electron/electron/releases/download/v${ELECTRON}`;
const sums = new Map((await (await fetch(`${releases}/SHASUMS256.txt`)).text()).split("\n").map((line) => line.trim().split(/ [ *]/)).map(([hash, file]) => [file, hash]));
const zip = (which) => { const file = `${which}-v${ELECTRON}-darwin-arm64.zip`; return { file, url: `${releases}/${file}`, sha256: sums.get(file) }; };
const zips = { electron: zip("electron"), ffmpeg: zip("ffmpeg") };

/** The package as a person downloads it: no Electron in it, signed ad hoc. */
async function build(version, change = {}) {
  const app = join(work, "build", `${NAME}.app`), resources = join(app, "Contents/Resources"), macos = join(app, "Contents/MacOS");
  rmSync(app, { recursive: true, force: true });
  for (const dir of [resources, macos]) mkdirSync(dir, { recursive: true });
  await pack.createPackage(source, join(resources, "app.asar"));
  const integrity = createHash("sha256").update(pack.getRawHeader(join(resources, "app.asar")).headerString).digest("hex");
  copyFileSync("/System/Library/CoreServices/CoreTypes.bundle/Contents/Resources/GenericApplicationIcon.icns", join(resources, "icon.icns"));
  writeFileSync(join(resources, "electron-pins.json"), JSON.stringify({
    product: { name: NAME, version, id: "org.example.window-sample", category: "public.app-category.utilities" }, integrity,
    fuses: { sentinel: "dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX", wire: "010011-1-" }, zips: { ...zips, ...change },
  }, null, 1));
  copyFileSync(join(import.meta.dirname, "start.sh"), join(macos, NAME));
  chmodSync(join(macos, NAME), 0o755);
  // LSArchitecturePriority and LSRequiresNativeExecution: a script has no architecture, and macOS may then offer to install Rosetta.
  writeFileSync(join(app, "Contents/Info.plist"), JSON.stringify({ CFBundleName: NAME, CFBundleDisplayName: NAME, CFBundleExecutable: NAME, CFBundleIdentifier: "org.example.window-sample.start", CFBundlePackageType: "APPL",
    CFBundleInfoDictionaryVersion: "6.0", CFBundleShortVersionString: version, CFBundleVersion: version, CFBundleIconFile: "icon.icns", LSMinimumSystemVersion: "13.0", LSArchitecturePriority: ["arm64"], LSRequiresNativeExecution: true, NSHighResolutionCapable: true }));
  run("plutil", ["-convert", "xml1", join(app, "Contents/Info.plist")]);
  const signed = run("codesign", ["--force", "--deep", "--sign", "-", app]), verified = run("codesign", ["--verify", "--deep", "--strict", app]);
  return { app, signed, verified };
}
async function install(version, change) {
  const { app } = await build(version, change);
  rmSync(APP, { recursive: true, force: true });
  return run("ditto", [app, APP]).code;
}

const first = await build("1.0.0");
step("the package is signed ad hoc, a script as its program", { signed: first.signed, verified: first.verified }, first.signed.code === 0 && first.verified.code === 0);
const dmg = join(work, `${NAME}.dmg`), mount = join(work, "mount");
step("a disk image of it", [run("hdiutil", ["create", "-quiet", "-volname", NAME, "-srcfolder", join(work, "build"), "-ov", dmg]).code, run("hdiutil", ["attach", dmg, "-nobrowse", "-mountpoint", mount]).code, run("ditto", [join(mount, `${NAME}.app`), APP]).code]);
run("hdiutil", ["detach", mount]);
step("the signature after the disk image", run("codesign", ["--verify", "--deep", "--strict", APP]), run("codesign", ["--verify", "--deep", "--strict", APP]).code === 0);
step("the tools it uses", Object.fromEntries(["plutil", "ditto", "codesign", "osascript", "open", "curl", "shasum", "grep", "dd", "od"].map((tool) => [tool, run("/usr/bin/which", [tool], { env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin" } }).output])));

// 1. As a browser leaves it: what macOS says about a downloaded app whose program is a script.
run("xattr", ["-w", "com.apple.quarantine", `0081;${Math.floor(Date.now() / 1000).toString(16)};Safari;`, APP]);
step("downloaded: opened", run("open", [APP]));
await sleep(12_000); picture("as-downloaded");
step("downloaded: the system's words", script('tell application "System Events" to get value of every static text of every window of (every process whose name is "CoreServicesUIAgent")'));
step("downloaded: Rosetta is not offered", run("pgrep", ["-lf", "Install Rosetta|OAHSoftwareUpdate"]).output, run("pgrep", ["-f", "Install Rosetta|OAHSoftwareUpdate"]).code !== 0);
script('tell application "System Events" to key code 53');
await stop();
// "Open Anyway" ends with the attribute's approved mark; the runner cannot type the password that step asks for in Settings.
run("xattr", ["-w", "com.apple.quarantine", `00c1;${Math.floor(Date.now() / 1000).toString(16)};Safari;`, APP]);

// 2. As a person sees it: the question, the fetch, the app.
reset();
const byHand = join(reportDir, "by-hand.json");
step("by hand: opened", run("open", [APP, "--args", `--report=${byHand}`, "--stay"]));
await sleep(8000); picture("question");
step("by hand: the question", script('tell application "System Events" to get {name, value of every static text of window 1, name of every button of window 1} of (every process whose name is "osascript")'));
step("by hand: Continue", script('tell application "System Events" to tell (first process whose name is "osascript") to click button "Continue" of window 1'));
await sleep(2500); picture("fetching");
const opened = await answer(byHand, 240); await sleep(3000); picture("open");
step("by hand: the app is open", opened, opened?.execPath?.startsWith(INNER) === true && opened.visible === true);
step("by hand: what runs, and what the system calls it", { running: running(), apps: run("lsappinfo", ["list"]).output.split("\n").filter((line) => line.includes(NAME)) });
step("by hand: no window of the fetch is left", run("pgrep", ["-lf", "osascript"]).output, run("pgrep", ["-f", "osascript"]).code !== 0);
step("by hand: marks on the assembled app", run("xattr", ["-lr", INNER]).output.split("\n").filter((line) => line.includes("quarantine")).slice(0, 5));
await stop();

// 3. The parts, each by itself.
reset();
const assembled = start("--assemble-only", "--quiet");
step("assembled without windows", assembled, assembled.code === 0);
step("the size of it on the disk, in KB", { du: run("du", ["-sk", INNER]).output, left: readdirSync(RUNTIME), cache: existsSync(CACHE) ? readdirSync(CACHE) : [] });
step("its seal", run("codesign", ["--verify", "--deep", "--strict", "--verbose=2", INNER]), run("codesign", ["--verify", "--deep", "--strict", INNER]).code === 0);
const framework = join(INNER, "Contents/Frameworks/Electron Framework.framework/Versions/A");
const at = readFileSync(join(framework, "Electron Framework")).indexOf("dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX");
const wire = readFileSync(join(framework, "Electron Framework")).subarray(at + 34, at + 43).toString();
step("the fuses", wire, wire === "010011011");
const second = start("--assemble-only", "--quiet");
step("a second start uses it again", { ...second, deep: run("codesign", ["--verify", "--deep", "--strict", INNER]).ms }, second.code === 0 && second.ms < 10_000);
const program = join(INNER, "Contents/MacOS", NAME);
const asNode = join(work, "as-node.txt");
run(program, ["-e", `require("fs").writeFileSync(${JSON.stringify(asNode)}, "ran")`], { env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" }, timeout: 20_000 });
step("it does not run as Node", existsSync(asNode), !existsSync(asNode));
await stop();
// macOS has an H.264 encoder of its own, so "prefer-hardware", the recorder and WebRTC may say yes: that one is Apple's, not Electron's. The
// software encoder is Electron's, and the control shows that the probe finds it.
for (const [name, extra] of [["the encoder off", []], ["the control, the encoder on", ["--with-encoder"]]]) {
  const file = join(reportDir, `${extra.length === 0 ? "off" : "on"}.json`);
  run(program, [`--report=${file}`, ...extra], { timeout: 60_000 });
  const page = (await answer(file, 5))?.page;
  step(`codecs, ${name}`, page, extra.length === 0 ? page?.softwareChunks === 0 : page?.softwareChunks > 0);
  await stop();
}
const inner = join(INNER, "Contents/Resources/app.asar"), bytes = readFileSync(inner);
const packed = Buffer.from(bytes); packed[packed.length - 5] ^= 1; writeFileSync(inner, packed);
const changed = join(reportDir, "changed.json"), refused = run(program, [`--report=${changed}`], { timeout: 30_000 });
step("a changed app.asar does not start", { ...refused, came: existsSync(changed) }, !existsSync(changed) && /integrity/i.test(refused.output));
await stop();
const again = start("--assemble-only", "--quiet");
step("a changed copy is put together again", again, again.code === 0 && sha(inner) === createHash("sha256").update(bytes).digest("hex"));

await install("1.0.1", { ffmpeg: { ...zips.ffmpeg, sha256: "0".repeat(64) } });
const wrongPin = start("--assemble-only", "--quiet");
step("a zip that is not the pinned one is refused, the old app stays", { ...wrongPin, left: readdirSync(RUNTIME) }, wrongPin.code === 3 && existsSync(program));
await install("1.0.2", { electron: { ...zips.electron, url: "https://127.0.0.1:9/electron.zip" }, ffmpeg: { ...zips.ffmpeg, url: "https://127.0.0.1:9/ffmpeg.zip" } });
rmSync(CACHE, { recursive: true, force: true });
const offline = start("--assemble-only", "--quiet");
step("no network: says so, the old app stays", { ...offline, left: readdirSync(RUNTIME) }, offline.code === 7 && existsSync(program));
const downloads = join(homedir(), "Downloads");
for (const { file, url, sha256 } of Object.values(zips)) { writeFileSync(join(downloads, file), Buffer.from(await (await fetch(url)).arrayBuffer())); if (sha(join(downloads, file)) !== sha256) throw new Error(`${file} changed on its way`); }
const beside = start("--assemble-only", "--quiet");
step("no network, both zips in Downloads", beside, beside.code === 0);
picture("end");
console.log(`\n${report.steps.filter((s) => s.right !== null).length} values that must be right, ${report.wrong.length} wrong: ${report.wrong.join("; ")}`);
process.exitCode = report.wrong.length > 0 ? 1 : 0;
