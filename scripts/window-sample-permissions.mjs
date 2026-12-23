// Records what Electron asks an app's permission handlers when a page copies, reads the clipboard or fills the screen.
//
//   node scripts/window-sample-permissions.mjs <work folder>
//
// A sample app with one page and one second window does each action after a real mouse press, or without one, under four
// answers of its handlers. `<work folder>/report/report.json` holds each question, its details and what the page got.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

const ELECTRON = "44.12.1";
const work = resolve(process.argv[2] ?? "permission-check");
const source = join(work, "sample");
const reportDir = join(work, "report");
mkdirSync(source, { recursive: true });
mkdirSync(reportDir, { recursive: true });

/** Runs a command to its end. A non-zero code is a result here, never an exception. */
function run(command, args, options = {}) {
  const r = spawnSync(command, args, { encoding: "utf8", timeout: 300_000, maxBuffer: 64 << 20, ...options });
  return { code: r.status ?? r.signal ?? String(r.error), output: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim() };
}

writeFileSync(join(source, "package.json"), JSON.stringify({ name: "window-sample", version: "1.0.0", private: true, main: "main.cjs" }));
const installed = run("npm", ["install", "--no-audit", "--no-fund", "--save-exact", `electron@${ELECTRON}`], { cwd: source, shell: process.platform === "win32" });
console.log(installed.code, installed.output);

const ACTIONS = `
  const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
  const actions = {
    write: () => navigator.clipboard.writeText("written by the page"),
    writeItem: () => navigator.clipboard.write([new ClipboardItem({ "text/plain": new Blob(["written as an item"], { type: "text/plain" }) })]),
    writeAfterASecond: async () => { await wait(1000); await navigator.clipboard.writeText("written a second later"); },
    writeAfterSevenSeconds: async () => { await wait(7000); await navigator.clipboard.writeText("written seven seconds later"); },
    read: () => navigator.clipboard.readText(),
    copyCommand: () => { getSelection().selectAllChildren(document.getElementById("text")); return document.execCommand("copy"); },
    pasteCommand: () => { document.getElementById("field").focus(); return document.execCommand("paste"); },
    fullScreen: async () => { await document.documentElement.requestFullscreen(); await wait(500); const on = document.fullscreenElement !== null; await document.exitFullscreen(); return on; },
    videoFullScreen: async () => { await document.querySelector("video").requestFullscreen(); await wait(500); const on = document.fullscreenElement !== null; await document.exitFullscreen(); return on; },
  };
  async function act(name) {
    const focus = document.hasFocus();
    const pressed = navigator.userActivation.isActive;
    try { return { focus, pressed, answer: await actions[name]() ?? "done" }; } catch (error) { return { focus, pressed, error: error.name + ": " + error.message }; }
  }`;
const PAGE = (extra) => `<!doctype html><meta charset="utf-8"><title>sample</title>
<style>body{margin:0;font:14px sans-serif}button{position:absolute;left:10px;top:10px;width:200px;height:40px}#text{margin:70px 10px 0}iframe{position:absolute;left:10px;top:180px;width:300px;height:80px;border:1px solid}iframe+iframe{left:320px}iframe+iframe+iframe{left:630px}</style>
<button id="go">go</button><p id="text">a <b>selected</b> line</p><input id="field"><video controls width="80" height="40"></video>
<script>${ACTIONS}
  let next = "write";
  window.last = null;
  document.getElementById("go").addEventListener("click", async () => { window.last = null; window.last = await act(next); if (parent !== window) parent.postMessage({ frame: name, last: window.last }, "*"); });
  addEventListener("message", (event) => { if (event.data.next) next = event.data.next; else window.fromFrame = event.data; });
</script>${extra}`;
writeFileSync(join(source, "frame.html"), PAGE(""));
writeFileSync(join(source, "index.html"), PAGE(`
<iframe name="plain" src="frame.html"></iframe>
<iframe name="allowed" src="frame.html" allow="clipboard-write; clipboard-read; fullscreen"></iframe>
<iframe name="inline"></iframe>
<script>document.querySelector("iframe[name=inline]").srcdoc = ${JSON.stringify(PAGE("")).replaceAll("</script", "<\\/script")};</script>`));

writeFileSync(join(source, "preload.cjs"), `
const { ipcRenderer } = require("electron");
for (const type of ["copy", "cut"]) addEventListener(type, (event) => ipcRenderer.send("event", { type, target: event.target?.nodeName, selected: getSelection().toString(), prevented: event.defaultPrevented }));`);
writeFileSync(join(source, "main.cjs"), `
const { app, BrowserWindow, clipboard, ipcMain, session } = require("electron");
const fs = require("node:fs"), path = require("node:path");
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
const out = process.argv.at(-1);
const report = { versions: process.versions.electron + ", Chromium " + process.versions.chrome, scenes: [] };
let asked = [], rule = "none";
const WANTED = "clipboard-sanitized-write";
const answers = {
  none: () => false,
  "request only": (kind, name) => kind === "request" && name === WANTED,
  "check only": (kind, name) => kind === "check" && name === WANTED,
  "both, writing only": (kind, name) => name === WANTED,
  "both, writing and full screen": (kind, name) => name === WANTED || name === "fullscreen",
};
app.whenReady().then(async () => {
  const s = session.defaultSession;
  const windows = {};
  const whose = (contents) => contents === null ? "no page" : Object.entries(windows).find(([, w]) => w.webContents === contents)?.[0] ?? "another page";
  const answer = (kind, contents, name, more) => { const yes = answers[rule](kind, name); asked.push({ kind, name, from: whose(contents), ...more, yes }); return yes; };
  s.setPermissionRequestHandler((contents, name, callback, details) => callback(answer("request", contents, name, { url: contents.getURL().split("/").at(-1), details })));
  s.setPermissionCheckHandler((contents, name, origin, details) => answer("check", contents, name, { origin, details }));
  const options = { width: 960, height: 420, webPreferences: { sandbox: true, contextIsolation: true, preload: path.join(__dirname, "preload.cjs") } };
  windows.second = new BrowserWindow({ ...options, title: "second" });
  await windows.second.loadFile("frame.html");
  windows.main = new BrowserWindow({ ...options, title: "main" });
  await windows.main.loadFile("index.html");
  await wait(1500);

  const front = async (w) => { w.show(); app.focus({ steal: true }); w.focus(); w.webContents.focus(); await wait(400); };
  const press = (w, x, y) => { for (const type of ["mouseDown", "mouseUp"]) w.webContents.sendInputEvent({ type, x, y, button: "left", clickCount: 1 }); };
  async function until(read, ms = 12000) { const end = Date.now() + ms; for (;;) { const value = await read(); if (value) return value; if (Date.now() > end) return "no answer"; await wait(100); } }
  const held = async () => { const parts = []; for (const item of await clipboard.read()) for (const type of item.types) { const part = await item.getType(type).catch(String); parts.push([type, typeof part === "string" ? part : (await part.text?.())?.slice(0, 300) ?? JSON.stringify(part)]); } return { text: await clipboard.readText(), parts }; };
  async function scene(name, act) {
    await clipboard.writeText("held before"); asked = [];
    let result; try { result = await act(); } catch (error) { result = String(error); }
    await wait(300);
    report.scenes.push({ rule, name, result, held: await held(), asked });
    fs.writeFileSync(out, JSON.stringify(report, null, 1));
  }
  const inPage = async (name, w = windows.main) => {
    await front(w);
    await w.webContents.executeJavaScript("window.last = null; next = " + JSON.stringify(name) + "; null");
    press(w, 100, 30);
    return until(() => w.webContents.executeJavaScript("window.last"));
  };
  const inFrame = async (frame, name) => {
    await front(windows.main);
    await windows.main.webContents.executeJavaScript("window.fromFrame = null; frames[" + JSON.stringify(frame) + "].postMessage({ next: " + JSON.stringify(name) + " }, '*'); null");
    await wait(200);
    press(windows.main, { plain: 11, allowed: 321, inline: 631 }[frame] + 100, 181 + 30);
    return until(() => windows.main.webContents.executeJavaScript("window.fromFrame"));
  };
  // When the page's own copy reaches the clipboard, counted from the moment the main process hears of it, and what clearing leaves.
  rule = "none";
  report.copyEvents = [];
  for (const select of ["getSelection().selectAllChildren(document.getElementById('text'))", "getSelection().removeAllRanges()"]) {
    await front(windows.main);
    await clipboard.writeText("held before");
    await windows.main.webContents.executeJavaScript(select + "; null");
    const seen = [];
    const heard = new Promise((ok) => ipcMain.once("event", async (event, what) => {
      const from = Date.now();
      for (const pause of [0, 5, 10, 20, 50, 100, 250]) { await wait(pause); const text = await clipboard.readText(); seen.push([Date.now() - from, text]); }
      ok(what);
    }));
    windows.main.webContents.copy();
    report.copyEvents.push({ select, heard: await Promise.race([heard, wait(3000)]), seen, held: await held() });
  }
  clipboard.clear();
  report.cleared = await held();
  fs.writeFileSync(out, JSON.stringify(report, null, 1));

  for (rule of ["both, writing and full screen", "none"]) {
    for (const name of ["fullScreen", "videoFullScreen"]) await scene(name + ", pressed, first", () => inPage(name));
  }
  if (process.argv.includes("--all")) for (rule of Object.keys(answers)) {
    for (const name of ["write", "writeItem", "writeAfterASecond", "writeAfterSevenSeconds", "read", "copyCommand", "pasteCommand", "fullScreen", "videoFullScreen"]) await scene(name + ", pressed", () => inPage(name));
    await wait(6000);
    await scene("write, not pressed", async () => { await front(windows.main); return windows.main.webContents.executeJavaScript("act('write')", false); });
    await scene("write, second window", () => inPage("write", windows.second));
    for (const frame of ["plain", "allowed", "inline"]) for (const name of ["write", "read"]) await scene(name + ", frame " + frame, () => inFrame(frame, name));
    await scene("write, window behind another", async () => { await front(windows.main); await front(windows.second); return windows.main.webContents.executeJavaScript("act('write')", true); });
  }

  app.quit();
}).catch((error) => { report.error = String(error?.stack ?? error); fs.writeFileSync(out, JSON.stringify(report, null, 1)); app.exit(1); });`);

const electron = createRequire(join(source, "main.cjs"))("electron");
if (process.platform === "linux") {
  // The archive is unpacked by a user; Chromium's sandbox helper needs its owner and mode.
  const helper = join(electron, "..", "chrome-sandbox");
  run("sudo", ["chown", "root:root", helper]);
  run("sudo", ["chmod", "4755", helper]);
}
const file = join(reportDir, "report.json");
const ended = run(electron, [source, file], { timeout: 600_000 });
console.log("electron:", ended.code, ended.output.slice(-3000));
if (!existsSync(file)) throw new Error("the sample wrote nothing");
const report = JSON.parse(readFileSync(file, "utf8"));
for (const { rule, name, result, held, asked } of report.scenes) console.log(`${rule} | ${name} | ${JSON.stringify(result)} | holds ${held.text} | ${asked.map((a) => `${a.kind} ${a.name} ${a.yes}`).join(", ")}`);
console.log(JSON.stringify({ copyEvents: report.copyEvents, cleared: report.cleared, error: report.error }, null, 1));
if (ended.code !== 0) process.exitCode = 1;
